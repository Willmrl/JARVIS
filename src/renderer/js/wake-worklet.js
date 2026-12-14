class WakeWord16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(1280);
    this._writePos = 0;
    this._chunkSize = 1280; // 80ms at 16kHz required by openWakeWord
    this._ratio = sampleRate / 16000;
    this._phase = 0;
    this._rmsAccum = 0;
    this._rmsCount = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    const len = channel.length;

    let sumSq = 0;
    for (let i = 0; i < len; i++) {
      const v = channel[i];
      sumSq += v * v;
    }
    this._rmsAccum += sumSq;
    this._rmsCount += len;

    if (Math.abs(this._ratio - 1) < 0.001) {
      // Native 16kHz fast path (no aliasing)
      for (let i = 0; i < len; i++) {
        const s = Math.max(-1, Math.min(1, channel[i]));
        this._buffer[this._writePos++] = Math.round(s * 32767);
        if (this._writePos >= this._chunkSize) {
          this._flush();
        }
      }
    } else {
      // Anti-aliased box-filter / linear downsampling to 16kHz
      while (this._phase < len) {
        const start = Math.floor(this._phase);
        const end = Math.min(len, Math.max(start + 1, Math.floor(this._phase + this._ratio)));
        let acc = 0;
        let cnt = 0;
        for (let k = start; k < end; k++) {
          acc += channel[k];
          cnt++;
        }
        const s = Math.max(-1, Math.min(1, cnt > 0 ? acc / cnt : channel[start]));
        this._buffer[this._writePos++] = Math.round(s * 32767);
        if (this._writePos >= this._chunkSize) {
          this._flush();
        }
        this._phase += this._ratio;
      }
      this._phase -= len;
    }

    return true;
  }

  _flush() {
    const rms = this._rmsCount > 0 ? Math.sqrt(this._rmsAccum / this._rmsCount) : 0;
    this._rmsAccum = 0;
    this._rmsCount = 0;

    const out = this._buffer.slice(0, this._chunkSize);
    this._writePos = 0;
    this.port.postMessage({ samples: out.buffer, rms }, [out.buffer]);
  }
}

registerProcessor('wake-word-16k-processor', WakeWord16kProcessor);
