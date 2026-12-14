class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = [];
    this._targetSamples = 1600; // ~100ms at 16kHz
    this._ratio = sampleRate / 16000;
    this._phase = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];

    let sumSq = 0;
    for (let i = 0; i < channel.length; i++) {
      sumSq += channel[i] * channel[i];
    }
    const rms = Math.sqrt(sumSq / channel.length);

    // Linear downsampling from native sampleRate -> 16000 Hz
    while (this._phase < channel.length) {
      const idx = Math.floor(this._phase);
      const sample = Math.max(-1, Math.min(1, channel[idx]));
      const int16 = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      this._buffer.push(int16);
      this._phase += this._ratio;
    }
    this._phase -= channel.length;

    if (this._buffer.length >= this._targetSamples) {
      const chunk = new Int16Array(this._buffer.splice(0, this._targetSamples));
      this.port.postMessage({ pcm16: chunk.buffer, rms }, [chunk.buffer]);
    } else if (rms > 0.005) {
      this.port.postMessage({ rms });
    }

    return true;
  }
}

registerProcessor('pcm-16k-processor', Pcm16kProcessor);
