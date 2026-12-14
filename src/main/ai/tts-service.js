function cleanTextForSpeech(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' kod blogu ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/#+\s*/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Synthesizes Turkish neural speech via Microsoft Edge-TTS (zero API key required).
 */
async function synthesizeEdgeTts(text, voice = 'tr-TR-AhmetNeural') {
  const clean = cleanTextForSpeech(text);
  if (!clean) {
    return { audioBase64: '', mimeType: 'audio/mpeg', empty: true };
  }

  try {
    const { EdgeTTS } = await import('edge-tts-universal');
    const tts = new EdgeTTS(clean, voice, { rate: '+4%', pitch: '-2Hz' });
    let timer;
    const result = await Promise.race([
      tts.synthesize().finally(() => clearTimeout(timer)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Edge-TTS zaman asimi')), 6000);
        if (timer.unref) timer.unref();
      }),
    ]);
    const arrayBuf = await result.audio.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    return {
      audioBase64: buffer.toString('base64'),
      mimeType: 'audio/mpeg',
      byteLength: buffer.length,
    };
  } catch (err) {
    return {
      fallbackBrowserTts: true,
      text: clean,
      error: err.message || String(err),
    };
  }
}

module.exports = {
  cleanTextForSpeech,
  synthesizeEdgeTts,
};
