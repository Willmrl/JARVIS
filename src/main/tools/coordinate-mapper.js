const { normToAbs, absToNorm } = require('./gui-controller');

const COORDINATE_SPACES = Object.freeze(['norm_1000', 'image_px', 'screen_px']);

function parseFiniteRaw(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeBounds(rawBounds) {
  const b = rawBounds && typeof rawBounds === 'object' ? rawBounds : {};
  const left = Number.isFinite(Number(b.left)) ? Number(b.left) : 0;
  const top = Number.isFinite(Number(b.top)) ? Number(b.top) : 0;
  const right = Number.isFinite(Number(b.right)) ? Number(b.right) : 1000;
  const bottom = Number.isFinite(Number(b.bottom)) ? Number(b.bottom) : 1000;
  return {
    left: Math.max(0, Math.min(1000, left)),
    top: Math.max(0, Math.min(1000, top)),
    right: Math.max(0, Math.min(1000, right)),
    bottom: Math.max(0, Math.min(1000, bottom)),
  };
}

/**
 * Captures an explicit geometry snapshot bound to a single screenshot frame.
 */
function createFrameGeometry({ screenshot = null, cursor = null, foregroundWindow = null, dpiScale = 1 } = {}) {
  const screenWidth = Math.max(
    1,
    Number(screenshot?.rawWidth || cursor?.screenWidth || 1920) || 1920
  );
  const screenHeight = Math.max(
    1,
    Number(screenshot?.rawHeight || cursor?.screenHeight || 1080) || 1080
  );
  const imageWidth = Math.max(1, Number(screenshot?.width || screenWidth) || screenWidth);
  const imageHeight = Math.max(1, Number(screenshot?.height || screenHeight) || screenHeight);
  const regionBounds = normalizeBounds(screenshot?.regionBounds);
  const isCropped =
    regionBounds.left > 0 ||
    regionBounds.top > 0 ||
    regionBounds.right < 1000 ||
    regionBounds.bottom < 1000;
  const scale = Number.isFinite(Number(dpiScale)) && Number(dpiScale) > 0 ? Number(dpiScale) : 1;

  return {
    screenWidth,
    screenHeight,
    imageWidth,
    imageHeight,
    dpiScale: scale,
    regionBounds,
    isCropped,
    foregroundTitle: String(foregroundWindow?.title || ''),
    foregroundPid: Number(foregroundWindow?.pid || 0) || 0,
  };
}

function mapNorm1000ToWin32Abs(x, y) {
  return {
    absX: normToAbs(x),
    absY: normToAbs(y),
  };
}

/**
 * Explicitly maps a coordinate pair from a declared coordinateSpace into global norm_1000 and Win32 0..65535.
 * Never guesses coordinate space from numeric magnitude.
 */
function mapPointToNorm1000({ x, y, coordinateSpace, geometry } = {}) {
  const space = typeof coordinateSpace === 'string' ? coordinateSpace.trim() : '';
  if (!COORDINATE_SPACES.includes(space)) {
    return {
      valid: false,
      reason: `Bilinmeyen veya eksik coordinate_space: "${coordinateSpace || ''}". Beklenen: ${COORDINATE_SPACES.join(', ')}.`,
    };
  }

  const nx = parseFiniteRaw(x);
  const ny = parseFiniteRaw(y);
  if (nx === null || ny === null) {
    return {
      valid: false,
      reason: `Gecersiz veya eksik (x, y) koordinati: (${x}, ${y}).`,
    };
  }

  const geom = geometry || createFrameGeometry();

  if (space === 'norm_1000') {
    if (nx < 0 || nx > 1000 || ny < 0 || ny > 1000) {
      return {
        valid: false,
        reason: `norm_1000 koordinati 0..1000 araligi disinda: (${nx}, ${ny}).`,
      };
    }
    const { absX, absY } = mapNorm1000ToWin32Abs(nx, ny);
    return {
      valid: true,
      x: nx,
      y: ny,
      absX,
      absY,
      coordinateSpace: 'norm_1000',
    };
  }

  if (space === 'image_px') {
    const imgW = Number(geom.imageWidth);
    const imgH = Number(geom.imageHeight);
    if (!Number.isFinite(imgW) || imgW <= 0 || !Number.isFinite(imgH) || imgH <= 0) {
      return { valid: false, reason: 'image_px eslemesi icin gecerli goruntu boyutu yok.' };
    }
    if (nx < 0 || nx > imgW || ny < 0 || ny > imgH) {
      return {
        valid: false,
        reason: `image_px koordinati (${nx}, ${ny}) goruntu sinirlari (0..${imgW}, 0..${imgH}) disinda.`,
      };
    }
    const bounds = normalizeBounds(geom.regionBounds);
    const spanX = Math.max(1, bounds.right - bounds.left);
    const spanY = Math.max(1, bounds.bottom - bounds.top);
    const mappedX = Number((bounds.left + (nx / imgW) * spanX).toFixed(2));
    const mappedY = Number((bounds.top + (ny / imgH) * spanY).toFixed(2));
    const { absX, absY } = mapNorm1000ToWin32Abs(mappedX, mappedY);
    return {
      valid: true,
      x: mappedX,
      y: mappedY,
      absX,
      absY,
      coordinateSpace: 'norm_1000',
    };
  }

  // space === 'screen_px'
  const scrW = Number(geom.screenWidth);
  const scrH = Number(geom.screenHeight);
  if (!Number.isFinite(scrW) || scrW <= 0 || !Number.isFinite(scrH) || scrH <= 0) {
    return { valid: false, reason: 'screen_px eslemesi icin gecerli ekran boyutu yok.' };
  }
  if (nx < 0 || nx > scrW || ny < 0 || ny > scrH) {
    return {
      valid: false,
      reason: `screen_px koordinati (${nx}, ${ny}) ekran sinirlari (0..${scrW}, 0..${scrH}) disinda.`,
    };
  }
  const mappedX = scrW === 1000 ? nx : Number(((nx / scrW) * 1000).toFixed(2));
  const mappedY = scrH === 1000 ? ny : Number(((ny / scrH) * 1000).toFixed(2));
  // Ensure compatibility with absToNorm boundaries
  const clampedX = Math.max(0, Math.min(1000, Number.isFinite(mappedX) ? mappedX : absToNorm(nx, scrW)));
  const clampedY = Math.max(0, Math.min(1000, Number.isFinite(mappedY) ? mappedY : absToNorm(ny, scrH)));
  const { absX, absY } = mapNorm1000ToWin32Abs(clampedX, clampedY);
  return {
    valid: true,
    x: clampedX,
    y: clampedY,
    absX,
    absY,
    coordinateSpace: 'norm_1000',
  };
}

/**
 * Checks whether screen geometry or foreground window focus changed since the frame was captured.
 */
function hasGeometryChanged(prevGeom, nextGeom) {
  if (!prevGeom || !nextGeom) return false;
  if (
    prevGeom.screenWidth !== nextGeom.screenWidth ||
    prevGeom.screenHeight !== nextGeom.screenHeight ||
    prevGeom.dpiScale !== nextGeom.dpiScale
  ) {
    return true;
  }
  if (
    prevGeom.foregroundPid > 0 &&
    nextGeom.foregroundPid > 0 &&
    prevGeom.foregroundPid !== nextGeom.foregroundPid
  ) {
    return true;
  }
  if (
    prevGeom.foregroundTitle &&
    nextGeom.foregroundTitle &&
    prevGeom.foregroundTitle !== nextGeom.foregroundTitle
  ) {
    return true;
  }
  return false;
}

module.exports = {
  COORDINATE_SPACES,
  createFrameGeometry,
  mapPointToNorm1000,
  mapNorm1000ToWin32Abs,
  hasGeometryChanged,
};
