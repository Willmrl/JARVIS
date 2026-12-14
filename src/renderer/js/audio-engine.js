(function () {
  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToUint8(base64) {
    const bin = atob(base64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  class JarvisAudioEngine {
    constructor() {
      this.ctx = null;
      this.analyser = null;
      this.sfxEnabled = true;

      // Live mic state
      this.micStream = null;
      this.micSource = null;
      this.workletNode = null;
      this.isMicActive = false;
      this.micMuted = false;
      this._workletAdded = false;

      // Live playback queue (24kHz PCM)
      this.nextPlayTime = 0;
      this.activeSources = new Set();

      // Classic mode recorder
      this.mediaRecorder = null;
      this.recordedChunks = [];
      this.classicAudioEl = null;

      // Callbacks
      this.onMicLevel = () => {};
      this.onPlaybackActive = () => {};
      this.freqData = new Uint8Array(64);
    }

    async ensureContext() {
      if (!this.ctx) {
        this.ctx = new AudioContext();
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 128;
        this.analyser.smoothingTimeConstant = 0.78;
        this.analyser.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return this.ctx;
    }

    getSpectrumMetrics() {
      if (!this.analyser) return { level: 0, bins: null };
      this.analyser.getByteFrequencyData(this.freqData);
      let sum = 0;
      for (let i = 0; i < this.freqData.length; i++) sum += this.freqData[i];
      return {
        level: Math.min(1, sum / (this.freqData.length * 140)),
        bins: this.freqData,
      };
    }

    async playSfx(type = 'listen') {
      if (!this.sfxEnabled) return;
      try {
        const ctx = await this.ensureContext();
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);

        if (type === 'boot') {
          osc.type = 'sine';
          osc.frequency.setValueAtTime(220, now);
          osc.frequency.exponentialRampToValueAtTime(880, now + 0.28);
          gain.gain.setValueAtTime(0.08, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
          osc.start(now);
          osc.stop(now + 0.36);
        } else if (type === 'listen') {
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(520, now);
          osc.frequency.exponentialRampToValueAtTime(1040, now + 0.12);
          gain.gain.setValueAtTime(0.07, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
          osc.start(now);
          osc.stop(now + 0.15);
        } else if (type === 'stop') {
          osc.type = 'sine';
          osc.frequency.setValueAtTime(720, now);
          osc.frequency.exponentialRampToValueAtTime(340, now + 0.14);
          gain.gain.setValueAtTime(0.06, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
          osc.start(now);
          osc.stop(now + 0.17);
        } else if (type === 'alert') {
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(440, now);
          osc.frequency.setValueAtTime(620, now + 0.09);
          gain.gain.setValueAtTime(0.05, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
          osc.start(now);
          osc.stop(now + 0.25);
        }
      } catch {}
    }

    setMicMuted(muted) {
      this.micMuted = Boolean(muted);
      if (this.micStream) {
        this.micStream.getAudioTracks().forEach((t) => {
          t.enabled = !this.micMuted;
        });
      }
      if (this.micMuted) this.onMicLevel(0);
    }

    async startLiveMic(onPcmChunk) {
      if (this.isMicActive) return;
      const ctx = await this.ensureContext();
      if (!this._workletAdded) {
        await ctx.audioWorklet.addModule('./js/pcm-worklet.js');
        this._workletAdded = true;
      }

      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      this.micStream.getAudioTracks().forEach((t) => {
        t.enabled = !this.micMuted;
      });

      this.micSource = ctx.createMediaStreamSource(this.micStream);
      this.workletNode = new AudioWorkletNode(ctx, 'pcm-16k-processor');
      this.workletNode.port.onmessage = (ev) => {
        if (this.micMuted) return;
        const { pcm16, rms } = ev.data || {};
        if (typeof rms === 'number') {
          this.onMicLevel(Math.min(1, rms * 5));
        }
        if (pcm16) {
          onPcmChunk(arrayBufferToBase64(pcm16));
        }
      };

      // Connect through a zero-gain sink so worklet runs without echoing mic back
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0;
      this.micSource.connect(this.workletNode);
      this.workletNode.connect(muteGain);
      muteGain.connect(ctx.destination);

      this.isMicActive = true;
    }

    stopLiveMic() {
      this.isMicActive = false;
      this.onMicLevel(0);
      if (this.workletNode) {
        try { this.workletNode.disconnect(); } catch {}
        this.workletNode = null;
      }
      if (this.micSource) {
        try { this.micSource.disconnect(); } catch {}
        this.micSource = null;
      }
      if (this.micStream) {
        this.micStream.getTracks().forEach((t) => t.stop());
        this.micStream = null;
      }
    }

    async playPcm24k(base64Pcm) {
      if (!base64Pcm) return;
      const ctx = await this.ensureContext();
      const bytes = base64ToUint8(base64Pcm);
      const pcm16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
      if (pcm16.length === 0) return;

      const float32 = new Float32Array(pcm16.length);
      for (let i = 0; i < pcm16.length; i++) {
        float32[i] = pcm16[i] / (pcm16[i] < 0 ? 0x8000 : 0x7fff);
      }

      const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
      audioBuffer.copyToChannel(float32, 0);

      const src = ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(this.analyser);

      const now = ctx.currentTime;
      if (this.nextPlayTime < now) this.nextPlayTime = now + 0.02;
      src.start(this.nextPlayTime);
      this.nextPlayTime += audioBuffer.duration;

      this.activeSources.add(src);
      this.onPlaybackActive(true);
      src.onended = () => {
        this.activeSources.delete(src);
        if (this.activeSources.size === 0) {
          this.onPlaybackActive(false);
        }
      };
    }

    interruptPlayback() {
      for (const src of this.activeSources) {
        try { src.stop(); } catch {}
      }
      this.activeSources.clear();
      this.nextPlayTime = 0;
      if (this.classicAudioEl) {
        try {
          this.classicAudioEl.pause();
          this.classicAudioEl = null;
        } catch {}
      }
      if (window.speechSynthesis) {
        try { window.speechSynthesis.cancel(); } catch {}
      }
      this.onPlaybackActive(false);
    }

    async startClassicRecording() {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      this.recordedChunks = [];
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      this.mediaRecorder = new MediaRecorder(stream, { mimeType });
      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.recordedChunks.push(e.data);
      };
      this.mediaRecorder.start(100);
      this.micStream = stream;
      this.isMicActive = true;
    }

    stopClassicRecording() {
      return new Promise((resolve) => {
        if (!this.mediaRecorder) return resolve(null);
        const rec = this.mediaRecorder;
        rec.onstop = async () => {
          const blob = new Blob(this.recordedChunks, { type: rec.mimeType || 'audio/webm' });
          const buf = await blob.arrayBuffer();
          if (this.micStream) {
            this.micStream.getTracks().forEach((t) => t.stop());
            this.micStream = null;
          }
          this.mediaRecorder = null;
          this.isMicActive = false;
          resolve({
            audioBase64: arrayBufferToBase64(buf),
            mimeType: 'audio/webm',
          });
        };
        rec.stop();
      });
    }

    async playEdgeTtsResult(tts, fallbackText = '') {
      this.interruptPlayback();
      if (tts && tts.audioBase64) {
        await this.ensureContext();
        const url = `data:${tts.mimeType || 'audio/mpeg'};base64,${tts.audioBase64}`;
        const audio = new Audio(url);
        this.classicAudioEl = audio;
        try {
          const node = this.ctx.createMediaElementSource(audio);
          node.connect(this.analyser);
        } catch {}

        this.onPlaybackActive(true);
        audio.onended = () => {
          this.classicAudioEl = null;
          this.onPlaybackActive(false);
        };
        audio.onerror = () => {
          this.classicAudioEl = null;
          this.onPlaybackActive(false);
        };
        await audio.play();
        return;
      }

      if (fallbackText && window.speechSynthesis) {
        const utter = new SpeechSynthesisUtterance(fallbackText);
        utter.lang = 'tr-TR';
        this.onPlaybackActive(true);
        utter.onend = () => this.onPlaybackActive(false);
        window.speechSynthesis.speak(utter);
      }
    }
  }

  window.JarvisAudioEngine = JarvisAudioEngine;
})();
