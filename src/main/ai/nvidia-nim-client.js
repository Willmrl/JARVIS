const DEFAULT_NIM_BASE_URL = 'https://integrate.api.nvidia.com/v1';

function createAbortError(message = 'NVIDIA NIM istegi iptal edildi.') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.aborted = true;
  return err;
}

function sleepWithSignal(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  const delay = Math.max(0, Number(ms) || 0);
  if (delay === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      resolve();
    }, delay);
    if (timer.unref) timer.unref();
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/**
 * Parses HTTP Retry-After header (seconds or HTTP-date) into milliseconds, capped at 60s.
 */
function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (headerValue === undefined || headerValue === null) return null;
  const raw = String(headerValue).trim();
  if (!raw) return null;

  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (!Number.isFinite(sec) || sec < 0) return null;
    return Math.min(60000, Math.round(sec * 1000));
  }

  const targetMs = Date.parse(raw);
  if (!Number.isFinite(targetMs)) return null;
  return Math.min(60000, Math.max(0, targetMs - nowMs));
}

/**
 * Rolling 60-second RPM budget shared across decision, verification, and JSON-repair requests.
 */
class SharedRpmLimiter {
  constructor({ rpmLimit = 36, windowMs = 60000, nowFn = Date.now } = {}) {
    this.rpmLimit = Math.max(1, Math.min(120, Math.round(Number(rpmLimit) || 36)));
    this.windowMs = Math.max(1000, Number(windowMs) || 60000);
    this.nowFn = nowFn;
    this._timestamps = [];
  }

  setLimit(rpmLimit) {
    const n = Number(rpmLimit);
    if (Number.isFinite(n) && n >= 1) {
      this.rpmLimit = Math.max(1, Math.min(120, Math.round(n)));
    }
  }

  _prune(now) {
    const cutoff = now - this.windowMs;
    while (this._timestamps.length > 0 && this._timestamps[0] <= cutoff) {
      this._timestamps.shift();
    }
  }

  getUsedCount() {
    this._prune(this.nowFn());
    return this._timestamps.length;
  }

  async acquire(signal) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    let totalWaitedMs = 0;
    while (true) {
      const now = this.nowFn();
      this._prune(now);
      if (this._timestamps.length < this.rpmLimit) {
        this._timestamps.push(now);
        return { waitedMs: totalWaitedMs };
      }
      const oldest = this._timestamps[0];
      const waitMs = Math.max(25, oldest + this.windowMs - now + 10);
      await sleepWithSignal(waitMs, signal);
      totalWaitedMs += waitMs;
    }
  }
}

function sanitizeErrorText(text, apiKey) {
  let clean = String(text || '').slice(0, 400);
  if (apiKey) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  clean = clean.replace(/data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+/g, '[IMAGE_OMITTED]');
  return clean;
}

class NvidiaNimClient {
  /**
   * OpenAI-compatible NVIDIA NIM vision & models client using built-in fetch.
   */
  constructor({ configStore = null, fetchImpl = null, rpmLimiter = null, timeoutMs = 30000, maxRetries = 2 } = {}) {
    this.configStore = configStore;
    this.fetchImpl = fetchImpl || globalThis.fetch;
    this.timeoutMs = Math.max(1000, Number(timeoutMs) || 30000);
    this.maxRetries = Math.max(0, Number(maxRetries) ?? 2);
    const initialRpm = configStore?.getConfig?.().cuRpmLimit || 36;
    this.rpmLimiter = rpmLimiter || new SharedRpmLimiter({ rpmLimit: initialRpm });
  }

  getSettings() {
    const cfg = this.configStore?.getConfig ? this.configStore.getConfig() : {};
    const apiKey = this.configStore?.getNvidiaApiKey
      ? this.configStore.getNvidiaApiKey()
      : String(process.env.NVIDIA_API_KEY || '').trim();
    const baseUrl = String(
      cfg.nvidiaNimBaseUrl || process.env.NVIDIA_NIM_BASE_URL || DEFAULT_NIM_BASE_URL
    )
      .trim()
      .replace(/\/+$/, '');
    const primaryModel = String(cfg.cuModel || process.env.JARVIS_CU_MODEL || '').trim();
    const fastModel = String(cfg.cuFastModel || process.env.JARVIS_CU_FAST_MODEL || '').trim();
    const rpmLimit = Number(cfg.cuRpmLimit || process.env.JARVIS_CU_RPM_LIMIT || 36);
    this.rpmLimiter.setLimit(rpmLimit);
    return { apiKey, baseUrl, primaryModel, fastModel, rpmLimit };
  }

  _requireFetch() {
    if (typeof this.fetchImpl !== 'function') {
      throw new Error('Bu Node calisma zamaninda fetch API kullanilamiyor.');
    }
    return this.fetchImpl;
  }

  _combineSignals(callerSignal) {
    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      timeoutController.abort(new Error('NVIDIA NIM istegi zaman asimina ugradi.'));
    }, this.timeoutMs);
    if (timer.unref) timer.unref();

    const onCallerAbort = () => {
      timeoutController.abort(callerSignal?.reason || createAbortError());
    };
    if (callerSignal) {
      if (callerSignal.aborted) {
        clearTimeout(timer);
        throw createAbortError();
      }
      if (typeof callerSignal.addEventListener === 'function') {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    return {
      signal: timeoutController.signal,
      cleanup: () => {
        clearTimeout(timer);
        if (callerSignal && typeof callerSignal.removeEventListener === 'function') {
          callerSignal.removeEventListener('abort', onCallerAbort);
        }
      },
    };
  }

  async listModels({ signal } = {}) {
    const fetchFn = this._requireFetch();
    const { apiKey, baseUrl } = this.getSettings();
    if (!apiKey) {
      throw new Error('NVIDIA_API_KEY bulunamadi. Lutfen NVIDIA NIM API anahtarinizi yapilandirin.');
    }

    const { signal: reqSignal, cleanup } = this._combineSignals(signal);
    try {
      const res = await fetchFn(`${baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: reqSignal,
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`NVIDIA NIM /models hatasi (${res.status}): ${sanitizeErrorText(body, apiKey)}`);
      }
      const data = await res.json();
      return Array.isArray(data?.data) ? data.data : [];
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') {
        if (signal?.aborted) throw createAbortError();
        throw new Error('NVIDIA NIM /models istegi zaman asimina ugradi.');
      }
      throw new Error(sanitizeErrorText(err?.message || String(err), apiKey));
    } finally {
      cleanup();
    }
  }

  async generateVisionJson({
    systemPrompt,
    userText,
    imageBase64,
    mimeType = 'image/jpeg',
    model = '',
    useFastModel = false,
    temperature = 0.15,
    maxTokens = 480,
    signal,
  } = {}) {
    const fetchFn = this._requireFetch();
    const { apiKey, baseUrl, primaryModel, fastModel } = this.getSettings();
    if (!apiKey) {
      throw new Error('NVIDIA_API_KEY bulunamadi. Lutfen NVIDIA NIM API anahtarinizi yapilandirin.');
    }
    const chosenModel = String(
      model || (useFastModel && fastModel ? fastModel : primaryModel)
    ).trim();
    if (!chosenModel) {
      throw new Error('NVIDIA NIM icin JARVIS_CU_MODEL (cuModel) tanimlanmalidir.');
    }
    if (!imageBase64) {
      throw new Error('NVIDIA NIM gorsel istegi icin ekran goruntusu gereklidir.');
    }

    let totalWaitedMs = 0;
    let useResponseFormat = true;
    let lastError = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (signal?.aborted) throw createAbortError();

      const { waitedMs } = await this.rpmLimiter.acquire(signal);
      totalWaitedMs += waitedMs;

      const userContent = [
        { type: 'text', text: String(userText || '') },
        {
          type: 'image_url',
          image_url: {
            url: `data:${mimeType};base64,${imageBase64}`,
          },
        },
      ];

      const payload = {
        model: chosenModel,
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: String(systemPrompt) }] : []),
          { role: 'user', content: userContent },
        ],
        temperature,
        max_tokens: maxTokens,
        ...(useResponseFormat ? { response_format: { type: 'json_object' } } : {}),
      };

      const { signal: reqSignal, cleanup } = this._combineSignals(signal);
      let res;
      try {
        res = await fetchFn(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
          signal: reqSignal,
        });
      } catch (err) {
        cleanup();
        if (signal?.aborted) throw createAbortError();
        const isTimeout = err?.name === 'AbortError' || /zaman asimi|timeout|abort/i.test(String(err?.message || ''));
        lastError = new Error(
          isTimeout
            ? 'NVIDIA NIM gorsel istegi zaman asimina ugradi.'
            : `NVIDIA NIM baglanti hatasi: ${sanitizeErrorText(err?.message || String(err), apiKey)}`
        );
        if (attempt < this.maxRetries) {
          const backoffMs = Math.min(8000, 800 * 2 ** attempt);
          await sleepWithSignal(backoffMs, signal);
          totalWaitedMs += backoffMs;
          continue;
        }
        throw lastError;
      }

      try {
        if (res.ok) {
          const json = await res.json();
          const content = json?.choices?.[0]?.message?.content;
          const text = Array.isArray(content)
            ? content.map((part) => part?.text || '').join('')
            : String(content || '');
          return {
            text,
            model: chosenModel,
            usage: json?.usage || null,
            waitedMs: totalWaitedMs,
            retried: attempt > 0,
            staleFrameRisk: totalWaitedMs >= 4000 || attempt > 0,
          };
        }

        const errBody = await res.text().catch(() => '');
        const cleanBody = sanitizeErrorText(errBody, apiKey);

        if (
          res.status === 400 &&
          useResponseFormat &&
          /response_format|json_object/i.test(cleanBody) &&
          attempt < this.maxRetries
        ) {
          useResponseFormat = false;
          continue;
        }

        if (res.status === 429) {
          const retryHeader = typeof res.headers?.get === 'function' ? res.headers.get('retry-after') : null;
          const retryAfterMs = parseRetryAfterMs(retryHeader);
          const delayMs = retryAfterMs !== null ? retryAfterMs : Math.min(15000, 1000 * 2 ** attempt);
          lastError = new Error(`NVIDIA NIM hiz siniri (429): ${cleanBody || 'Too Many Requests'}`);
          if (attempt < this.maxRetries) {
            await sleepWithSignal(delayMs, signal);
            totalWaitedMs += delayMs;
            continue;
          }
          throw lastError;
        }

        if ([500, 502, 503, 504].includes(res.status)) {
          lastError = new Error(`NVIDIA NIM sunucu hatasi (${res.status}): ${cleanBody}`);
          if (attempt < this.maxRetries) {
            const delayMs = Math.min(8000, 800 * 2 ** attempt);
            await sleepWithSignal(delayMs, signal);
            totalWaitedMs += delayMs;
            continue;
          }
          throw lastError;
        }

        throw new Error(`NVIDIA NIM API hatasi (${res.status}): ${cleanBody}`);
      } finally {
        cleanup();
      }
    }

    throw lastError || new Error('NVIDIA NIM gorsel istegi basarisiz oldu.');
  }
}

module.exports = {
  NvidiaNimClient,
  SharedRpmLimiter,
  parseRetryAfterMs,
  DEFAULT_NIM_BASE_URL,
};
