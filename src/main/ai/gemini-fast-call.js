const clientCache = new Map();
const { setTimeout: delay } = require('node:timers/promises');
// Per-model thinkingConfig compatibility cache: 'budget0' | 'levelMinimal' | 'none'
const modelThinkingMode = new Map();

async function getCachedGenAi(apiKey) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('GEMINI_API_KEY gereklidir.');
  }
  let client = clientCache.get(key);
  if (!client) {
    const { GoogleGenAI } = await import('@google/genai');
    client = new GoogleGenAI({ apiKey: key });
    if (clientCache.size > 4) clientCache.clear();
    clientCache.set(key, client);
  }
  return client;
}

function isConfigRejectionError(err) {
  if (err?.status && err.status !== 400) return false;
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('thinking') ||
    msg.includes('invalid argument') ||
    msg.includes('unsupported') ||
    msg.includes('unknown field') ||
    msg.includes('budget')
  );
}

// Retry only read-only model calls, never the desktop actions they describe.
function screenRetryDelay(error, attempt) {
  const message = String(error?.message || '');
  const status = Number(error?.status || error?.code || message.match(/\b(429|500|502|503|504)\b/)?.[1]);
  const limited = status === 429 || /RESOURCE_EXHAUSTED/i.test(message);
  const transient = [500, 502, 503, 504].includes(status) ||
    /overloaded|high demand|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT/i.test(
      [message, error?.code, error?.cause?.code].join(' ')
    );
  if (!limited && !transient) return null;
  if (/per.?day|daily|limit:\s*0\b|billing/i.test(message)) return null;
  const hint = message.match(/(?:retryDelay["'\s:]+|retry in\s+)([\d.]+)s/i);
  const minimum = hint ? Math.ceil(Number(hint[1]) * 1000) : 0;
  // A long wait makes the captured screen stale.
  if (minimum > 5000 || attempt >= (limited ? 1 : 2)) return null;
  return Math.max(minimum, limited ? 1200 : 350 * 2 ** attempt) + Math.floor(Math.random() * 150);
}

async function generateScreenContent({ config = {}, ...request }) {
  const { abortSignal } = config;
  const httpOptions = { timeout: 15000, ...config.httpOptions };
  for (let attempt = 0; ; attempt++) {
    abortSignal?.throwIfAborted();
    try {
      return await generateFastContent({ ...request, config: { ...config, httpOptions } });
    } catch (error) {
      const wait = screenRetryDelay(error, attempt);
      if (wait === null) throw error;
      await delay(wait, undefined, { signal: abortSignal });
    }
  }
}

/**
 * Calls ai.models.generateContent with lowest-latency zero-thinking config,
 * caching per-model compatibility so we never pay repeated fallback round-trips.
 */
async function generateFastContent({ apiKey, model, contents, config = {} }) {
  const ai = await getCachedGenAi(apiKey);
  const mode = modelThinkingMode.get(model) || 'budget0';

  if (mode === 'none') {
    return ai.models.generateContent({ model, contents, config });
  }

  if (mode === 'levelMinimal') {
    try {
      return await ai.models.generateContent({
        model,
        contents,
        config: { ...config, thinkingConfig: { thinkingLevel: 'minimal' } },
      });
    } catch (err) {
      if (!isConfigRejectionError(err)) throw err;
      modelThinkingMode.set(model, 'none');
      return ai.models.generateContent({ model, contents, config });
    }
  }

  // Default: try thinkingBudget: 0 first (fastest zero-thinking latency)
  try {
    return await ai.models.generateContent({
      model,
      contents,
      config: { ...config, thinkingConfig: { thinkingBudget: 0 } },
    });
  } catch (err) {
    if (!isConfigRejectionError(err)) throw err;
    try {
      const res = await ai.models.generateContent({
        model,
        contents,
        config: { ...config, thinkingConfig: { thinkingLevel: 'minimal' } },
      });
      modelThinkingMode.set(model, 'levelMinimal');
      return res;
    } catch (err2) {
      if (!isConfigRejectionError(err2)) throw err2;
      modelThinkingMode.set(model, 'none');
      return ai.models.generateContent({ model, contents, config });
    }
  }
}

module.exports = {
  getCachedGenAi,
  generateFastContent,
  generateScreenContent,
  _modelThinkingMode: modelThinkingMode,
};
