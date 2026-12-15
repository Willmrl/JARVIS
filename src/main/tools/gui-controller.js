const { spawn } = require('child_process');
const path = require('path');
const { getSharedRustCore } = require('../native-bridge');

const WORKER_SCRIPT_PATH = path.join(__dirname, 'gui-worker.ps1');

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function requireCoord(val, name) {
  if (val === undefined || val === null || val === '') {
    throw new Error(`Gecerli ${name} koordinati belirtilmelidir (0-1000).`);
  }
  const n = Number(val);
  if (!Number.isFinite(n)) {
    throw new Error(`Gecersiz ${name} koordinati: ${val}`);
  }
  return clamp(n, 0, 1000);
}

/**
 * Converts 0..1000 normalized screen coordinate to Win32 absolute 0..65535.
 */
function normToAbs(norm) {
  const n = clamp(Number(norm) || 0, 0, 1000);
  return Math.round((n / 1000) * 65535);
}

/**
 * Converts physical pixel coordinate to 0..1000 normalized coordinate.
 */
function absToNorm(px, maxPx) {
  const max = Math.max(1, Number(maxPx) || 1);
  return Math.round((clamp(Number(px) || 0, 0, max) / max) * 1000);
}

const VK_MAP = {
  ctrl: 0x11,
  control: 0x11,
  lctrl: 0xa2,
  rctrl: 0xa3,
  alt: 0x12,
  lalt: 0xa4,
  ralt: 0xa5,
  shift: 0x10,
  lshift: 0xa0,
  rshift: 0xa1,
  win: 0x5b,
  windows: 0x5b,
  meta: 0x5b,
  cmd: 0x5b,
  enter: 0x0d,
  return: 0x0d,
  tab: 0x09,
  esc: 0x1b,
  escape: 0x1b,
  space: 0x20,
  backspace: 0x08,
  delete: 0x2e,
  del: 0x2e,
  insert: 0x2d,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pgup: 0x21,
  pagedown: 0x22,
  pgdn: 0x22,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  capslock: 0x14,
  printscreen: 0x2c,
  f1: 0x70,
  f2: 0x71,
  f3: 0x72,
  f4: 0x73,
  f5: 0x74,
  f6: 0x75,
  f7: 0x76,
  f8: 0x77,
  f9: 0x78,
  f10: 0x79,
  f11: 0x7a,
  f12: 0x7b,
};

for (let c = 65; c <= 90; c++) {
  VK_MAP[String.fromCharCode(c).toLowerCase()] = c;
}
for (let d = 0; d <= 9; d++) {
  VK_MAP[String(d)] = 0x30 + d;
}

function resolveKeyCodes(keysInput) {
  let list = [];
  if (Array.isArray(keysInput)) {
    list = keysInput;
  } else if (typeof keysInput === 'string') {
    list = keysInput.split('+');
  }
  const codes = [];
  for (const raw of list) {
    const k = String(raw || '').trim().toLowerCase();
    if (!k) continue;
    if (VK_MAP[k] !== undefined) {
      codes.push(VK_MAP[k]);
    } else if (k.length === 1) {
      codes.push(k.toUpperCase().charCodeAt(0));
    } else {
      throw new Error(`Bilinmeyen tus adi: ${raw}`);
    }
  }
  if (codes.length === 0) throw new Error('Kisayol icin en az bir tus belirtilmelidir.');
  return codes;
}

class GuiController {
  /**
   * Persistent Win32 SendInput mouse & keyboard driver with 0..1000 DPI-independent coordinates.
   */
  constructor({ preferRust = true } = {}) {
    this.proc = null;
    this.readyPromise = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuffer = '';
    this.disposed = false;
    this.preferRust = Boolean(preferRust);
    this.engine = 'uninitialized';
  }

  _ensureWorker() {
    if (this.disposed) {
      throw new Error('GuiController kapatildi.');
    }
    if (this.readyPromise && this.proc && !this.proc.killed) {
      return this.readyPromise;
    }

    const core = this.preferRust && getSharedRustCore();
    if (core && core.isAvailable()) {
      this.engine = 'rust';
      this.core = core;
      return core.warmup();
    }
    this.engine = 'powershell';
    this.proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WORKER_SCRIPT_PATH],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    );
    this.stdoutBuffer = '';

    this.readyPromise = new Promise((resolve, reject) => {
      const bootTimer = setTimeout(() => {
        reject(new Error('Win32 GUI surucusu baslatma zaman asimi.'));
      }, 15000);
      if (bootTimer.unref) bootTimer.unref();

      const onLine = (line) => {
        const clean = line.trim();
        if (!clean) return;
        let msg;
        try {
          msg = JSON.parse(clean);
        } catch {
          return;
        }
        if (msg.ready) {
          clearTimeout(bootTimer);
          resolve(true);
          return;
        }
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) entry.resolve(msg.data || {});
          else entry.reject(new Error(msg.error || 'GUI komutu basarisiz.'));
        }
      };

      this.proc.stdout.on('data', (chunk) => {
        this.stdoutBuffer += chunk.toString('utf8');
        const lines = this.stdoutBuffer.split(/\r?\n/);
        this.stdoutBuffer = lines.pop() || '';
        for (const l of lines) onLine(l);
      });

      let errBuf = '';
      this.proc.stderr.on('data', (chunk) => {
        errBuf += chunk.toString('utf8');
      });

      this.proc.on('exit', (code) => {
        clearTimeout(bootTimer);
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`Win32 GUI surucusu kapandi (kod: ${code}). ${errBuf.trim()}`));
          this.pending.delete(id);
        }
        this.proc = null;
        this.readyPromise = null;
        reject(new Error(`Win32 GUI surucusu erken kapandi: ${errBuf.trim()}`));
      });
    });

    return this.readyPromise;
  }

  async _send(op, payload = {}, timeoutMs = 10000) {
    if (this.disposed) throw new Error('GuiController kapatildi.');
    if (!this.core) await this._ensureWorker();
    if (this.core) return this.core.send(op, payload, timeoutMs);
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('Win32 GUI surucusu yazilabilir degil.');
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`GUI komutu zaman asimina ugradi (${op})`));
      }, timeoutMs);
      if (timer.unref) timer.unref();

      this.pending.set(id, { resolve, reject, timer });
      const line = `${JSON.stringify({ id, op, ...payload })}\n`;
      this.proc.stdin.write(line, 'utf8');
    });
  }

  async warmup() {
    if (this.disposed) return false;
    try {
      if (!await this._ensureWorker()) return false;
      // Prime the PowerShell JSON pipeline and process-name cache before the first action.
      if (this.engine === 'powershell') await this.getState();
      return true;
    } catch {
      return false;
    }
  }

  async getCursorPosition() {
    const res = await this._send('get_cursor');
    return {
      x: absToNorm(res.pixelX, res.screenWidth),
      y: absToNorm(res.pixelY, res.screenHeight),
      pixelX: res.pixelX,
      pixelY: res.pixelY,
      screenWidth: res.screenWidth,
      screenHeight: res.screenHeight,
    };
  }

  async getForegroundWindow() {
    const res = await this._send('get_foreground');
    return {
      title: res.title || '',
      processName: res.processName || '',
      pid: res.pid || 0,
      rectNorm: {
        left: absToNorm(res.left, res.screenWidth),
        top: absToNorm(res.top, res.screenHeight),
        right: absToNorm(res.right, res.screenWidth),
        bottom: absToNorm(res.bottom, res.screenHeight),
      },
    };
  }

  async listWindows() {
    const res = await this._send('list_windows');
    const list = Array.isArray(res.windows) ? res.windows : [];
    return { windows: list };
  }

  async getState() {
    const res = await this._send('get_state');
    return this._formatState(res);
  }

  _formatState(res) {
    const c = res?.cursor || {};
    const f = res?.foreground || {};
    const sw = f.screenWidth || c.screenWidth || 1920;
    const sh = f.screenHeight || c.screenHeight || 1080;
    return {
      cursor: {
        x: absToNorm(c.pixelX, c.screenWidth || sw),
        y: absToNorm(c.pixelY, c.screenHeight || sh),
        pixelX: c.pixelX || 0,
        pixelY: c.pixelY || 0,
        screenWidth: c.screenWidth || sw,
        screenHeight: c.screenHeight || sh,
      },
      foreground: {
        title: f.title || '',
        processName: f.processName || '',
        pid: f.pid || 0,
        rectNorm: {
          left: absToNorm(f.left, sw),
          top: absToNorm(f.top, sh),
          right: absToNorm(f.right, sw),
          bottom: absToNorm(f.bottom, sh),
        },
      },
      windows: Array.isArray(res?.windows) ? res.windows : [],
    };
  }

  _formatScreenshot(s) {
    const fpBuf = s?.diffFingerprintBase64 ? Buffer.from(s.diffFingerprintBase64, 'base64') : null;
    return {
      base64: s?.base64 || '',
      mimeType: s?.mimeType || 'image/jpeg',
      width: s?.width || 0,
      height: s?.height || 0,
      rawWidth: s?.rawWidth || 0,
      rawHeight: s?.rawHeight || 0,
      screenName: 'Primary Display',
      diffFingerprint: fpBuf ? new Uint8Array(fpBuf.buffer, fpBuf.byteOffset, fpBuf.byteLength) : null,
      regionBounds: s?.regionBounds || { left: 0, top: 0, right: 1000, bottom: 1000 },
      annotated: Boolean(s?.annotated),
    };
  }

  _buildCapturePayload({
    width = 1152,
    height = 648,
    quality = 74,
    annotateGrid = false,
    cursor = null,
    lastClick = null,
    cropRegion = null,
  } = {}) {
    const hasCursor = Boolean(cursor && Number.isFinite(Number(cursor.x)) && Number.isFinite(Number(cursor.y)));
    const hasLastClick = Boolean(
      lastClick && Number.isFinite(Number(lastClick.x)) && Number.isFinite(Number(lastClick.y))
    );
    const hasCrop = Boolean(
      cropRegion &&
        typeof cropRegion === 'object' &&
        Number.isFinite(Number(cropRegion.x)) &&
        Number.isFinite(Number(cropRegion.y))
    );
    return {
      width: Math.max(320, Math.round(Number(width) || 1152)),
      height: Math.max(180, Math.round(Number(height) || 648)),
      quality: clamp(Math.round(Number(quality) || 74), 40, 96),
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
    };
  }

  async captureScreen(opts = {}) {
    const res = await this._send('capture_screen', this._buildCapturePayload(opts), 12000);
    return this._formatScreenshot(res);
  }

  async captureAndState(opts = {}) {
    const res = await this._send('capture_and_state', {
      ...this._buildCapturePayload(opts),
      includeUiTree: Boolean(opts.includeUiTree),
    }, 12000);
    return {
      state: this._formatState(res.state),
      uiTree: res.uiTree || [],
      screenshot: this._formatScreenshot(res.screenshot),
    };
  }

  async manageWindow(action = 'list', titleQuery = '') {
    const act = String(action || 'list').toLowerCase();
    if (act === 'list') {
      return this.listWindows();
    }
    return this._send('manage_window', {
      action: act,
      titleQuery: String(titleQuery || ''),
    });
  }

  async controlVolume(action = 'get', level = 0) {
    const act = String(action || 'get').toLowerCase();
    const cleanLevel = Number.isFinite(Number(level)) ? Math.round(Number(level)) : 0;
    return this._send('volume', { action: act, level: cleanLevel });
  }

  async controlMedia(action = 'play_pause') {
    const map = {
      play_pause: 0xb3,
      play: 0xb3,
      pause: 0xb3,
      next: 0xb0,
      previous: 0xb1,
      prev: 0xb1,
      stop: 0xb2,
    };
    const vk = map[String(action || 'play_pause').toLowerCase()];
    if (!vk) throw new Error(`Gecersiz medya eylemi: ${action}`);
    await this._send('media_key', { vk });
    return { success: true, action };
  }

  async executeBatch(ops = [], interDelayMs = 25) {
    if (!Array.isArray(ops) || ops.length === 0) return { executed: 0 };
    const normalized = ops.map((item) => {
      const op = String(item.op || '').toLowerCase();
      if (op === 'move') {
        const cx = requireCoord(item.x, 'x');
        const cy = requireCoord(item.y, 'y');
        return { op: 'move', absX: normToAbs(cx), absY: normToAbs(cy), smooth: Boolean(item.smooth) };
      }
      if (op === 'click') {
        const hasTarget = item.x !== undefined && item.x !== null && item.y !== undefined && item.y !== null;
        const cx = hasTarget ? requireCoord(item.x, 'x') : 0;
        const cy = hasTarget ? requireCoord(item.y, 'y') : 0;
        return {
          op: 'click',
          absX: hasTarget ? normToAbs(cx) : 0,
          absY: hasTarget ? normToAbs(cy) : 0,
          button: ['left', 'right', 'middle'].includes(item.button) ? item.button : 'left',
          clicks: clamp(Number(item.clicks) || 1, 1, 3),
          hasTarget,
        };
      }
      if (op === 'click_and_type') {
        const cx = requireCoord(item.x, 'x');
        const cy = requireCoord(item.y, 'y');
        return {
          op: 'click_and_type',
          absX: normToAbs(cx),
          absY: normToAbs(cy),
          clicks: clamp(Number(item.clicks) || 1, 1, 3),
          text: String(item.text ?? ''),
          clearFirst: Boolean(item.clearFirst),
          pressEnter: Boolean(item.pressEnter),
          useClipboard: Boolean(item.useClipboard),
        };
      }
      if (op === 'drag') {
        const fx = requireCoord(item.fromX, 'x');
        const fy = requireCoord(item.fromY, 'y');
        const tx = requireCoord(item.toX, 'to_x');
        const ty = requireCoord(item.toY, 'to_y');
        return {
          op: 'drag',
          fromAbsX: normToAbs(fx),
          fromAbsY: normToAbs(fy),
          toAbsX: normToAbs(tx),
          toAbsY: normToAbs(ty),
        };
      }
      if (op === 'scroll') {
        const hasTarget = item.x !== undefined && item.x !== null && item.y !== undefined && item.y !== null;
        const cx = hasTarget ? requireCoord(item.x, 'x') : 0;
        const cy = hasTarget ? requireCoord(item.y, 'y') : 0;
        return {
          op: 'scroll',
          delta: Math.round(Number(item.delta) || -3),
          absX: hasTarget ? normToAbs(cx) : 0,
          absY: hasTarget ? normToAbs(cy) : 0,
          hasTarget,
        };
      }
      if (op === 'type') {
        return {
          op: 'type',
          text: String(item.text ?? ''),
          pressEnter: Boolean(item.pressEnter),
          clearFirst: Boolean(item.clearFirst),
          useClipboard: Boolean(item.useClipboard),
        };
      }
      if (op === 'shortcut') {
        return { op: 'shortcut', vks: resolveKeyCodes(item.keys) };
      }
      if (op === 'sleep') {
        return { op: 'sleep', ms: clamp(Math.round(Number(item.ms) || 40), 5, 1500) };
      }
      throw new Error(`Desteklenmeyen toplu GUI islemi: ${op}`);
    });
    return this._send('batch', { ops: normalized, interDelayMs }, 25000);
  }

  async mouseMove(x, y, smooth = false) {
    const cx = requireCoord(x, 'x');
    const cy = requireCoord(y, 'y');
    await this._send('move', {
      absX: normToAbs(cx),
      absY: normToAbs(cy),
      smooth: Boolean(smooth),
    });
    return { moved: true, x: cx, y: cy };
  }

  async mouseClick(x, y, { button = 'left', clicks = 1 } = {}) {
    const hasTarget = x !== undefined && x !== null && y !== undefined && y !== null;
    const cx = hasTarget ? requireCoord(x, 'x') : 0;
    const cy = hasTarget ? requireCoord(y, 'y') : 0;
    await this._send('click', {
      absX: hasTarget ? normToAbs(cx) : 0,
      absY: hasTarget ? normToAbs(cy) : 0,
      button: ['left', 'right', 'middle'].includes(button) ? button : 'left',
      clicks: clamp(Number(clicks) || 1, 1, 3),
      hasTarget,
    });
    return {
      clicked: true,
      button,
      clicks,
      ...(hasTarget ? { x: cx, y: cy } : {}),
    };
  }

  async mouseDrag(fromX, fromY, toX, toY) {
    const fx = requireCoord(fromX, 'x');
    const fy = requireCoord(fromY, 'y');
    const tx = requireCoord(toX, 'to_x');
    const ty = requireCoord(toY, 'to_y');
    await this._send('drag', {
      fromAbsX: normToAbs(fx),
      fromAbsY: normToAbs(fy),
      toAbsX: normToAbs(tx),
      toAbsY: normToAbs(ty),
    });
    return {
      dragged: true,
      from: { x: fx, y: fy },
      to: { x: tx, y: ty },
    };
  }

  async mouseScroll(delta = -3, x = null, y = null) {
    const hasTarget = x !== undefined && x !== null && y !== undefined && y !== null;
    const cx = hasTarget ? requireCoord(x, 'x') : 0;
    const cy = hasTarget ? requireCoord(y, 'y') : 0;
    const cleanDelta = Math.round(Number(delta) || -3);
    await this._send('scroll', {
      delta: cleanDelta,
      absX: hasTarget ? normToAbs(cx) : 0,
      absY: hasTarget ? normToAbs(cy) : 0,
      hasTarget,
    });
    return { scrolled: true, delta: cleanDelta };
  }

  async keyboardType(text, { pressEnter = false, clearFirst = false, useClipboard = false } = {}) {
    const cleanText = String(text ?? '');
    await this._send(
      'type',
      {
        text: cleanText,
        pressEnter: Boolean(pressEnter),
        clearFirst: Boolean(clearFirst),
        useClipboard: Boolean(useClipboard),
      },
      25000
    );
    return {
      typed: true,
      length: cleanText.length,
      pressEnter: Boolean(pressEnter),
      clearFirst: Boolean(clearFirst),
      useClipboard: Boolean(useClipboard),
    };
  }

  async clickAndType(
    x,
    y,
    text,
    { pressEnter = false, clearFirst = false, clicks = 1, useClipboard = false } = {}
  ) {
    const cleanText = String(text ?? '');
    const cx = requireCoord(x, 'x');
    const cy = requireCoord(y, 'y');
    await this._send(
      'click_and_type',
      {
        absX: normToAbs(cx),
        absY: normToAbs(cy),
        clicks: clamp(Number(clicks) || 1, 1, 3),
        text: cleanText,
        clearFirst: Boolean(clearFirst),
        pressEnter: Boolean(pressEnter),
        useClipboard: Boolean(useClipboard),
      },
      25000
    );
    return {
      clickedAndTyped: true,
      x: cx,
      y: cy,
      length: cleanText.length,
      pressEnter: Boolean(pressEnter),
      clearFirst: Boolean(clearFirst),
      useClipboard: Boolean(useClipboard),
    };
  }

  async keyboardShortcut(keys) {
    const vks = resolveKeyCodes(keys);
    await this._send('shortcut', { vks });
    return { shortcutExecuted: true, keys };
  }

  async releaseAllModifiers() {
    if (this.disposed || (!this.core && (!this.proc || this.proc.killed))) return { released: false };
    return this._send('release_modifiers').catch(() => ({ released: false }));
  }

  dispose() {
    this.disposed = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('GuiController kapatildi.'));
      this.pending.delete(id);
    }
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.stdin.write(`${JSON.stringify({ id: 0, op: 'exit' })}\n`);
      } catch {}
      try {
        this.proc.kill();
      } catch {}
    }
    this.proc = null;
    this.readyPromise = null;
  }
}

module.exports = {
  GuiController,
  normToAbs,
  absToNorm,
  resolveKeyCodes,
  VK_MAP,
};
