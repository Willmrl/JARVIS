(function () {
  class OfflineWakeWordEngine {
    /**
     * 100% offline, zero-token openWakeWord ONNX detector ("Hey Jarvis" / "Jarvis")
     * running in Electron Renderer via onnxruntime-web WASM.
     */
    constructor({ onDetected, onStatus, onLevel } = {}) {
      this.onDetected = onDetected || (() => {});
      this.onStatus = onStatus || (() => {});
      this.onLevel = onLevel || (() => {});

      this.melSession = null;
      this.embSession = null;
      this.jarvisSession = null;
      this.modelsLoaded = false;
      this.loadingPromise = null;
      this._silentMelFrame = null;
      this._silentEmbVec = null;

      this.ctx = null;
      this.stream = null;
      this.source = null;
      this.worklet = null;
      this.isRunning = false;
      this.isStarting = false;
      this._startPromise = null;
      this._startGen = 0;
      this._rearmTimer = null;
      this.sensitivity = 0.35;
      this.lastError = '';

      // Rolling feature buffers
      this.prev480 = new Float32Array(480);
      this.melBuf = [];
      this.embBuf = [];
      this.lastTriggerAt = 0;
      this._queue = [];
      this._draining = false;
    }

    setSensitivity(val) {
      const n = Number(val);
      if (Number.isFinite(n)) {
        this.sensitivity = Math.max(0.15, Math.min(0.85, n));
      }
    }

    async ensureModels() {
      if (this.modelsLoaded) return true;
      if (this.loadingPromise) return this.loadingPromise;

      this.loadingPromise = (async () => {
        const ort = window.ort;
        if (!ort) {
          throw new Error('onnxruntime-web yuklenemedi.');
        }

        // Resolve absolute file:// URLs relative to index.html so ort.wasm.min.js never doubles node_modules/
        const baseHref = window.location.href;
        ort.env.wasm.wasmPaths = new URL('../../node_modules/onnxruntime-web/dist/', baseHref).href;
        ort.env.wasm.numThreads = 1;

        const melUrl = new URL('../../assets/wakeword/melspectrogram.onnx', baseHref).href;
        const embUrl = new URL('../../assets/wakeword/embedding_model.onnx', baseHref).href;
        const jrvUrl = new URL('../../assets/wakeword/hey_jarvis_v0.1.onnx', baseHref).href;

        const opts = { executionProviders: ['wasm'] };
        const [mel, emb, jrv] = await Promise.all([
          ort.InferenceSession.create(melUrl, opts),
          ort.InferenceSession.create(embUrl, opts),
          ort.InferenceSession.create(jrvUrl, opts),
        ]);
        this.melSession = mel;
        this.embSession = emb;
        this.jarvisSession = jrv;

        // Pre-compute baseline silent mel frame & embedding so the very first utterance triggers immediately
        const zeroMelOut = await mel.run({
          [mel.inputNames[0]]: new ort.Tensor('float32', new Float32Array(1760), [1, 1760]),
        });
        const zeroRawMel = zeroMelOut[mel.outputNames[0]].data;
        const silFrame = new Float32Array(32);
        for (let b = 0; b < 32; b++) {
          silFrame[b] = zeroRawMel[b] / 10.0 + 2.0;
        }
        this._silentMelFrame = silFrame;

        const sil76 = new Float32Array(76 * 32);
        for (let f = 0; f < 76; f++) sil76.set(silFrame, f * 32);
        const zeroEmbOut = await emb.run({
          [emb.inputNames[0]]: new ort.Tensor('float32', sil76, [1, 76, 32, 1]),
        });
        this._silentEmbVec = new Float32Array(zeroEmbOut[emb.outputNames[0]].data);

        this.modelsLoaded = true;
        return true;
      })();

      try {
        return await this.loadingPromise;
      } catch (err) {
        this.loadingPromise = null;
        throw err;
      }
    }

    _resetBuffers(primeWithSilence = true) {
      this.prev480 = new Float32Array(480);
      this._queue = [];
      if (primeWithSilence && this._silentMelFrame && this._silentEmbVec) {
        this.melBuf = Array.from({ length: 76 }, () => new Float32Array(this._silentMelFrame));
        this.embBuf = Array.from({ length: 16 }, () => new Float32Array(this._silentEmbVec));
      } else {
        this.melBuf = [];
        this.embBuf = [];
      }
    }

    async start() {
      if (this.isRunning) return true;
      if (this.isStarting && this._startPromise) return this._startPromise;

      if (this._rearmTimer) {
        clearTimeout(this._rearmTimer);
        this._rearmTimer = null;
      }

      const myGen = ++this._startGen;
      this.isStarting = true;
      this.lastError = '';

      this._startPromise = (async () => {
        let localCtx = null;
        let localStream = null;
        let localSource = null;
        let localWorklet = null;

        const cleanupLocal = () => {
          if (localWorklet) {
            try { localWorklet.disconnect(); } catch {}
          }
          if (localSource) {
            try { localSource.disconnect(); } catch {}
          }
          if (localStream) {
            localStream.getTracks().forEach((t) => {
              try { t.stop(); } catch {}
            });
          }
          if (localCtx) {
            try { localCtx.close(); } catch {}
          }
        };

        try {
          this.onStatus({ state: 'loading', active: false, message: 'ONNX uyandırma modelleri yükleniyor...' });
          await this.ensureModels();
          if (myGen !== this._startGen) return false;

          try {
            localCtx = new AudioContext({ sampleRate: 16000 });
          } catch {
            localCtx = new AudioContext();
          }
          if (localCtx.state === 'suspended') {
            await localCtx.resume().catch(() => {});
          }
          if (myGen !== this._startGen) {
            cleanupLocal();
            return false;
          }

          await localCtx.audioWorklet.addModule('./js/wake-worklet.js');
          if (myGen !== this._startGen) {
            cleanupLocal();
            return false;
          }

          localStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: 1,
            },
          });
          if (myGen !== this._startGen) {
            cleanupLocal();
            return false;
          }

          this._resetBuffers(true);
          localSource = localCtx.createMediaStreamSource(localStream);
          localWorklet = new AudioWorkletNode(localCtx, 'wake-word-16k-processor');
          localWorklet.port.onmessage = (ev) => {
            if (!this.isRunning || myGen !== this._startGen) return;
            const { samples, rms } = ev.data || {};
            if (typeof rms === 'number') {
              this.onLevel(Math.min(1, rms * 4.5));
            }
            if (samples) {
              this._enqueueChunk(new Float32Array(samples));
            }
          };

          const muteGain = localCtx.createGain();
          muteGain.gain.value = 0;
          localSource.connect(localWorklet);
          localWorklet.connect(muteGain);
          muteGain.connect(localCtx.destination);

          if (localCtx.state === 'suspended') {
            await localCtx.resume().catch(() => {});
          }
          if (myGen !== this._startGen) {
            cleanupLocal();
            return false;
          }

          // Auto-recover if OS audio device changes or system wakes from sleep
          localStream.getAudioTracks().forEach((track) => {
            track.onended = () => {
              if (!this.isRunning || myGen !== this._startGen) return;
              this.stop(true);
              this._rearmTimer = setTimeout(() => {
                this._rearmTimer = null;
                if (!this.isRunning && !this.isStarting) {
                  this.start().catch(() => {});
                }
              }, 1500);
            };
          });

          this.ctx = localCtx;
          this.stream = localStream;
          this.source = localSource;
          this.worklet = localWorklet;
          this.isRunning = true;
          this.onStatus({ state: 'armed', active: true, zeroToken: true });
          return true;
        } catch (err) {
          cleanupLocal();
          if (myGen !== this._startGen) return false;
          const msg = err?.message || String(err);
          this.lastError = msg;
          await this.stop(true);
          this.onStatus({ state: 'error', active: false, error: msg });
          return false;
        } finally {
          if (myGen === this._startGen) {
            this.isStarting = false;
            this._startPromise = null;
          }
        }
      })();

      return this._startPromise;
    }

    _enqueueChunk(samples1280) {
      if (this._queue.length > 6) {
        this._queue.shift();
      }
      this._queue.push(samples1280);
      if (!this._draining) {
        this._drainQueue();
      }
    }

    async _drainQueue() {
      this._draining = true;
      try {
        while (this.isRunning && this._queue.length > 0) {
          const chunk = this._queue.shift();
          await this._processChunk(chunk);
        }
      } catch (err) {
        if (this.isRunning) {
          const msg = err?.message || String(err);
          console.warn('[WakeWord] Inference chunk error:', msg);
          this.lastError = msg;
        }
      } finally {
        this._draining = false;
      }
    }

    async _processChunk(samples1280) {
      const ort = window.ort;
      const win1760 = new Float32Array(1760);
      win1760.set(this.prev480, 0);
      win1760.set(samples1280, 480);
      this.prev480 = samples1280.slice(800);

      const melOut = await this.melSession.run({
        [this.melSession.inputNames[0]]: new ort.Tensor('float32', win1760, [1, 1760]),
      });
      const melTensor = melOut[this.melSession.outputNames[0]];
      const nFrames = melTensor.dims[2] || 8;
      const rawMel = melTensor.data;

      for (let f = 0; f < nFrames; f++) {
        const frame = new Float32Array(32);
        const offset = f * 32;
        for (let b = 0; b < 32; b++) {
          frame[b] = rawMel[offset + b] / 10.0 + 2.0;
        }
        this.melBuf.push(frame);
      }

      if (this.melBuf.length > 76) {
        this.melBuf = this.melBuf.slice(this.melBuf.length - 76);
      }
      if (this.melBuf.length < 76) return;

      const flat76 = new Float32Array(76 * 32);
      for (let f = 0; f < 76; f++) {
        flat76.set(this.melBuf[f], f * 32);
      }

      const embOut = await this.embSession.run({
        [this.embSession.inputNames[0]]: new ort.Tensor('float32', flat76, [1, 76, 32, 1]),
      });
      const embVec = new Float32Array(embOut[this.embSession.outputNames[0]].data);
      this.embBuf.push(embVec);
      if (this.embBuf.length > 16) {
        this.embBuf.shift();
      }
      if (this.embBuf.length < 16) return;

      const flat16 = new Float32Array(16 * 96);
      for (let e = 0; e < 16; e++) {
        flat16.set(this.embBuf[e], e * 96);
      }

      const jrvOut = await this.jarvisSession.run({
        [this.jarvisSession.inputNames[0]]: new ort.Tensor('float32', flat16, [1, 16, 96]),
      });
      const score = Number(jrvOut[this.jarvisSession.outputNames[0]].data[0] || 0);

      const now = Date.now();
      if (score >= this.sensitivity && now - this.lastTriggerAt > 2400) {
        this.lastTriggerAt = now;
        this._resetBuffers(true);
        this.onDetected({ phrase: 'Hey Jarvis / Jarvis', confidence: Number(score.toFixed(3)) });
      }
    }

    async stop(silentStatus = false) {
      this._startGen += 1;
      this.isStarting = false;
      this._startPromise = null;
      this.isRunning = false;
      if (this._rearmTimer) {
        clearTimeout(this._rearmTimer);
        this._rearmTimer = null;
      }
      this._resetBuffers(false);
      this.onLevel(0);
      if (this.worklet) {
        try { this.worklet.disconnect(); } catch {}
        this.worklet = null;
      }
      if (this.source) {
        try { this.source.disconnect(); } catch {}
        this.source = null;
      }
      if (this.stream) {
        this.stream.getTracks().forEach((t) => {
          try {
            t.onended = null;
            t.stop();
          } catch {}
        });
        this.stream = null;
      }
      if (this.ctx) {
        const closingCtx = this.ctx;
        this.ctx = null;
        try {
          await closingCtx.close();
        } catch {}
      }
      if (!silentStatus) {
        this.onStatus({ state: 'idle', active: false });
      }
    }
  }

  window.OfflineWakeWordEngine = OfflineWakeWordEngine;
})();
