const { buildSystemInstruction } = require('../personas');
const { FUNCTION_DECLARATIONS } = require('../tools/tool-declarations');
const { synthesizeEdgeTts } = require('./tts-service');
const { generateFastContent } = require('./gemini-fast-call');

class ClassicSessionManager {
  /**
   * Turn-based Gemini Flash Lite + Microsoft Edge-TTS (tr-TR-AhmetNeural) engine.
   * Understands both text and multimodal recorded audio clips with zero WebSpeech dependency.
   */
  constructor({ configStore, memoryStore, toolExecutor }) {
    this.configStore = configStore;
    this.memoryStore = memoryStore;
    this.toolExecutor = toolExecutor;
    this.history = [];
  }

  clearHistory() {
    this.history = [];
  }

  async sendTurn({ text = '', audioBase64 = '', audioMimeType = 'audio/webm', imageBase64 = '' }) {
    const apiKey = this.configStore.getApiKey();
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY bulunamadi. Lutfen Ayarlar kismindan API anahtarinizi girin.');
    }

    const cfg = this.configStore.getConfig();
    const model = cfg.classicModel || 'gemini-3.5-flash-lite';

    const parts = [];
    if (text && text.trim()) {
      parts.push({ text: text.trim() });
    } else if (audioBase64) {
      parts.push({
        text: 'Kullanicinin sesli mesajini Turkce olarak anla, gerekirse araclari calistir ve sesli okunmaya uygun net Turkce yanit ver.',
      });
    }
    if (audioBase64) {
      parts.push({ inlineData: { mimeType: audioMimeType, data: audioBase64 } });
    }
    if (imageBase64) {
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: imageBase64 } });
    }

    if (parts.length === 0) {
      throw new Error('Bos mesaj gonderilemez.');
    }

    this.history.push({ role: 'user', parts });
    if (this.history.length > 24) {
      const recent = this.history.slice(-24);
      const start = recent.findIndex(turn =>
        turn.role === 'user' && turn.parts.some(part => part.text || part.inlineData)
      );
      this.history = recent.slice(start);
    }

    const systemInstruction = buildSystemInstruction(cfg.persona, {
      memories: this.memoryStore.listFacts(),
      routines: this.memoryStore.listRoutines(),
      city: cfg.city,
      controlMode: cfg.controlMode,
      activeMode: 'classic',
    });

    let finalReplyText = '';
    let lastToolResult = null;
    for (let step = 0; step < 8; step++) {
      const response = await generateFastContent({
        apiKey,
        model,
        contents: this.history,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
        },
      });

      const candidateContent = response.candidates?.[0]?.content;
      if (candidateContent) {
        this.history.push(candidateContent);
      }

      const calls = response.functionCalls;
      if (calls && calls.length > 0) {
        const responseParts = [];
        for (const call of calls) {
          const result = await this.toolExecutor.execute(call.name, call.args || {});
          const payload =
            call.name === 'autonomous_screen_task' && result && typeof result === 'object'
              ? {
                  status: result.status || (result.completed ? 'COMPLETED_AND_VERIFIED' : 'INCOMPLETE_OR_FAILED'),
                  completed: Boolean(result.completed),
                  verified: Boolean(result.verified),
                  aborted: Boolean(result.aborted),
                  summary: result.summary || result.reason || '',
                  ...(result.missing ? { missing: result.missing } : {}),
                  ...(result.verifiedEvidence ? { verifiedEvidence: result.verifiedEvidence } : {}),
                  ...(result.incompleteWarning ? { incompleteWarning: result.incompleteWarning } : {}),
                  stepsTaken: result.stepsTaken || 0,
                  recentSteps: Array.isArray(result.history)
                    ? result.history.slice(-8).map((h) => ({
                        step: h.step,
                        action: h.action,
                        params: h.params || '',
                        status: h.status || '',
                      }))
                    : [],
                }
              : result;
          lastToolResult = { name: call.name, result: payload };
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: { result: payload },
            },
          });
        }
        this.history.push({ role: 'user', parts: responseParts });
        continue;
      }

      const rawReply = String(response.text || '').trim();
      if (rawReply) {
        finalReplyText = rawReply;
      } else if (lastToolResult?.result?.completed === false) {
        finalReplyText = lastToolResult.result.summary || 'Gorev tam olarak tamamlanamadi, lutfen ekrani kontrol edin.';
      } else if (lastToolResult?.result?.error) {
        finalReplyText = `Islem sirasinda hata olustu: ${lastToolResult.result.error}`;
      } else {
        finalReplyText = 'Islem tamamlandi.';
      }
      break;
    }

    if (!finalReplyText) {
      if (lastToolResult?.result?.summary) {
        finalReplyText = lastToolResult.result.summary;
      } else if (lastToolResult?.result?.error) {
        finalReplyText = `Islem sirasinda hata olustu: ${lastToolResult.result.error}`;
      } else {
        finalReplyText = 'Islem adim sinirina ulasti, lutfen ekrani kontrol edin.';
      }
    }

    const tts = await synthesizeEdgeTts(finalReplyText, cfg.edgeVoice || 'tr-TR-AhmetNeural');

    return {
      text: finalReplyText,
      model,
      tts,
    };
  }
}

module.exports = { ClassicSessionManager };
