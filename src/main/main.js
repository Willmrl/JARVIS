const path = require('path');
const zlib = require('zlib');
const {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  globalShortcut,
  screen,
  shell,
  clipboard,
  Notification,
  nativeImage,
  session,
} = require('electron');

const { ConfigStore } = require('./config-store');
const { MemoryStore } = require('./memory-store');
const { ToolExecutor } = require('./tools/tool-executor');
const { LiveSessionManager } = require('./ai/live-session');
const { ClassicSessionManager } = require('./ai/classic-session');
const { RoutineScheduler } = require('./tools/routine-scheduler');
const { synthesizeEdgeTts } = require('./ai/tts-service');
const telemetry = require('./tools/system-telemetry');
const screenVision = require('./tools/screen-vision');
const { disposeSharedRustCore } = require('./native-bridge');

const IS_SMOKE_TEST = process.argv.includes('--smoke-test');

// Ensure offline wake-word AudioContext & TTS never start suspended waiting for a mouse click
try {
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
} catch {}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let isMiniMode = false;
let telemetryTimer = null;
let cameraCaptureAuthorized = false;
const pendingCameraCaptures = new Map();

let configStore;
let memoryStore;
let toolExecutor;
let liveSession;
let classicSession;
let routineScheduler;
let registeredMuteHotkey = '';

/**
 * Generates an in-memory 32x32 Monochrome Titanium & Surgical White Precision Core PNG icon for Tray & Window.
 */
function createArcReactorIcon() {
  const size = 32;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const px = rowStart + 1 + x * 4;

      let r = 0, g = 0, b = 0, a = 0;
      if (dist <= 14.5) {
        r = 10; g = 11; b = 14; a = 250;
      }
      if (dist >= 11.2 && dist <= 13.4) {
        r = 248; g = 250; b = 252; a = 255;
      } else if (dist <= 4.2) {
        r = 248; g = 250; b = 252; a = 255;
      } else if (dist <= 8.2 && dist >= 7.0) {
        r = 148; g = 163; b = 184; a = 230;
      }
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);

  return nativeImage.createFromBuffer(png);
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function setMiniMode(enabled) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  isMiniMode = Boolean(enabled);

  if (isMiniMode) {
    const { workArea } = screen.getPrimaryDisplay();
    mainWindow.setMinimumSize(190, 190);
    mainWindow.setSize(220, 220, true);
    mainWindow.setPosition(workArea.x + workArea.width - 245, workArea.y + workArea.height - 245);
    mainWindow.setAlwaysOnTop(true, 'floating');
  } else {
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setMinimumSize(980, 640);
    mainWindow.setSize(1280, 780, true);
    mainWindow.center();
  }

  sendToRenderer('window:mini-mode-changed', isMiniMode);
  return isMiniMode;
}

function showHud() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  const icon = createArcReactorIcon();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 780,
    minWidth: 980,
    minHeight: 640,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    icon,
    show: !IS_SMOKE_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.on('close', (e) => {
    if (!isQuitting && !IS_SMOKE_TEST) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  if (IS_SMOKE_TEST) return;
  const icon = createArcReactorIcon();
  tray = new Tray(icon);
  tray.setToolTip('J.A.R.V.I.S. MK.IX — Precision Avionics');

  const buildMenu = () =>
    Menu.buildFromTemplate([
      {
        label: 'HUD Penceresini Goster',
        click: () => {
          if (isMiniMode) setMiniMode(false);
          showHud();
        },
      },
      {
        label: isMiniMode ? 'Tam HUD Moduna Gec' : 'Mini Arc Reactor Widget',
        click: () => {
          showHud();
          setMiniMode(!isMiniMode);
          tray.setContextMenu(buildMenu());
        },
      },
      {
        label: 'Dinlemeyi Ac / Kapat (Alt+Space)',
        click: () => {
          showHud();
          sendToRenderer('shortcut:toggle-listen');
        },
      },
      { type: 'separator' },
      {
        label: 'JARVIS\'i Kapat',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);

  tray.setContextMenu(buildMenu());
  tray.on('double-click', () => {
    showHud();
  });
}

function setupServices() {
  const rootDir = path.resolve(__dirname, '../..');
  configStore = new ConfigStore(rootDir);
  memoryStore = new MemoryStore(configStore.dataDir);

  let hudCaptureDepth = 0;

  const hideHudForCapture = async ({ allowHideMini = false } = {}) => {
    if (IS_SMOKE_TEST || !mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isVisible() && (!isMiniMode || allowHideMini)) {
      hudCaptureDepth += 1;
      if (hudCaptureDepth === 1) {
        mainWindow.setOpacity(0);
        await new Promise((r) => setTimeout(r, 22));
      }
    }
  };

  const restoreHudAfterCapture = async () => {
    if (hudCaptureDepth > 0) {
      hudCaptureDepth -= 1;
      if (hudCaptureDepth === 0 && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setOpacity(1);
      }
    }
  };

  // Moves Mini Widget (or shrinks full HUD) out of the way before a targeted mouse click
  // so JARVIS's always-on-top window NEVER intercepts clicks on bottom-right DM Send buttons!
  const dodgeHudForPointer = async ({ x, y, points } = {}) => {
    if (IS_SMOKE_TEST || !mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return;
    const rawList = Array.isArray(points) && points.length > 0 ? points : [{ x, y }];
    const validPoints = rawList
      .map((p) => ({ x: Number(p?.x), y: Number(p?.y) }))
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    if (validPoints.length === 0) return;

    const primary = screen.getPrimaryDisplay();
    const dispW = primary?.size?.width || 1920;
    const dispH = primary?.size?.height || 1080;
    const dipPoints = validPoints.map((p) => ({
      x: (p.x / 1000) * dispW,
      y: (p.y / 1000) * dispH,
    }));

    const b = mainWindow.getBounds();
    const pad = 28;
    const overlaps = dipPoints.some(
      (pt) =>
        pt.x >= b.x - pad &&
        pt.x <= b.x + b.width + pad &&
        pt.y >= b.y - pad &&
        pt.y <= b.y + b.height + pad
    );

    if (!overlaps) return;

    const wa = primary.workArea || { x: 0, y: 0, width: dispW, height: dispH };
    if (!isMiniMode) {
      setMiniMode(true);
    }

    const miniW = 220;
    const miniH = 220;
    // Candidate safe corners (deliberately exclude top-left fail-safe corner)
    const candidates = [
      { x: wa.x + wa.width - miniW - 25, y: wa.y + 24 }, // top-right
      { x: wa.x + 25, y: wa.y + wa.height - miniH - 25 }, // bottom-left
      { x: wa.x + wa.width - miniW - 25, y: wa.y + wa.height - miniH - 25 }, // bottom-right
    ];

    // Maximize minimum clearance to ALL target points in the action/batch
    let best = candidates[0];
    let bestMinDist = -1;
    for (const c of candidates) {
      const cx = c.x + miniW / 2;
      const cy = c.y + miniH / 2;
      let minDist = Infinity;
      for (const pt of dipPoints) {
        const d = Math.hypot(cx - pt.x, cy - pt.y);
        if (d < minDist) minDist = d;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        best = c;
      }
    }

    mainWindow.setPosition(Math.round(best.x), Math.round(best.y));
    try {
      mainWindow.blur();
    } catch {}
    await new Promise((r) => setTimeout(r, 20));
  };

  // Single-frame on-demand webcam capture — ONLY unlocked AFTER explicit user approval!
  const requestRendererCameraFrame = async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new Error('Kamera erisimi icin pencere hazir degil.');
    }
    const requestId = `cam_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    cameraCaptureAuthorized = true;
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCameraCaptures.delete(requestId);
          reject(new Error('Kamera goruntu yakalama zaman asimina ugradi.'));
        }, 12000);
        pendingCameraCaptures.set(requestId, {
          resolve: (data) => {
            clearTimeout(timer);
            pendingCameraCaptures.delete(requestId);
            resolve(data);
          },
          reject: (err) => {
            clearTimeout(timer);
            pendingCameraCaptures.delete(requestId);
            reject(err);
          },
        });
        sendToRenderer('camera:capture-request', { requestId });
      });
    } finally {
      cameraCaptureAuthorized = false;
    }
  };

  toolExecutor = new ToolExecutor({
    configStore,
    memoryStore,
    shell,
    clipboard,
    beforeScreenCapture: hideHudForCapture,
    afterScreenCapture: restoreHudAfterCapture,
    beforePointerAction: dodgeHudForPointer,
    captureCameraFrame: requestRendererCameraFrame,
    onTimerFired: async ({ id, message }) => {
      try {
        if (Notification.isSupported()) {
          new Notification({ title: 'J.A.R.V.I.S. Hatirlatici', body: message }).show();
        }
      } catch {}

      const cfg = configStore.getConfig();
      const spoken = cfg.persona === 'classic_jarvis'
        ? `Efendim, zamanlayici doldu: ${message}`
        : `Hatirlatici zamani geldi: ${message}`;
      const tts = await synthesizeEdgeTts(spoken, cfg.edgeVoice).catch(() => null);
      sendToRenderer('tools:timer-fired', { id, message, spoken, tts });
    },
    onPersonaChanged: (mode) => {
      sendToRenderer('config:persona-changed', configStore.getPublicState());
      if (liveSession?.isConnected) {
        setTimeout(() => liveSession.reconnectIfActive().catch(() => {}), 900);
      }
      return mode;
    },
    onControlModeChanged: (mode) => {
      sendToRenderer('config:persona-changed', configStore.getPublicState());
      if (liveSession?.isConnected) {
        setTimeout(() => liveSession.reconnectIfActive().catch(() => {}), 900);
      }
      return mode;
    },
  });

  liveSession = new LiveSessionManager({
    configStore,
    memoryStore,
    toolExecutor,
    computerUseBroker: toolExecutor.computerUseBroker,
  });
  classicSession = new ClassicSessionManager({ configStore, memoryStore, toolExecutor });
  routineScheduler = new RoutineScheduler({ memoryStore });

  routineScheduler.on('routine-fired', async (routine) => {
    try {
      if (Notification.isSupported()) {
        new Notification({
          title: `J.A.R.V.I.S. // ${routine.title}`,
          body: routine.message,
        }).show();
      }
    } catch {}
    const cfg = configStore.getConfig();
    const tts = await synthesizeEdgeTts(routine.message, cfg.edgeVoice).catch(() => null);
    sendToRenderer('routine:fired', { routine, tts });
  });

  toolExecutor.on('memory-updated', (snapshot) => {
    sendToRenderer('memory:updated', snapshot);
  });

  // Forward ToolExecutor & AutonomousAgent events
  let wasMiniBeforeAuto = false;
  toolExecutor.autonomousAgent.on('started', ({ goal, maxSteps }) => {
    wasMiniBeforeAuto = isMiniMode;
    if (!isMiniMode && mainWindow && !mainWindow.isDestroyed()) {
      setMiniMode(true);
    }
    if (mainWindow && !mainWindow.isDestroyed() && !IS_SMOKE_TEST) {
      try {
        mainWindow.blur();
      } catch {}
    }
    sendToRenderer('autonomous:status', { running: true, goal, maxSteps });
  });
  toolExecutor.autonomousAgent.on('step', (stepInfo) => {
    sendToRenderer('autonomous:step', stepInfo);
  });
  toolExecutor.autonomousAgent.on('verification-rejected', ({ step, maxSteps, missing }) => {
    sendToRenderer('autonomous:step', {
      step,
      maxSteps: maxSteps || configStore.getConfig().autonomousMaxSteps || 20,
      action: 'verify_retry',
      thought: `Eksik adim tespit edildi, devam ediliyor: ${missing}`,
    });
  });
  toolExecutor.autonomousAgent.on('finished', ({ goal, result }) => {
    sendToRenderer('autonomous:status', { running: false, goal, result });
    if (!wasMiniBeforeAuto && isMiniMode && mainWindow && !mainWindow.isDestroyed()) {
      setMiniMode(false);
    }
  });

  toolExecutor.on('tool-event', (ev) => sendToRenderer('tools:event', ev));
  toolExecutor.on('confirm-request', (req) => {
    if (isMiniMode) setMiniMode(false);
    showHud();
    sendToRenderer('tools:confirm-request', req);
  });
  toolExecutor.on('confirm-resolved', (res) => sendToRenderer('tools:confirm-resolved', res));
  toolExecutor.on('timers-updated', (list) => sendToRenderer('tools:timers-updated', list));

  // Forward LiveSession events (always handle 'error' to avoid uncaught EventEmitter crash)
  liveSession.on('error', (errMsg) => {
    sendToRenderer('live:status', { state: 'error', error: String(errMsg || 'Live oturum hatasi') });
  });
  liveSession.on('tool-result-offline', async ({ name, result }) => {
    if (!result) return;
    let summary = '';
    if (name === 'autonomous_screen_task') {
      summary =
        result.summary ||
        (result.completed
          ? 'Otonom gorev tamamlandi.'
          : 'Otonom gorev tam olarak tamamlanamadi, lutfen ekrani kontrol edin.');
    } else if (name === 'capture_and_analyze_camera') {
      summary = result.analysis || result.message || result.error || '';
    }
    if (!summary) return;
    const cfg = configStore.getConfig();
    const tts = await synthesizeEdgeTts(summary, cfg.edgeVoice).catch(() => null);
    sendToRenderer('live:offline-result', { name, result, spoken: summary, tts });
  });
  liveSession.on('status', (st) => sendToRenderer('live:status', st));
  liveSession.on('interaction-status', (st) => sendToRenderer('live:interaction-status', st));
  liveSession.on('audio-out', (chunk) => sendToRenderer('live:audio-out', chunk));
  liveSession.on('interrupted', () => sendToRenderer('live:interrupted'));
  liveSession.on('input-transcript', (tr) => sendToRenderer('live:input-transcript', tr));
  liveSession.on('output-transcript', (tr) => sendToRenderer('live:output-transcript', tr));
  liveSession.on('turn-complete', (tr) => sendToRenderer('live:turn-complete', tr));

  if (!IS_SMOKE_TEST) {
    // Pre-warm persistent Win32 GUI worker in background so first task has 0ms cold start
    setTimeout(() => {
      toolExecutor?.guiController?.warmup?.().catch(() => {});
    }, 600);
  }
}

function applyAutoStartSetting(enabled) {
  if (IS_SMOKE_TEST) return;
  const rootDir = path.resolve(__dirname, '../..');
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      args: app.isPackaged ? ['--autostart'] : [rootDir, '--autostart'],
    });
  } catch {}
}

function syncMuteHotkey(cfg) {
  if (IS_SMOKE_TEST) return;
  if (registeredMuteHotkey) {
    try {
      globalShortcut.unregister(registeredMuteHotkey);
    } catch {}
    registeredMuteHotkey = '';
  }
  if (cfg.micMuteHotkeyEnabled && cfg.micMuteHotkey) {
    try {
      const ok = globalShortcut.register(cfg.micMuteHotkey, () => {
        sendToRenderer('shortcut:toggle-mic-mute');
      });
      if (ok) registeredMuteHotkey = cfg.micMuteHotkey;
    } catch {}
  }
}

function registerIpc() {
  ipcMain.handle('window:control', (_e, action) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'hide') mainWindow.hide();
    else if (action === 'quit') {
      isQuitting = true;
      app.quit();
    } else if (action === 'maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    }
  });

  ipcMain.handle('window:mini-mode', (_e, enabled) => setMiniMode(enabled));
  ipcMain.handle('shell:open-external', async (_e, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
      return true;
    }
    return false;
  });

  ipcMain.handle('config:get', () => configStore.getPublicState());
  ipcMain.handle('config:update', async (_e, patch) => {
    const prev = configStore.getConfig();
    configStore.updateConfig(patch);
    const next = configStore.getConfig();

    if (prev.launchAtStartup !== next.launchAtStartup) {
      applyAutoStartSetting(next.launchAtStartup);
    }
    if (
      prev.micMuteHotkeyEnabled !== next.micMuteHotkeyEnabled ||
      prev.micMuteHotkey !== next.micMuteHotkey
    ) {
      syncMuteHotkey(next);
    }
    if (
      liveSession.isConnected &&
      (prev.persona !== next.persona ||
        prev.liveVoice !== next.liveVoice ||
        prev.liveModel !== next.liveModel ||
        prev.liveThinkingLevel !== next.liveThinkingLevel ||
        prev.liveNonBlockingEnabled !== next.liveNonBlockingEnabled ||
        prev.controlMode !== next.controlMode)
    ) {
      liveSession.reconnectIfActive().catch(() => {});
    }
    const state = configStore.getPublicState();
    sendToRenderer('config:persona-changed', state);
    return state;
  });

  ipcMain.handle('config:set-api-key', (_e, key) => configStore.setApiKey(key));
  ipcMain.handle('config:set-nvidia-api-key', (_e, key) => configStore.setNvidiaApiKey(key));
  ipcMain.handle('memory:get', () => memoryStore.getSnapshot());
  ipcMain.handle('memory:add-fact', (_e, { key, value }) => {
    const saved = memoryStore.rememberFact(key, value);
    const snap = memoryStore.getSnapshot();
    sendToRenderer('memory:updated', snap);
    return saved;
  });
  ipcMain.handle('memory:delete-fact', (_e, key) => {
    const res = memoryStore.forgetFact(key);
    const snap = memoryStore.getSnapshot();
    sendToRenderer('memory:updated', snap);
    return res;
  });
  ipcMain.handle('routines:list', () => memoryStore.listRoutines());
  ipcMain.handle('routines:add', (_e, payload) => {
    const routine = memoryStore.addRoutine(payload);
    sendToRenderer('memory:updated', memoryStore.getSnapshot());
    return routine;
  });
  ipcMain.handle('routines:toggle', (_e, { id, enabled }) => {
    const updated = memoryStore.toggleRoutine(id, enabled);
    sendToRenderer('memory:updated', memoryStore.getSnapshot());
    return updated;
  });
  ipcMain.handle('routines:delete', (_e, id) => {
    const res = memoryStore.deleteRoutine(id);
    sendToRenderer('memory:updated', memoryStore.getSnapshot());
    return res;
  });
  ipcMain.handle('routines:test', (_e, id) => routineScheduler.triggerNow(id));
  ipcMain.handle('wake:show-hud', () => {
    if (isMiniMode) setMiniMode(false);
    showHud();
    return true;
  });
  ipcMain.on('camera:capture-response', (_e, payload) => {
    const reqId = payload?.requestId;
    if (!reqId) return;
    const entry = pendingCameraCaptures.get(reqId);
    if (!entry) return;
    if (payload.error) {
      entry.reject(new Error(payload.error));
    } else {
      entry.resolve({
        base64: payload.base64,
        mimeType: payload.mimeType || 'image/jpeg',
        width: payload.width || 0,
        height: payload.height || 0,
      });
    }
  });

  ipcMain.handle('system:telemetry', () => telemetry.getSystemStats({ detailed: false }));
  ipcMain.handle('system:weather', (_e, city) =>
    telemetry.getWeather(city || configStore.getConfig().city)
  );
  ipcMain.handle('screen:capture', async (_e, opts = {}) => {
    const hideHud = Boolean(opts && opts.hideHud);
    const annotateGrid = Boolean(opts && opts.annotateGrid);
    if (hideHud && toolExecutor?.beforeScreenCapture) {
      await toolExecutor.beforeScreenCapture({ allowHideMini: false }).catch(() => {});
    }
    try {
      return await screenVision.captureScreenJpeg({
        width: hideHud ? 1600 : 1280,
        height: hideHud ? 900 : 720,
        quality: hideHud ? 88 : 82,
        annotateGrid,
        guiController: toolExecutor?.guiController || null,
      });
    } finally {
      if (hideHud && toolExecutor?.afterScreenCapture) {
        await toolExecutor.afterScreenCapture().catch(() => {});
      }
    }
  });
  ipcMain.handle('tts:test', (_e, text) =>
    synthesizeEdgeTts(text || 'Sistemler cevrimici, Efendim. Emirlerinizi bekliyorum.', configStore.getConfig().edgeVoice)
  );

  ipcMain.handle('live:connect', () => liveSession.connect());
  ipcMain.handle('live:disconnect', () => {
    liveSession.disconnect();
    return { disconnected: true };
  });
  ipcMain.on('live:audio-in', (_e, base64Pcm) => liveSession.sendAudioChunk(base64Pcm));
  ipcMain.on('live:audio-end', () => liveSession.sendAudioStreamEnd());
  ipcMain.on('live:screen-in', (_e, base64Jpeg) => liveSession.sendScreenFrame(base64Jpeg));
  ipcMain.handle('live:text', (_e, text) => liveSession.sendText(text));

  ipcMain.handle('classic:turn', (_e, payload) => classicSession.sendTurn(payload));
  ipcMain.handle('tools:confirm-resolve', (_e, { requestId, approved }) =>
    toolExecutor.resolveConfirmation(requestId, approved)
  );
  ipcMain.handle('autonomous:abort', () => {
    const aborted = toolExecutor.abortAutonomousTask('HUD Acil Durdurma butonu');
    return { aborted };
  });
}

function registerShortcuts() {
  if (IS_SMOKE_TEST) return;
  try {
    globalShortcut.register('Alt+Space', () => {
      showHud();
      sendToRenderer('shortcut:toggle-listen');
    });
    globalShortcut.register('CommandOrControl+Shift+J', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        showHud();
      }
    });
    globalShortcut.register('CommandOrControl+Shift+X', () => {
      const aborted = toolExecutor?.abortAutonomousTask('Ctrl+Shift+X acil durdurma');
      if (aborted) {
        showHud();
        sendToRenderer('autonomous:status', {
          running: false,
          aborted: true,
          reason: 'Ctrl+Shift+X acil durdurma',
        });
      }
    });
    syncMuteHotkey(configStore.getConfig());
  } catch {}
}

function startTelemetryLoop() {
  const push = async () => {
    try {
      const stats = await telemetry.getSystemStats({ detailed: false });
      sendToRenderer('system:telemetry-update', stats);
    } catch {}
  };
  push();
  telemetryTimer = setInterval(push, 2500);
}

app.whenReady().then(async () => {
  // Grant microphone & notifications; strictly LOCK camera (video) unless explicitly approved!
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) => {
    if (permission === 'audioCapture' || permission === 'notifications') {
      return true;
    }
    if (permission === 'media') {
      const mt = details?.mediaType;
      if (mt === 'audio') return true;
      if (mt === 'video') return Boolean(cameraCaptureAuthorized);
      return Boolean(cameraCaptureAuthorized);
    }
    if (permission === 'camera' || permission === 'videoCapture') {
      return Boolean(cameraCaptureAuthorized);
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (permission === 'audioCapture' || permission === 'notifications') {
      return callback(true);
    }
    if (permission === 'media') {
      const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
      if (types.length === 0) {
        return callback(Boolean(cameraCaptureAuthorized));
      }
      if (types.includes('video')) {
        return callback(Boolean(cameraCaptureAuthorized));
      }
      return callback(types.every((t) => t === 'audio'));
    }
    if (permission === 'camera' || permission === 'videoCapture') {
      return callback(Boolean(cameraCaptureAuthorized));
    }
    callback(false);
  });

  setupServices();
  registerIpc();
  createWindow();
  createTray();
  registerShortcuts();

  if (IS_SMOKE_TEST) {
    const errors = [];
    mainWindow.webContents.on('console-message', (_e, level, message) => {
      if (level >= 3) errors.push(`console:${message}`);
    });
    mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
      errors.push(`load:${code}:${desc}`);
    });
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const stats = await telemetry.getSystemStats({ detailed: false });
        sendToRenderer('system:telemetry-update', stats);
        setTimeout(() => {
          if (errors.length > 0) {
            console.error('SMOKE_TEST_ERRORS:', errors.join(' | '));
            app.exit(1);
          } else {
            console.log('SMOKE_TEST_OK');
            app.exit(0);
          }
        }, 800);
      } catch (err) {
        console.error('SMOKE_TEST_FAILED:', err);
        app.exit(1);
      }
    });
    return;
  }

  startTelemetryLoop();
  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      try {
        toolExecutor.restoreTimers();
        routineScheduler.start();
        routineScheduler.checkStartupRoutines();
      } catch {}
    }, 3500);
  });
});

app.on('will-quit', () => {
  if (telemetryTimer) clearInterval(telemetryTimer);
  try {
    globalShortcut.unregisterAll();
  } catch {}
  try {
    liveSession?.disconnect();
    routineScheduler?.stop();
    toolExecutor?.dispose();
    disposeSharedRustCore();
  } catch {}
});

app.on('window-all-closed', () => {
  if (IS_SMOKE_TEST) app.quit();
});
