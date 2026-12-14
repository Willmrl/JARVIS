const { generateFastContent } = require('../ai/gemini-fast-call');

/**
 * Analyzes a single on-demand webcam frame (captured ONLY after explicit user request + approval)
 * using Gemini multimodal vision with cached zero-thinking fast latency.
 */
async function analyzeCameraFrame({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  question = '',
  imageBase64 = '',
  mimeType = 'image/jpeg',
  width = 0,
  height = 0,
} = {}) {
  if (!apiKey) {
    throw new Error('Kamera analizi icin GEMINI_API_KEY gereklidir.');
  }
  const cleanData = String(imageBase64 || '').trim();
  if (!cleanData) {
    throw new Error('Kamera goruntusu yakalanamadi.');
  }

  const systemInstruction = [
    'Sen J.A.R.V.I.S. yuksek hassasiyetli kamera gorus analiz motorusun.',
    'Kullanici onay vererek kamerasindan tek bir anlik kare paylasti.',
    'KURALLAR:',
    '1. SADECE bu karede gercekten gordugun nesneleri, kisileri, elde tutulan esyalari (or. kalem, defter, bardak, telefon, yazi, el hareketi) ve ortami net, dogru ve durustce tanimla.',
    '2. Eger kullanici kameraya bir nesne tutuyorsa (or. bir kalem), once o nesneyi (turu, rengi, gorunumu) acikca soyle.',
    '3. Goruntu karanlik, bulanik veya bos ise uydurma; gordugun kadarini durustce belirt.',
    '4. Sesli okunmaya uygun, temiz, kisa ve dogal Turkce yanit ver (markdown yildiz veya baslik kullanma).',
  ].join('\n');

  const response = await generateFastContent({
    apiKey,
    model,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `KULLANICI SORUSU: ${question || 'Kamerada su an tam olarak ne goruyorsun? Ozellikle kameraya gosterilen bir nesne varsa net sekilde soyle.'}`,
          },
          { inlineData: { mimeType: mimeType || 'image/jpeg', data: cleanData } },
        ],
      },
    ],
    config: {
      systemInstruction,
      temperature: 0.15,
      maxOutputTokens: 320,
    },
  });

  return {
    analysis: String(response.text || 'Kamera goruntusu analiz edildi.').trim(),
    resolution: width && height ? `${width}x${height}` : 'unknown',
    cameraClosed: true,
  };
}

module.exports = {
  analyzeCameraFrame,
};
