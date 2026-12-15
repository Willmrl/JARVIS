const electronMod = process.versions && process.versions.electron ? require('electron') : {};
const { desktopCapturer, nativeImage, screen } = electronMod;
const { manageWindow } = require('./windows-control');
const { generateScreenContent } = require('../ai/gemini-fast-call');
const { getSharedRustCore } = require('../native-bridge');
const {
  annotateBitmapBgra,
  cropBitmapRegionBgra,
  createDiffFingerprint,
} = require('./screen-annotator');

function computeThumbnailSize(maxWidth, maxHeight) {
  try {
    const primary = screen.getPrimaryDisplay();
    const scale = primary.scaleFactor || 1;
    const physW = Math.round((primary.size?.width || 1920) * scale);
    const physH = Math.round((primary.size?.height || 1080) * scale);
    if (physW > 0 && physH > 0) {
      const ratio = Math.min(1, maxWidth / physW, maxHeight / physH);
      return {
        width: Math.max(320, Math.round(physW * ratio)),
        height: Math.max(180, Math.round(physH * ratio)),
        primaryDisplayId: String(primary.id),
      };
    }
  } catch {
    // Fallback when Electron screen module is unavailable
  }
  return { width: maxWidth, height: maxHeight, primaryDisplayId: null };
}

/**
 * Captures the primary display as a sharp JPEG suitable for Gemini Vision / Live API,
 * with optional 0..1000 coordinate grid, cursor/last-click markers, zoomed region crop,
 * and raw visual diff fingerprint.
 */
async function captureScreenJpeg({
  width = 1600,
  height = 900,
  quality = 88,
  annotateGrid = false,
  cursor = null,
  lastClick = null,
  cropRegion = null,
  guiController = null,
} = {}) {
  // Fast-path 1: guiController (Rust jarvis-core.exe GDI BitBlt + Rust annotator + Rust JPEG)
  if (guiController && typeof guiController.captureScreen === 'function') {
    try {
      const fastShot = await guiController.captureScreen({
        width,
        height,
        quality,
        annotateGrid,
        cursor,
        lastClick,
        cropRegion,
      });
      if (fastShot && fastShot.base64) {
        return fastShot;
      }
    } catch {
      // Fall back cleanly below
    }
  }

  // Fast-path 2: shared Rust core daemon even when guiController was not explicitly passed
  try {
    const rust = getSharedRustCore();
    if (rust.isAvailable()) {
      const hasCursor = Boolean(cursor && Number.isFinite(Number(cursor.x)) && Number.isFinite(Number(cursor.y)));
      const hasLastClick = Boolean(lastClick && Number.isFinite(Number(lastClick.x)) && Number.isFinite(Number(lastClick.y)));
      const hasCrop = Boolean(cropRegion && typeof cropRegion === 'object' && Number.isFinite(Number(cropRegion.x)) && Number.isFinite(Number(cropRegion.y)));
      const s = await rust.send('capture_screen', {
        width: Math.max(320, Math.round(Number(width) || 1600)),
        height: Math.max(180, Math.round(Number(height) || 900)),
        quality: Math.max(40, Math.min(96, Math.round(Number(quality) || 88))),
        annotateGrid: Boolean(annotateGrid),
        hasCursor,
        cursorX: hasCursor ? Math.round(Number(cursor.x)) : 0,
        cursorY: hasCursor ? Math.round(Number(cursor.y)) : 0,
        hasLastClick,
        lastClickX: hasLastClick ? Math.round(Number(lastClick.x)) : 0,
        lastClickY: hasLastClick ? Math.round(Number(lastClick.y)) : 0,
        hasCrop,
        cropX: hasCrop ? Math.round(Number(cropRegion.x)) : 500,
        cropY: hasCrop ? Math.round(Number(cropRegion.y)) : 500,
        cropBoxW: hasCrop ? Math.round(Number(cropRegion.boxWidth ?? cropRegion.box_width) || 360) : 360,
        cropBoxH: hasCrop ? Math.round(Number(cropRegion.boxHeight ?? cropRegion.box_height) || 360) : 360,
      }, 12000);
      if (s && s.base64) {
        const fpBuf = s.diffFingerprintBase64 ? Buffer.from(s.diffFingerprintBase64, 'base64') : null;
        return {
          base64: s.base64,
          mimeType: s.mimeType || 'image/jpeg',
          width: s.width || 0,
          height: s.height || 0,
          rawWidth: s.rawWidth || 0,
          rawHeight: s.rawHeight || 0,
          screenName: 'Primary Display',
          diffFingerprint: fpBuf ? new Uint8Array(fpBuf.buffer, fpBuf.byteOffset, fpBuf.byteLength) : null,
          regionBounds: s.regionBounds || { left: 0, top: 0, right: 1000, bottom: 1000 },
          annotated: Boolean(s.annotated),
        };
      }
    }
  } catch {
    // Fall back cleanly to Electron desktopCapturer below
  }

  // When zooming into a cropRegion, capture at full native resolution (up to 2560x1440)
  // so small text/usernames/icons keep true pixel sharpness instead of cropping a downscaled frame.
  if (!desktopCapturer) {
    throw new Error('Ekran yakalama icin Rust jarvis-core veya Electron gereklidir.');
  }
  const captureMaxW = cropRegion ? Math.max(width, 2560) : width;
  const captureMaxH = cropRegion ? Math.max(height, 1440) : height;
  const target = computeThumbnailSize(captureMaxW, captureMaxH);
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: target.width, height: target.height },
  });

  if (!sources || sources.length === 0) {
    throw new Error('Ekran goruntusu kaynagi bulunamadi.');
  }

  const primary =
    (target.primaryDisplayId &&
      sources.find((s) => String(s.display_id || '') === target.primaryDisplayId)) ||
    sources[0];

  const thumb = primary.thumbnail;
  const size = thumb.getSize();
  let diffFingerprint = null;
  let regionBounds = { left: 0, top: 0, right: 1000, bottom: 1000 };
  let outWidth = size.width;
  let outHeight = size.height;
  let jpegBuffer = null;

  try {
    const rawBitmap = thumb.toBitmap();
    if (Buffer.isBuffer(rawBitmap) && rawBitmap.length >= size.width * size.height * 4) {
      diffFingerprint = createDiffFingerprint(rawBitmap, size.width, size.height);

      let workingBitmap = rawBitmap;
      let workingW = size.width;
      let workingH = size.height;

      if (cropRegion && typeof cropRegion === 'object') {
        const cropped = cropBitmapRegionBgra(rawBitmap, size.width, size.height, cropRegion);
        workingBitmap = cropped.bitmap;
        workingW = cropped.width;
        workingH = cropped.height;
        regionBounds = cropped.regionBounds;
      }

      const needsAnnotation = Boolean(annotateGrid || cursor || lastClick || cropRegion);
      if (needsAnnotation) {
        const annotated = annotateBitmapBgra(workingBitmap, workingW, workingH, {
          grid: Boolean(annotateGrid || cropRegion),
          cursor,
          lastClick,
          regionBounds,
        });
        const img = nativeImage.createFromBitmap(annotated, { width: workingW, height: workingH });
        jpegBuffer = img.toJPEG(quality);
        outWidth = workingW;
        outHeight = workingH;
      }
    }
  } catch {
    // Fall back cleanly to direct thumbnail JPEG encoding
  }

  if (!jpegBuffer || jpegBuffer.length === 0) {
    jpegBuffer = thumb.toJPEG(quality);
    outWidth = size.width;
    outHeight = size.height;
  }

  return {
    base64: jpegBuffer.toString('base64'),
    mimeType: 'image/jpeg',
    width: outWidth,
    height: outHeight,
    rawWidth: size.width,
    rawHeight: size.height,
    screenName: primary.name,
    diffFingerprint,
    regionBounds,
    annotated: Boolean(annotateGrid || cursor || lastClick || cropRegion),
  };
}

/**
 * Captures a high-resolution, grid-annotated screenshot (hiding JARVIS HUD briefly if hook provided)
 * and performs detailed visual analysis via Gemini multimodal vision.
 */
async function captureAndAnalyzeScreen({
  apiKey,
  model = 'gemini-3.5-flash-lite',
  question,
  region = null,
  guiController = null,
  beforeCapture = null,
  afterCapture = null,
}) {
  if (!apiKey) {
    throw new Error('Ekran analizi icin GEMINI_API_KEY gereklidir.');
  }

  let shot;
  let windowsInfo = { windows: [] };
  let cursor = null;
  let foregroundWindow = null;

  if (typeof beforeCapture === 'function') {
    await beforeCapture().catch(() => {});
  }

  try {
    const cropRegion =
      region && typeof region === 'object' && Number.isFinite(Number(region.x)) && Number.isFinite(Number(region.y))
        ? {
            x: Number(region.x),
            y: Number(region.y),
            boxWidth: Number(region.box_width ?? region.boxWidth) || 400,
            boxHeight: Number(region.box_height ?? region.boxHeight) || 400,
          }
        : null;

    // Ultra-fast single-IPC path: state + DPI-aware annotated GDI screenshot in ~45ms
    if (guiController && typeof guiController.captureAndState === 'function') {
      const combo = await guiController
        .captureAndState({
          width: cropRegion ? 1920 : 1440,
          height: cropRegion ? 1080 : 810,
          quality: 84,
          annotateGrid: true,
          cropRegion,
        })
        .catch(() => null);
      if (combo?.screenshot?.base64) {
        shot = combo.screenshot;
        cursor = combo.state?.cursor || null;
        foregroundWindow = combo.state?.foreground || null;
        windowsInfo = { windows: Array.isArray(combo.state?.windows) ? combo.state.windows : [] };
      }
    }

    if (!shot) {
      if (guiController && typeof guiController.getState === 'function') {
        const st = await guiController.getState().catch(() => null);
        if (st) {
          cursor = st.cursor || null;
          foregroundWindow = st.foreground || null;
          windowsInfo = { windows: Array.isArray(st.windows) ? st.windows : [] };
        }
      }
      if (!cursor && !foregroundWindow) {
        const [curRes, fgRes, winRes] = await Promise.all([
          guiController && typeof guiController.getCursorPosition === 'function'
            ? guiController.getCursorPosition().catch(() => null)
            : Promise.resolve(null),
          guiController && typeof guiController.getForegroundWindow === 'function'
            ? guiController.getForegroundWindow().catch(() => null)
            : Promise.resolve(null),
          guiController && typeof guiController.listWindows === 'function'
            ? guiController.listWindows().catch(() => ({ windows: [] }))
            : manageWindow('list').catch(() => ({ windows: [] })),
        ]);

        cursor = curRes;
        foregroundWindow = fgRes;
        windowsInfo = winRes || { windows: [] };
      }

      shot = await captureScreenJpeg({
        width: cropRegion ? 1920 : 1440,
        height: cropRegion ? 1080 : 810,
        quality: 84,
        annotateGrid: true,
        cursor,
        cropRegion,
        guiController,
      });
    }
  } finally {
    if (typeof afterCapture === 'function') {
      await afterCapture().catch(() => {});
    }
  }

  const openList = (windowsInfo.windows || [])
    .map((w) => `${w.ProcessName || ''}: "${w.MainWindowTitle || ''}"`)
    .filter(Boolean)
    .slice(0, 8)
    .join(' | ');

  const fgRect = foregroundWindow?.rectNorm
    ? ` [konum: ${foregroundWindow.rectNorm.left}..${foregroundWindow.rectNorm.right}, ${foregroundWindow.rectNorm.top}..${foregroundWindow.rectNorm.bottom}]`
    : '';
  const fgLine = foregroundWindow?.title
    ? `Aktif on pencere: ${foregroundWindow.processName || ''} — "${foregroundWindow.title}"${fgRect}`
    : 'Aktif on pencere: Bilinmiyor';

  const cursorLine = cursor
    ? `Fare imleci konumu (0..1000): x=${cursor.x}, y=${cursor.y}`
    : '';

  const regionLine =
    region && shot?.regionBounds
      ? `Yakinlastirilmis bolge (global 0..1000): x=${shot.regionBounds.left}..${shot.regionBounds.right}, y=${shot.regionBounds.top}..${shot.regionBounds.bottom}`
      : '';

  const systemGuide = [
    'Sen J.A.R.V.I.S. yuksek hassasiyetli ekran analiz motorusun.',
    'Goruntude 0..1000 normallestirilmis acik mavi koordinat izgarasi (kenarlarda 100..900 etiketleri) ve fare imlecini gosteren isaret var.',
    'KURALLAR:',
    '1. SADECE ekranda gercekten gordugun yazilari, uygulamalari, butonlari, kullanici adlarini, mesajlari ve hatalari aktar; asla uydurma.',
    '2. Once aktif uygulama/web sitesi/sayfa durumunu net belirt.',
    '3. Ekrandaki onemli metinleri, listeleri, sohbetleri, uyarilari veya hata kodlarini dogru oku.',
    '4. Eger ekranda kullanicinin tiklayabilecegi veya islem yapabilecegi onemli butonlar/kutular varsa, izgaradan okuyarak yaklasik (x, y) koordinatlarini da kisa not et.',
    '5. Kullaniciya Turkce, net, yapisal ve faydali bir analiz sun.',
  ].join('\n');

  const prompt = [
    systemGuide,
    '',
    `KULLANICI SORUSU / ANALIZ ISTEGI: ${question || 'Kullanicinin ekraninda su an tam olarak ne var? Aktif pencereyi, gorunen onemli metinleri ve ekrandaki mevcut durumu detayli ve net sekilde Turkce analiz et.'}`,
    fgLine,
    cursorLine,
    regionLine,
    `Acik pencereler: ${openList || 'Bilinmiyor'}`,
  ]
    .filter(Boolean)
    .join('\n');

  const response = await generateScreenContent({
    apiKey,
    model,
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          { inlineData: { mimeType: shot.mimeType, data: shot.base64 } },
        ],
      },
    ],
    config: {
      temperature: 0.15,
    },
  });

  return {
    analysis: response.text || 'Ekran goruntusu analiz edildi.',
    screenName: shot.screenName,
    resolution: `${shot.width}x${shot.height}`,
    foregroundWindow: foregroundWindow || null,
    openWindows: (windowsInfo.windows || []).slice(0, 8).map((w) => w.MainWindowTitle),
  };
}

module.exports = {
  captureScreenJpeg,
  captureAndAnalyzeScreen,
  computeThumbnailSize,
};
