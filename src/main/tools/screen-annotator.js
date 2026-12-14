/**
 * Pure-JS BGRA bitmap utilities for J.A.R.V.I.S. visual screen analysis:
 * - Coordinate grid overlay (0..1000) with crisp edge labels
 * - Current cursor & last-click markers
 * - Region crop/zoom with global coordinate preservation
 * - Fast visual diff fingerprinting to detect stuck/no-op actions
 */

// 5x7 crisp pixel font for coordinate labels (0-9, X, Y, :, ., -)
const FONT_5X7 = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function blendPixelBgra(buf, width, height, x, y, r, g, b, alpha = 1) {
  const ix = x | 0;
  const iy = y | 0;
  if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
  const idx = (iy * width + ix) * 4;
  if (alpha >= 0.999) {
    buf[idx] = b;
    buf[idx + 1] = g;
    buf[idx + 2] = r;
    buf[idx + 3] = 255;
    return;
  }
  const inv = 1 - alpha;
  buf[idx] = Math.round(buf[idx] * inv + b * alpha);
  buf[idx + 1] = Math.round(buf[idx + 1] * inv + g * alpha);
  buf[idx + 2] = Math.round(buf[idx + 2] * inv + r * alpha);
  buf[idx + 3] = 255;
}

function drawRectBgra(buf, width, height, x, y, w, h, r, g, b, alpha = 1) {
  const x0 = clamp(Math.round(x), 0, width);
  const y0 = clamp(Math.round(y), 0, height);
  const x1 = clamp(Math.round(x + w), 0, width);
  const y1 = clamp(Math.round(y + h), 0, height);
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      blendPixelBgra(buf, width, height, px, py, r, g, b, alpha);
    }
  }
}

function drawHLineBgra(buf, width, height, x0, x1, y, r, g, b, alpha = 1, dashStep = 0) {
  const iy = Math.round(y);
  if (iy < 0 || iy >= height) return;
  const start = clamp(Math.round(Math.min(x0, x1)), 0, width - 1);
  const end = clamp(Math.round(Math.max(x0, x1)), 0, width - 1);
  for (let x = start; x <= end; x++) {
    if (dashStep > 0 && Math.floor(x / dashStep) % 2 === 1) continue;
    blendPixelBgra(buf, width, height, x, iy, r, g, b, alpha);
  }
}

function drawVLineBgra(buf, width, height, x, y0, y1, r, g, b, alpha = 1, dashStep = 0) {
  const ix = Math.round(x);
  if (ix < 0 || ix >= width) return;
  const start = clamp(Math.round(Math.min(y0, y1)), 0, height - 1);
  const end = clamp(Math.round(Math.max(y0, y1)), 0, height - 1);
  for (let y = start; y <= end; y++) {
    if (dashStep > 0 && Math.floor(y / dashStep) % 2 === 1) continue;
    blendPixelBgra(buf, width, height, ix, y, r, g, b, alpha);
  }
}

function drawDualToneHLineBgra(buf, width, height, x0, x1, y, dashStep = 6, alpha = 0.36) {
  const iy = Math.round(y);
  if (iy < 0 || iy >= height) return;
  const start = clamp(Math.round(Math.min(x0, x1)), 0, width - 1);
  const end = clamp(Math.round(Math.max(x0, x1)), 0, width - 1);
  const step = Math.max(2, dashStep);
  for (let x = start; x <= end; x++) {
    const bucket = Math.floor(x / step) % 4;
    if (bucket === 0) {
      blendPixelBgra(buf, width, height, x, iy, 0, 225, 255, alpha);
    } else if (bucket === 1) {
      blendPixelBgra(buf, width, height, x, iy, 12, 32, 56, alpha * 0.9);
    }
  }
}

function drawDualToneVLineBgra(buf, width, height, x, y0, y1, dashStep = 6, alpha = 0.36) {
  const ix = Math.round(x);
  if (ix < 0 || ix >= width) return;
  const start = clamp(Math.round(Math.min(y0, y1)), 0, height - 1);
  const end = clamp(Math.round(Math.max(y0, y1)), 0, height - 1);
  const step = Math.max(2, dashStep);
  for (let y = start; y <= end; y++) {
    const bucket = Math.floor(y / step) % 4;
    if (bucket === 0) {
      blendPixelBgra(buf, width, height, ix, y, 0, 225, 255, alpha);
    } else if (bucket === 1) {
      blendPixelBgra(buf, width, height, ix, y, 12, 32, 56, alpha * 0.9);
    }
  }
}

function drawTextBgra(buf, width, height, x, y, text, r, g, b, scale = 1) {
  const str = String(text || '').toUpperCase();
  const s = Math.max(1, Math.round(scale));
  let cursorX = Math.round(x);
  const startY = Math.round(y);
  for (let i = 0; i < str.length; i++) {
    const glyph = FONT_5X7[str[i]] || FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const line = glyph[row];
      for (let col = 0; col < 5; col++) {
        if (line[col] === '1') {
          for (let dy = 0; dy < s; dy++) {
            for (let dx = 0; dx < s; dx++) {
              blendPixelBgra(buf, width, height, cursorX + col * s + dx, startY + row * s + dy, r, g, b, 1);
            }
          }
        }
      }
    }
    cursorX += 6 * s;
  }
}

function drawLabelPill(buf, width, height, cx, cy, text, fgR, fgG, fgB, scale = 1) {
  const str = String(text || '');
  const s = Math.max(1, Math.round(scale));
  const textW = Math.max(1, str.length * 6 * s - s);
  const textH = 7 * s;
  const padX = 3 * s;
  const padY = 2 * s;
  const boxW = textW + padX * 2;
  const boxH = textH + padY * 2;
  const bx = clamp(Math.round(cx - boxW / 2), 1, Math.max(1, width - boxW - 1));
  const by = clamp(Math.round(cy - boxH / 2), 1, Math.max(1, height - boxH - 1));
  drawRectBgra(buf, width, height, bx, by, boxW, boxH, 8, 16, 28, 0.78);
  drawTextBgra(buf, width, height, bx + padX, by + padY, str, fgR, fgG, fgB, s);
}

function drawCircleOutlineBgra(buf, width, height, cx, cy, radius, thickness, r, g, b, alpha = 0.95) {
  const rOut = radius + thickness / 2;
  const rIn = Math.max(0, radius - thickness / 2);
  const rOutSq = rOut * rOut;
  const rInSq = rIn * rIn;
  const x0 = clamp(Math.floor(cx - rOut - 1), 0, width - 1);
  const x1 = clamp(Math.ceil(cx + rOut + 1), 0, width - 1);
  const y0 = clamp(Math.floor(cy - rOut - 1), 0, height - 1);
  const y1 = clamp(Math.ceil(cy + rOut + 1), 0, height - 1);
  for (let py = y0; py <= y1; py++) {
    const dy = py - cy;
    for (let px = x0; px <= x1; px++) {
      const dx = px - cx;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rInSq && d2 <= rOutSq) {
        blendPixelBgra(buf, width, height, px, py, r, g, b, alpha);
      }
    }
  }
}

function drawMarker(buf, width, height, px, py, { color, radius = 14, drawX = false }) {
  const [r, g, b] = color;
  // Subtle dark outer halo for contrast on both light and dark UIs
  drawCircleOutlineBgra(buf, width, height, px, py, radius + 2, 2, 0, 0, 0, 0.7);
  drawCircleOutlineBgra(buf, width, height, px, py, radius, 2.5, r, g, b, 0.95);

  if (drawX) {
    const arm = Math.round(radius * 0.65);
    for (let d = -arm; d <= arm; d++) {
      blendPixelBgra(buf, width, height, px + d, py + d, r, g, b, 0.95);
      blendPixelBgra(buf, width, height, px + d, py - d, r, g, b, 0.95);
      blendPixelBgra(buf, width, height, px + d + 1, py + d, r, g, b, 0.95);
      blendPixelBgra(buf, width, height, px + d + 1, py - d, r, g, b, 0.95);
    }
  } else {
    const arm = Math.round(radius * 1.35);
    drawHLineBgra(buf, width, height, px - arm, px - 4, py, r, g, b, 0.95);
    drawHLineBgra(buf, width, height, px + 4, px + arm, py, r, g, b, 0.95);
    drawVLineBgra(buf, width, height, px, py - arm, py - 4, r, g, b, 0.95);
    drawVLineBgra(buf, width, height, px, py + 4, py + arm, r, g, b, 0.95);
    drawRectBgra(buf, width, height, px - 1, py - 1, 3, 3, r, g, b, 1);
  }
}

/**
 * Overlays a subtle 0..1000 coordinate grid, edge coordinate labels,
 * optional current cursor crosshair (cyan), and optional last-click marker (orange).
 * Supports zoomed crops via `regionBounds` while keeping GLOBAL 0..1000 labels.
 */
function annotateBitmapBgra(bitmap, width, height, options = {}) {
  if (!Buffer.isBuffer(bitmap) || width <= 0 || height <= 0 || bitmap.length < width * height * 4) {
    return bitmap;
  }

  const out = Buffer.from(bitmap);
  const {
    grid = true,
    cursor = null,
    lastClick = null,
    regionBounds = { left: 0, top: 0, right: 1000, bottom: 1000 },
  } = options;

  const left = clamp(Number(regionBounds?.left ?? 0), 0, 999);
  const top = clamp(Number(regionBounds?.top ?? 0), 0, 999);
  const right = clamp(Number(regionBounds?.right ?? 1000), left + 1, 1000);
  const bottom = clamp(Number(regionBounds?.bottom ?? 1000), top + 1, 1000);
  const spanX = right - left;
  const spanY = bottom - top;

  const normToPxX = (nx) => ((nx - left) / spanX) * (width - 1);
  const normToPxY = (ny) => ((ny - top) / spanY) * (height - 1);

  if (grid) {
    // Choose 100-unit grid for full screen, 50-unit grid for zoomed regions
    const step = spanX <= 450 || spanY <= 450 ? 50 : 100;
    const labelScale = width >= 1400 ? 2 : 1;

    const firstX = Math.ceil(left / step) * step;
    for (let nx = firstX; nx < right; nx += step) {
      if (nx <= left + 8 || nx >= right - 8) continue;
      const px = normToPxX(nx);
      drawDualToneVLineBgra(out, width, height, px, 0, height - 1, 6, 0.36);
      drawLabelPill(out, width, height, px, 10 * labelScale, String(nx), 110, 245, 255, labelScale);
      drawLabelPill(out, width, height, px, height - 10 * labelScale, String(nx), 110, 245, 255, labelScale);
    }

    const firstY = Math.ceil(top / step) * step;
    for (let ny = firstY; ny < bottom; ny += step) {
      if (ny <= top + 8 || ny >= bottom - 8) continue;
      const py = normToPxY(ny);
      drawDualToneHLineBgra(out, width, height, 0, width - 1, py, 6, 0.36);
      drawLabelPill(out, width, height, 18 * labelScale, py, String(ny), 110, 245, 255, labelScale);
      drawLabelPill(out, width, height, width - 18 * labelScale, py, String(ny), 110, 245, 255, labelScale);
    }
  }

  // Last click marker (orange-red ring + X)
  if (lastClick && Number.isFinite(Number(lastClick.x)) && Number.isFinite(Number(lastClick.y))) {
    const lx = Number(lastClick.x);
    const ly = Number(lastClick.y);
    if (lx >= left && lx <= right && ly >= top && ly <= bottom) {
      drawMarker(out, width, height, normToPxX(lx), normToPxY(ly), {
        color: [255, 85, 30],
        radius: width >= 1400 ? 18 : 13,
        drawX: true,
      });
    }
  }

  // Current cursor crosshair (bright cyan)
  if (cursor && Number.isFinite(Number(cursor.x)) && Number.isFinite(Number(cursor.y))) {
    const cx = Number(cursor.x);
    const cy = Number(cursor.y);
    if (cx >= left && cx <= right && cy >= top && cy <= bottom) {
      drawMarker(out, width, height, normToPxX(cx), normToPxY(cy), {
        color: [0, 255, 220],
        radius: width >= 1400 ? 15 : 11,
        drawX: false,
      });
    }
  }

  return out;
}

/**
 * Crops a normalized region around (x, y) from a BGRA bitmap so the vision model
 * can inspect small text/buttons/usernames at native pixel detail.
 */
function cropBitmapRegionBgra(bitmap, width, height, { x = 500, y = 500, boxWidth = 360, boxHeight = 360 } = {}) {
  if (!Buffer.isBuffer(bitmap) || width <= 0 || height <= 0 || bitmap.length < width * height * 4) {
    throw new Error('Gecersiz bitmap verisi.');
  }

  const rawBw = Number(boxWidth);
  const rawBh = Number(boxHeight);
  const rawCx = Number(x);
  const rawCy = Number(y);
  const bw = clamp(Number.isFinite(rawBw) && rawBw > 0 ? rawBw : 360, 120, 800);
  const bh = clamp(Number.isFinite(rawBh) && rawBh > 0 ? rawBh : 360, 120, 800);
  const cx = clamp(Number.isFinite(rawCx) ? rawCx : 500, 0, 1000);
  const cy = clamp(Number.isFinite(rawCy) ? rawCy : 500, 0, 1000);

  let left = clamp(Math.round(cx - bw / 2), 0, 1000 - bw);
  let top = clamp(Math.round(cy - bh / 2), 0, 1000 - bh);
  const right = clamp(left + bw, left + 100, 1000);
  const bottom = clamp(top + bh, top + 100, 1000);
  left = Math.max(0, right - bw);
  top = Math.max(0, bottom - bh);

  const px0 = clamp(Math.floor((left / 1000) * width), 0, width - 2);
  const py0 = clamp(Math.floor((top / 1000) * height), 0, height - 2);
  const px1 = clamp(Math.ceil((right / 1000) * width), px0 + 2, width);
  const py1 = clamp(Math.ceil((bottom / 1000) * height), py0 + 2, height);

  const cropW = px1 - px0;
  const cropH = py1 - py0;
  const cropped = Buffer.allocUnsafe(cropW * cropH * 4);

  for (let row = 0; row < cropH; row++) {
    const srcStart = ((py0 + row) * width + px0) * 4;
    const dstStart = row * cropW * 4;
    bitmap.copy(cropped, dstStart, srcStart, srcStart + cropW * 4);
  }

  return {
    bitmap: cropped,
    width: cropW,
    height: cropH,
    regionBounds: {
      left: Math.round((px0 / width) * 1000),
      top: Math.round((py0 / height) * 1000),
      right: Math.round((px1 / width) * 1000),
      bottom: Math.round((py1 / height) * 1000),
    },
  };
}

/**
 * Generates a compact strided RGB fingerprint (default 48x48) from a BGRA bitmap
 * for fast (<1ms) visual change detection between autonomous steps.
 */
function createDiffFingerprint(bitmap, width, height, gridSize = 48) {
  if (!Buffer.isBuffer(bitmap) || width <= 0 || height <= 0 || bitmap.length < width * height * 4) {
    return null;
  }
  const g = Math.max(8, Math.min(96, Math.round(gridSize)));
  const out = new Uint8Array(g * g * 3);
  let pos = 0;
  for (let gy = 0; gy < g; gy++) {
    const py = Math.min(height - 1, Math.floor(((gy + 0.5) / g) * height));
    for (let gx = 0; gx < g; gx++) {
      const px = Math.min(width - 1, Math.floor(((gx + 0.5) / g) * width));
      const idx = (py * width + px) * 4;
      out[pos++] = bitmap[idx + 2]; // R
      out[pos++] = bitmap[idx + 1]; // G
      out[pos++] = bitmap[idx]; // B
    }
  }
  return out;
}

/**
 * Computes percentage (0..100) of sampled pixels that changed noticeably between two fingerprints.
 */
function computeFingerprintDiffPercent(fpA, fpB, channelDeltaThreshold = 36) {
  if (!fpA || !fpB || fpA.length !== fpB.length || fpA.length === 0) {
    return null;
  }
  const totalPixels = fpA.length / 3;
  let changed = 0;
  for (let i = 0; i < fpA.length; i += 3) {
    const delta =
      Math.abs(fpA[i] - fpB[i]) +
      Math.abs(fpA[i + 1] - fpB[i + 1]) +
      Math.abs(fpA[i + 2] - fpB[i + 2]);
    if (delta > channelDeltaThreshold) {
      changed += 1;
    }
  }
  return Math.round((changed / totalPixels) * 10000) / 100;
}

module.exports = {
  annotateBitmapBgra,
  cropBitmapRegionBgra,
  createDiffFingerprint,
  computeFingerprintDiffPercent,
};
