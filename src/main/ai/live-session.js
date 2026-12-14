const { EventEmitter } = require('events');
const { buildSystemInstruction } = require('../personas');
const { FUNCTION_DECLARATIONS } = require('../tools/tool-declarations');

class LiveSessionManager extends EventEmitter {
  /**
   * Manages bidirectional Gemini Live API sessions (default: gemini-4-live).
   */
  constructor({ configStore, memoryStore, toolExecutor }) {
    super();
    this.configStore = configStore;
    this.memoryStore = memoryStore;
    this.toolExecutor = toolExecutor;
    this.session = null;
    this.activeModel = null;
    this.isConnected = false;
    this.isConnecting = false;
    this._currentInputTranscript = '';
    this._currentOutputTranscript = '';
    this._confirmTranscriptOffset = null;
    this._activeToolCalls = new Map();
    this._cancelledToolIds = new Set();

    if (this.toolExecutor && typeof this.toolExecutor.on === 'function') {
      this.toolExecutor.on('confirm-request', () => {
        // Only speech spoken AFTER the confirmation modal opens may approve/reject by voice
        this._confirmTranscriptOffset = this._currentInputTranscript.length;
      });
      this.toolExecutor.on('confirm-resolved', () => {
        if (!this.toolExecutor.pendingConfirmations || this.toolExecutor.pendingConfirmations.size === 0) {
          this._confirmTranscriptOffset = null;
        }
      });
    }
  }

  _compactToolResult(name, result) {
    if (name !== 'autonomous_screen_task' || !result || typeof result !== 'object') {
      return result;
    }
    const recentSteps = Array.isArray(result.history)
      ? result.history.slice(-8).map((h) => ({
          step: h.step,
          action: h.action,
          params: h.params || '',
          status: h.status || '',
        }))
      : [];
    return {
      status: result.status || (result.completed ? 'COMPLETED_AND_VERIFIED' : 'INCOMPLETE_OR_FAILED'),
      completed: Boolean(result.completed),
      verified: Boolean(result.verified),
      aborted: Boolean(result.aborted),
      summary: result.summary || result.reason || '',
      ...(result.missing ? { missing: result.missing } : {}),
      ...(result.verifiedEvidence ? { verifiedEvidence: result.verifiedEvidence } : {}),
      ...(result.incompleteWarning ? { incompleteWarning: result.incompleteWarning } : {}),
      stepsTaken: result.stepsTaken || recentSteps.length,
      recentSteps,
    };
  }

  async connect() {
    if (this.isConnecting || this.isConnected) return { connected: true, model: this.activeModel };

    const apiKey = this.configStore.getApiKey();
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY bulunamadi. Lutfen Ayarlar kismindan API anahtarinizi girin.');
    }

    this.isConnecting = true;
    this.emit('status', { state: 'connecting' });

    const cfg = this.configStore.getConfig();
    const primaryModel = cfg.liveModel || 'gemini-4-live';
    const candidateModels = Array.from(
      new Set([
        primaryModel,
        'gemini-4-live',
        'gemini-3.8-live',
        'gemini-3.1-flash-live-preview',
      ])
    );

    const { GoogleGenAI, Modality } = await import('@google/genai');
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { apiVersion: 'v1beta' },
    });

    const systemText = buildSystemInstruction(cfg.persona, {
      memories: this.memoryStore.listFacts(),
      routines: this.memoryStore.listRoutines(),
      city: cfg.city,
      controlMode: cfg.controlMode,
      activeMode: 'live',
    });

    const baseLiveConfig = {
      responseModalities: [Modality.AUDIO],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: cfg.liveVoice || 'Charon',
          },
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: {
        parts: [{ text: systemText }],
      },
      tools: [
        {
          functionDeclarations: FUNCTION_DECLARATIONS,
        },
      ],
    };

    let lastError = null;
    for (const modelName of candidateModels) {
      const useThinking = /^gemini-4/i.test(modelName) || /extended-thinking/i.test(modelName);
      const liveConfig = useThinking
        ? {
            ...baseLiveConfig,
            thinkingConfig: { thinkingLevel: cfg.liveThinkingLevel || 'minimal' },
          }
        : baseLiveConfig;
      try {
        const session = await this._connectSingle(ai, modelName, liveConfig);
        this.session = session;
        this.activeModel = modelName;
        this.isConnected = true;
        this.isConnecting = false;
        this.emit('status', {
          state: 'connected',
          model: modelName,
          requestedModel: primaryModel,
          fallbackUsed: modelName !== primaryModel,
        });
        return { connected: true, model: modelName };
      } catch (err) {
        lastError = err;
        const msg = String(err?.message || err).toLowerCase();
        // If thinkingConfig isn't supported on this model variant, retry same model without it
        if (useThinking && msg.includes('thinking')) {
          try {
            const session = await this._connectSingle(ai, modelName, baseLiveConfig);
            this.session = session;
            this.activeModel = modelName;
            this.isConnected = true;
            this.isConnecting = false;
            this.emit('status', {
              state: 'connected',
              model: modelName,
              requestedModel: primaryModel,
              fallbackUsed: modelName !== primaryModel,
            });
            return { connected: true, model: modelName };
          } catch (retryErr) {
            lastError = retryErr;
          }
        }
        const retryMsg = String(lastError?.message || lastError).toLowerCase();
        const isModelIssue =
          retryMsg.includes('not found') ||
          retryMsg.includes('not supported') ||
          retryMsg.includes('404') ||
          retryMsg.includes('invalid argument') ||
          retryMsg.includes('model');
        if (!isModelIssue) {
          break;
        }
      }
    }

    this.isConnecting = false;
    this.isConnected = false;
    this.emit('status', { state: 'error', error: lastError?.message || 'Baglanti kurulamadi' });
    throw lastError || new Error('Gemini Live baglantisi kurulamadi.');
  }

  _connectSingle(ai, modelName, liveConfig) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Gemini Live baglanti zaman asimi (${modelName})`));
        }
      }, 15000);

      ai.live
        .connect({
          model: modelName,
          config: liveConfig,
          callbacks: {
            onopen: () => {
              // Wait briefly for connect promise resolution
            },
            onmessage: (serverMsg) => {
              this._handleServerMessage(serverMsg).catch((e) => {
                const errMsg = e?.message || String(e);
                this.emit('status', { state: 'error', error: errMsg });
                if (this.listenerCount('error') > 0) {
                  this.emit('error', errMsg);
                }
              });
            },
            onerror: (err) => {
              const msg = err?.message || err?.error?.message || 'Live socket hatasi';
              if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(new Error(msg));
                return;
              }
              this.emit('status', { state: 'error', error: msg });
            },
            onclose: (ev) => {
              const reason = ev?.reason || 'Oturum kapatildi';
              if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(new Error(`Live oturumu acilamadi: ${reason}`));
                return;
              }
              this.isConnected = false;
              this.session = null;
              this.emit('status', { state: 'disconnected', reason });
            },
          },
        })
        .then((session) => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve(session);
          } else {
            try {
              session.close();
            } catch {}
          }
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(err);
          }
        });
    });
  }

  async _handleServerMessage(msg) {
    if (!msg) return;

    if (msg.serverContent) {
      const sc = msg.serverContent;

      if (sc.interrupted) {
        this.emit('interrupted');
      }

      if (sc.interactionStatus) {
        this.emit('interaction-status', { status: sc.interactionStatus });
      }

      if (sc.inputTranscription?.text) {
        const chunk = sc.inputTranscription.text;
        this._currentInputTranscript += chunk;
        this.emit('input-transcript', {
          text: this._currentInputTranscript,
          delta: chunk,
          finished: Boolean(sc.inputTranscription.finished),
        });
        if (this._confirmTranscriptOffset !== null) {
          const postConfirmSpeech = this._currentInputTranscript.slice(this._confirmTranscriptOffset).trim();
          if (postConfirmSpeech) {
            this.toolExecutor.tryVoiceConfirmation(postConfirmSpeech);
          }
        }
      }

      if (sc.outputTranscription?.text) {
        const chunk = sc.outputTranscription.text;
        this._currentOutputTranscript += chunk;
        this.emit('output-transcript', {
          text: this._currentOutputTranscript,
          delta: chunk,
          finished: Boolean(sc.outputTranscription.finished),
        });
      }

      if (sc.modelTurn?.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData?.data && String(part.inlineData.mimeType || '').startsWith('audio/')) {
            this.emit('audio-out', {
              data: part.inlineData.data,
              mimeType: part.inlineData.mimeType,
            });
          } else if (part.text) {
            this._currentOutputTranscript += part.text;
            this.emit('output-transcript', {
              text: this._currentOutputTranscript,
              delta: part.text,
              finished: false,
            });
          }
        }
      }

      if (sc.turnComplete) {
        this.emit('turn-complete', {
          inputText: this._currentInputTranscript.trim(),
          outputText: this._currentOutputTranscript.trim(),
        });
        this._currentInputTranscript = '';
        this._currentOutputTranscript = '';
        if (this._confirmTranscriptOffset !== null) {
          this._confirmTranscriptOffset = 0;
        }
      }
    }

    if (msg.toolCallCancellation?.ids?.length) {
      for (const cancelledId of msg.toolCallCancellation.ids) {
        this._cancelledToolIds.add(cancelledId);
        const activeName = this._activeToolCalls.get(cancelledId);
        if (activeName === 'autonomous_screen_task') {
          if (typeof this.toolExecutor.abortAutonomousTask === 'function') {
            this.toolExecutor.abortAutonomousTask('Canli oturum tarafindan arac cagrisi iptal edildi.');
          }
        }
        if (activeName && typeof this.toolExecutor.cancelPendingConfirmations === 'function') {
          this.toolExecutor.cancelPendingConfirmations(activeName);
        }
      }
    }

    if (msg.toolCall?.functionCalls?.length) {
      const functionResponses = [];
      const executedCalls = [];
      for (const call of msg.toolCall.functionCalls) {
        this._activeToolCalls.set(call.id, call.name);
        let result;
        try {
          result = await this.toolExecutor.execute(call.name, call.args || {});
        } finally {
          this._activeToolCalls.delete(call.id);
        }
        executedCalls.push({ id: call.id, name: call.name, result });
        if (this._cancelledToolIds.has(call.id)) {
          this._cancelledToolIds.delete(call.id);
          continue;
        }
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { result: this._compactToolResult(call.name, result) },
        });
      }

      if (functionResponses.length > 0) {
        let sent = false;
        if (this.session && this.isConnected) {
          try {
            this.session.sendToolResponse({ functionResponses });
            sent = true;
          } catch {
            sent = false;
          }
        }
        if (!sent) {
          for (const item of executedCalls) {
            this.emit('tool-result-offline', {
              name: item.name,
              result: this._compactToolResult(item.name, item.result),
            });
          }
        }
      }
    }
  }

  sendAudioChunk(base64Pcm16k) {
    if (!this.session || !this.isConnected) return;
    this.session.sendRealtimeInput({
      audio: {
        data: base64Pcm16k,
        mimeType: 'audio/pcm;rate=16000',
      },
    });
  }

  sendAudioStreamEnd() {
    if (!this.session || !this.isConnected) return;
    this.session.sendRealtimeInput({ audioStreamEnd: true });
  }

  sendScreenFrame(base64Jpeg) {
    if (!this.session || !this.isConnected) return;
    this.session.sendRealtimeInput({
      video: {
        data: base64Jpeg,
        mimeType: 'image/jpeg',
      },
    });
  }

  async sendText(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    if (!this.isConnected) {
      await this.connect();
    }
    this.session.sendClientContent({
      turns: [
        {
          role: 'user',
          parts: [{ text: clean }],
        },
      ],
      turnComplete: true,
    });
  }

  async reconnectIfActive() {
    if (!this.isConnected) return;
    this.disconnect();
    await this.connect();
  }

  disconnect() {
    this._currentInputTranscript = '';
    this._currentOutputTranscript = '';
    if (this.session) {
      try {
        this.session.close();
      } catch {}
    }
    this.session = null;
    this.isConnected = false;
    this.isConnecting = false;
    this.emit('status', { state: 'disconnected' });
  }
}

module.exports = { LiveSessionManager };
