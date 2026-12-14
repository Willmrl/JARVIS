const clientCache = new Map();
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
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('thinking') ||
    msg.includes('invalid argument') ||
    msg.includes('unsupported') ||
    msg.includes('unknown field') ||
    msg.includes('budget')
  );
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
  _modelThinkingMode: modelThinkingMode,
};
