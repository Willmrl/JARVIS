const { EventEmitter } = require('events');
const { buildSystemInstruction } = require('../personas');
const { getLiveFunctionDeclarations } = require('../tools/tool-declarations');
const { ComputerUseBroker, compactAutonomousResult } = require('./computer-use-broker');

class LiveSessionManager extends EventEmitter {
  /**
   * Manages bidirectional Gemini Live API sessions (default: gemini-4-live).
   */
  constructor({ configStore, memoryStore, toolExecutor, computerUseBroker = null }) {
    super();
    this.configStore = configStore;
    this.memoryStore = memoryStore;
    this.toolExecutor = toolExecutor;
    this.computerUseBroker =
      computerUseBroker || toolExecutor?.computerUseBroker || new ComputerUseBroker({ toolExecutor });
    this.session = null;
    this._generation = 0;
    this._retryCount = 0;
    this._retryTimer = null;
    this._connection = null;
    this.activeModel = null;
    this.isConnected = false;
    this.isConnecting = false;
    this._nonBlockingActive = false;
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
    return compactAutonomousResult(result);
  }

  connect() {
    if (this.isConnected) return Promise.resolve({ connected: true, model: this.activeModel });
    if (this._connection) return this._connection;
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    const generation = ++this._generation;
    this._connection = this._open(generation).finally(() => {
      if (generation === this._generation) {
        this._connection = null;
        this.isConnecting = false;
      }
    });
    return this._connection;
  }

  _scheduleReconnect(reason) {
    if (this._retryTimer || this.isConnected) return;
    if (this._retryCount >= 5 || /invalid api key|api key not valid|permission denied|unauthorized/i.test(reason)) {
      this.disconnect();
      return;
    }
    const delay = 1000 * 2 ** this._retryCount++;
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      const attempt = this.connect();
      const generation = this._generation;
      attempt.catch(error => {
        if (generation === this._generation) this._scheduleReconnect(error.message);
      });
    }, delay);
    this.emit('status', { state: 'reconnecting', reason, delay });
  }

  async _open(generation) {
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

    const wantNonBlocking = cfg.liveNonBlockingEnabled !== false;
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
    };

    const buildConfigVariant = ({ useThinking, nonBlocking }) => ({
      ...baseLiveConfig,
      tools: [
        {
          functionDeclarations: getLiveFunctionDeclarations({ nonBlocking }),
        },
      ],
      ...(useThinking
        ? { thinkingConfig: { thinkingLevel: cfg.liveThinkingLevel || 'minimal' } }
        : {}),
    });

    const markConnected = (session, modelName, nonBlockingActive) => {
      this.session = session;
      this.activeModel = modelName;
      this.isConnected = true;
      this.isConnecting = false;
      this._nonBlockingActive = Boolean(nonBlockingActive);
      this.emit('status', {
        state: 'connected',
        model: modelName,
        requestedModel: primaryModel,
        fallbackUsed: modelName !== primaryModel,
        nonBlockingActive: this._nonBlockingActive,
      });
      return { connected: true, model: modelName, nonBlockingActive: this._nonBlockingActive };
    };

    let lastError = null;
    for (const modelName of candidateModels) {
      if (generation !== this._generation) throw new Error('Oturum iptal edildi.');
      const allowThinking = /^gemini-4/i.test(modelName) || /extended-thinking/i.test(modelName);
      const variants = [{ useThinking: allowThinking, nonBlocking: wantNonBlocking }];
      if (allowThinking) {
        variants.push({ useThinking: false, nonBlocking: wantNonBlocking });
      }
      if (wantNonBlocking) {
        variants.push({ useThinking: allowThinking, nonBlocking: false });
        if (allowThinking) {
          variants.push({ useThinking: false, nonBlocking: false });
        }
      }

      let modelFailedHard = false;
      for (let vi = 0; vi < variants.length; vi++) {
        const variant = variants[vi];
        if (generation !== this._generation) throw new Error('Oturum iptal edildi.');
        try {
          const session = await this._connectSingle(ai, modelName, buildConfigVariant(variant));
          return markConnected(session, modelName, variant.nonBlocking);
        } catch (err) {
          if (generation !== this._generation) throw err;
          lastError = err;
          const msg = String(err?.message || err).toLowerCase();
          const isThinkingIssue = variant.useThinking && msg.includes('thinking');
          const isNonBlockingIssue =
            variant.nonBlocking &&
            (msg.includes('non_blocking') || msg.includes('behavior') || msg.includes('invalid argument'));
          if (isThinkingIssue || isNonBlockingIssue) {
            continue;
          }
          const isModelIssue =
            msg.includes('not found') ||
            msg.includes('not supported') ||
            msg.includes('404') ||
            msg.includes('invalid argument') ||
            msg.includes('model');
          if (!isModelIssue) {
            modelFailedHard = true;
          }
          break;
        }
      }
      if (modelFailedHard) break;
    }

    this.isConnecting = false;
    this.isConnected = false;
    this.emit('status', { state: 'error', error: lastError?.message || 'Baglanti kurulamadi' });
    throw lastError || new Error('Gemini Live baglantisi kurulamadi.');
  }

  _connectSingle(ai, modelName, liveConfig) {
    const generation = this._generation;
    let socket;
    let connectedAt;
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
              if (generation !== this._generation || (settled && this.session !== socket)) return;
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
              if (socket && socket === this.session) this.emit('status', { state: 'error', error: msg });
            },
            onclose: (ev) => {
              const reason = ev?.reason || 'Oturum kapatildi';
              if (!settled) {
                settled = true;
                clearTimeout(timeout);
                reject(new Error(`Live oturumu acilamadi: ${reason}`));
                return;
              }
              if (!socket || socket !== this.session || generation !== this._generation) return;
              const closedSession = this.session;
              this.isConnected = false;
              this._nonBlockingActive = false;
              this.session = null;
              this.computerUseBroker?.onSessionClosed?.(closedSession);
              this._currentInputTranscript = '';
              this._currentOutputTranscript = '';
              if (Date.now() - connectedAt > 30000) this._retryCount = 0;
              if ([1008, 4001, 4003].includes(ev?.code)) this.disconnect();
              else this._scheduleReconnect(reason);
            },
          },
        })
        .then((session) => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            if (generation !== this._generation) {
              reject(new Error('Oturum iptal edildi.'));
              session.close();
              return;
            }
            socket = session;
            connectedAt = Date.now();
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
    const sourceSession = this.session;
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
        const brokerCancelled = this.computerUseBroker?.cancelByCallId?.(
          cancelledId,
          'Canli oturum tarafindan arac cagrisi iptal edildi.'
        );
        const activeName = this._activeToolCalls.get(cancelledId);
        if (!brokerCancelled && activeName === 'autonomous_screen_task') {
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
        if (call.name === 'autonomous_screen_task' && this._nonBlockingActive && this.computerUseBroker) {
          if (this._cancelledToolIds.has(call.id)) {
            this._cancelledToolIds.delete(call.id);
            continue;
          }
          const started = this.computerUseBroker.startLiveTask({
            callId: call.id,
            args: call.args || {},
            session: sourceSession,
            isSessionActive: (s) => Boolean(this.session && this.session === s && this.isConnected),
            sendIntermediate: (resp) => {
              if (this.session && this.session === sourceSession && this.isConnected) {
                this.session.sendToolResponse({ functionResponses: [resp] });
              }
            },
            sendFinal: (resp) => {
              if (!this.session || this.session !== sourceSession || !this.isConnected) {
                throw new Error('Canli oturum aktif degil.');
              }
              this.session.sendToolResponse({ functionResponses: [resp] });
            },
            onOfflineResult: ({ name, result }) => {
              this.emit('tool-result-offline', { name, result });
            },
          });
          if (!started.accepted && started.busy) {
            functionResponses.push({
              id: call.id,
              name: call.name,
              response: { result: started.result },
            });
          }
          continue;
        }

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
        if (this.session && this.session === sourceSession && this.isConnected) {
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
    this._generation++;
    this._connection = null;
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    this._retryCount = 0;
    this._currentInputTranscript = '';
    this._currentOutputTranscript = '';
    const closedSession = this.session;
    if (this.session) {
      try {
        this.session.close();
      } catch {}
    }
    this.session = null;
    this.isConnected = false;
    this.isConnecting = false;
    this._nonBlockingActive = false;
    this.computerUseBroker?.onSessionClosed?.(closedSession);
    this.emit('status', { state: 'disconnected' });
  }
}

module.exports = { LiveSessionManager };
