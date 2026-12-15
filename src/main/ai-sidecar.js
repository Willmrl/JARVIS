/**
 * J.A.R.V.I.S. AI-Only Sidecar (Node.js)
 *
 * Architectural boundary — "NEVER use Rust where Rust should NOT be used":
 * This lightweight headless worker handles ONLY network-bound AI SDKs & orchestration:
 *   - @google/genai v3.9.0 (gemini-4-live WebSocket + gemini-3.5-flash-lite REST)
 *   - edge-tts-universal (Microsoft Edge neural TTS DRM protocol)
 *   - AutonomousScreenAgent (LLM vision prompt & multi-turn verification state machine)
 *   - ConfigStore / MemoryStore / RoutineScheduler / Weather & Web JSON APIs
 *
 * All native OS, Win32, GDI screen capture, JPEG encoding, NVML GPU telemetry,
 * CoreAudio COM volume, tray, global hotkeys, and WebView2 HUD rendering run in Rust!
 */
const path = require('path');
const readline = require('readline');
const { ConfigStore } = require('./config-store');
const { MemoryStore } = require('./memory-store');
const { ToolExecutor } = require('./tools/tool-executor');
const { LiveSessionManager } = require('./ai/live-session');
const { ClassicSessionManager } = require('./ai/classic-session');
const { RoutineScheduler } = require('./tools/routine-scheduler');
const { synthesizeEdgeTts } = require('./ai/tts-service');
const telemetry = require('./tools/system-telemetry');
const screenVision = require('./tools/screen-vision');
const { getSharedRustCore, disposeSharedRustCore } = require('./native-bridge');

const ROOT_DIR = path.resolve(__dirname, '../..');
const IS_SMOKE_TEST = process.argv.includes('--smoke-test');

const pendingHostCalls = new Map();
let nextHostCallId = 1;

function writeLine(obj) {
  try {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } catch {}
}

function emitToRenderer(channel, payload) {
  writeLine({ type: 'event', channel, payload });
}

function callHost(action, payload = {}, timeoutMs = 15000) {
  const id = nextHostCallId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingHostCalls.delete(id);
      reject(new Error(`Rust host callback timeout (${action})`));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    pendingHostCalls.set(id, { resolve, reject, timer });
    writeLine({ type: 'host_call', id, action, payload });
  });
}

const configStore = new ConfigStore(ROOT_DIR);
const memoryStore = new MemoryStore(configStore.dataDir);

const nativeShell = {
  openExternal: async (url) => {
    const rust = getSharedRustCore();
    if (rust.isAvailable()) {
      await rust.send('open_url', { url }, 5000);
      return;
    }
    await callHost('open_external', { url }, 5000);
  },
};

const nativeClipboard = {
  readText: () => '',
  writeText: (text) => {
    const rust = getSharedRustCore();
    if (rust.isAvailable()) {
      rust.send('clipboard_write', { text: String(text || '') }, 3000).catch(() => {});
    }
  },
};

const toolExecutor = new ToolExecutor({
  configStore,
  memoryStore,
  shell: nativeShell,
  clipboard: nativeClipboard,
  beforeScreenCapture: async (opts = {}) => {
    await callHost('before_screen_capture', opts, 3000).catch(() => {});
  },
  afterScreenCapture: async () => {
    await callHost('after_screen_capture', {}, 3000).catch(() => {});
  },
  beforePointerAction: async (info = {}) => {
    await callHost('before_pointer_action', info, 3000).catch(() => {});
  },
  captureCameraFrame: async () => {
    return callHost('capture_camera_frame', {}, 14000);
  },
  onTimerFired: async ({ id, message }) => {
    callHost('notify', { title: 'J.A.R.V.I.S. Hatirlatici', body: message }, 3000).catch(() => {});
    const cfg = configStore.getConfig();
    const spoken =
      cfg.persona === 'classic_jarvis'
        ? `Efendim, zamanlayici doldu: ${message}`
        : `Hatirlatici zamani geldi: ${message}`;
    const tts = await synthesizeEdgeTts(spoken, cfg.edgeVoice).catch(() => null);
    emitToRenderer('tools:timer-fired', { id, message, spoken, tts });
  },
  onPersonaChanged: (mode) => {
    emitToRenderer('config:persona-changed', configStore.getPublicState());
    if (liveSession?.isConnected) {
      setTimeout(() => liveSession.reconnectIfActive().catch(() => {}), 900);
    }
    return mode;
  },
  onControlModeChanged: (mode) => {
    emitToRenderer('config:persona-changed', configStore.getPublicState());
    if (liveSession?.isConnected) {
      setTimeout(() => liveSession.reconnectIfActive().catch(() => {}), 900);
    }
    return mode;
  },
});

// Override clipboard_action in sidecar to use async Rust Win32 clipboard cleanly
const origDispatch = toolExecutor._dispatch.bind(toolExecutor);
toolExecutor._dispatch = async (name, args) => {
  if (name === 'clipboard_action') {
    const rust = getSharedRustCore();
    if (rust.isAvailable()) {
      if (args.action === 'read') return rust.send('clipboard_read', {}, 3000);
      if (args.action === 'write') return rust.send('clipboard_write', { text: String(args.text || '') }, 3000);
      throw new Error(`Gecersiz pano eylemi: ${args.action}`);
    }
  }
  return origDispatch(name, args);
};

const liveSession = new LiveSessionManager({
  configStore,
  memoryStore,
  toolExecutor,
  computerUseBroker: toolExecutor.computerUseBroker,
});
const classicSession = new ClassicSessionManager({ configStore, memoryStore, toolExecutor });
const routineScheduler = new RoutineScheduler({ memoryStore });

routineScheduler.on('routine-fired', async (routine) => {
  callHost('notify', { title: `J.A.R.V.I.S. // ${routine.title}`, body: routine.message }, 3000).catch(() => {});
  const cfg = configStore.getConfig();
  const tts = await synthesizeEdgeTts(routine.message, cfg.edgeVoice).catch(() => null);
  emitToRenderer('routine:fired', { routine, tts });
});

toolExecutor.on('memory-updated', (snapshot) => emitToRenderer('memory:updated', snapshot));

let wasMiniBeforeAuto = false;
toolExecutor.autonomousAgent.on('started', async ({ goal, maxSteps }) => {
  try {
    const st = await callHost('auto_started', { goal, maxSteps }, 2000);
    wasMiniBeforeAuto = Boolean(st?.wasMini);
  } catch {}
  emitToRenderer('autonomous:status', { running: true, goal, maxSteps });
});
toolExecutor.autonomousAgent.on('step', (stepInfo) => emitToRenderer('autonomous:step', stepInfo));
toolExecutor.autonomousAgent.on('verification-rejected', ({ step, maxSteps, missing }) => {
  emitToRenderer('autonomous:step', {
    step,
    maxSteps: maxSteps || configStore.getConfig().autonomousMaxSteps || 20,
    action: 'verify_retry',
    thought: `Eksik adim tespit edildi, devam ediliyor: ${missing}`,
  });
});
toolExecutor.autonomousAgent.on('finished', ({ goal, result }) => {
  emitToRenderer('autonomous:status', { running: false, goal, result });
  callHost('auto_finished', { restoreFull: !wasMiniBeforeAuto }, 2000).catch(() => {});
});

toolExecutor.on('tool-event', (ev) => emitToRenderer('tools:event', ev));
toolExecutor.on('confirm-request', (req) => {
  callHost('show_hud_full', {}, 2000).catch(() => {});
  emitToRenderer('tools:confirm-request', req);
});
toolExecutor.on('confirm-resolved', (res) => emitToRenderer('tools:confirm-resolved', res));
toolExecutor.on('timers-updated', (list) => emitToRenderer('tools:timers-updated', list));

liveSession.on('error', (errMsg) => {
  emitToRenderer('live:status', { state: 'error', error: String(errMsg || 'Live oturum hatasi') });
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
  emitToRenderer('live:offline-result', { name, result, spoken: summary, tts });
});
liveSession.on('status', (st) => emitToRenderer('live:status', st));
liveSession.on('interaction-status', (st) => emitToRenderer('live:interaction-status', st));
liveSession.on('audio-out', (chunk) => emitToRenderer('live:audio-out', chunk));
liveSession.on('interrupted', () => emitToRenderer('live:interrupted'));
liveSession.on('input-transcript', (tr) => emitToRenderer('live:input-transcript', tr));
liveSession.on('output-transcript', (tr) => emitToRenderer('live:output-transcript', tr));
liveSession.on('turn-complete', (tr) => emitToRenderer('live:turn-complete', tr));

async function handleInvoke(channel, args = {}) {
  switch (channel) {
    case 'config:get':
      return configStore.getPublicState();
    case 'config:update': {
      const prev = configStore.getConfig();
      configStore.updateConfig(args);
      const next = configStore.getConfig();
      if (prev.launchAtStartup !== next.launchAtStartup) {
        callHost('set_autostart', { enabled: Boolean(next.launchAtStartup) }, 3000).catch(() => {});
      }
      if (
        prev.micMuteHotkeyEnabled !== next.micMuteHotkeyEnabled ||
        prev.micMuteHotkey !== next.micMuteHotkey
      ) {
        callHost(
          'sync_mute_hotkey',
          { enabled: Boolean(next.micMuteHotkeyEnabled), hotkey: next.micMuteHotkey || '' },
          3000
        ).catch(() => {});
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
      emitToRenderer('config:persona-changed', state);
      return state;
    }
    case 'config:set-api-key':
      return configStore.setApiKey(args);
    case 'config:set-nvidia-api-key':
      return configStore.setNvidiaApiKey(args);
    case 'memory:get':
      return memoryStore.getSnapshot();
    case 'memory:add-fact': {
      const saved = memoryStore.rememberFact(args.key, args.value);
      emitToRenderer('memory:updated', memoryStore.getSnapshot());
      return saved;
    }
    case 'memory:delete-fact': {
      const res = memoryStore.forgetFact(args);
      emitToRenderer('memory:updated', memoryStore.getSnapshot());
      return res;
    }
    case 'routines:list':
      return memoryStore.listRoutines();
    case 'routines:add': {
      const routine = memoryStore.addRoutine(args);
      emitToRenderer('memory:updated', memoryStore.getSnapshot());
      return routine;
    }
    case 'routines:toggle': {
      const updated = memoryStore.toggleRoutine(args.id, args.enabled);
      emitToRenderer('memory:updated', memoryStore.getSnapshot());
      return updated;
    }
    case 'routines:delete': {
      const res = memoryStore.deleteRoutine(args);
      emitToRenderer('memory:updated', memoryStore.getSnapshot());
      return res;
    }
    case 'routines:test':
      return routineScheduler.triggerNow(args);
    case 'routines:check-startup':
      if (IS_SMOKE_TEST) return [];
      toolExecutor.restoreTimers();
      routineScheduler.start();
      return routineScheduler.checkStartupRoutines();
    case 'system:weather':
      return telemetry.getWeather(args || configStore.getConfig().city);
    case 'tts:test':
      return synthesizeEdgeTts(
        args || 'Sistemler cevrimici, Efendim. Emirlerinizi bekliyorum.',
        configStore.getConfig().edgeVoice
      );
    case 'live:connect':
      return liveSession.connect();
    case 'live:disconnect':
      liveSession.disconnect();
      return { disconnected: true };
    case 'live:audio-in':
      liveSession.sendAudioChunk(args);
      return true;
    case 'live:audio-end':
      liveSession.sendAudioStreamEnd();
      return true;
    case 'live:screen-in':
      liveSession.sendScreenFrame(args);
      return true;
    case 'live:text':
      return liveSession.sendText(args);
    case 'classic:turn':
      return classicSession.sendTurn(args);
    case 'tools:confirm-resolve':
      return toolExecutor.resolveConfirmation(args.requestId, args.approved);
    case 'autonomous:abort': {
      const reason = typeof args === 'string' && args ? args : 'HUD Acil Durdurma butonu';
      const aborted = toolExecutor.abortAutonomousTask(reason);
      return { aborted };
    }
    case 'screen:capture': {
      const hideHud = Boolean(args && args.hideHud);
      const annotateGrid = Boolean(args && args.annotateGrid);
      if (hideHud && toolExecutor.beforeScreenCapture) {
        await toolExecutor.beforeScreenCapture({ allowHideMini: false }).catch(() => {});
      }
      try {
        return await screenVision.captureScreenJpeg({
          width: hideHud ? 1600 : 1280,
          height: hideHud ? 900 : 720,
          quality: hideHud ? 88 : 82,
          annotateGrid,
          guiController: toolExecutor.guiController,
        });
      } finally {
        if (hideHud && toolExecutor.afterScreenCapture) {
          await toolExecutor.afterScreenCapture().catch(() => {});
        }
      }
    }
    case 'shutdown':
      cleanupAndExit();
      return { ok: true };
    default:
      throw new Error(`Bilinmeyen AI sidecar kanali: ${channel}`);
  }
}

function cleanupAndExit() {
  try {
    liveSession.disconnect();
    routineScheduler.stop();
    toolExecutor.dispose();
    disposeSharedRustCore();
  } catch {}
  process.exit(0);
}


const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  const clean = line.trim();
  if (!clean) return;
  let msg;
  try {
    msg = JSON.parse(clean);
  } catch {
    return;
  }

  if (msg.type === 'host_response') {
    const entry = pendingHostCalls.get(msg.id);
    if (entry) {
      pendingHostCalls.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(msg.error || 'Rust host callback failed'));
    }
    return;
  }

  if (msg.type === 'invoke') {
    try {
      const data = await handleInvoke(msg.channel, msg.args);
      if (msg.id !== undefined && msg.id !== null) {
        writeLine({ type: 'response', id: msg.id, ok: true, data });
      }
    } catch (err) {
      if (msg.id !== undefined && msg.id !== null) {
        writeLine({ type: 'response', id: msg.id, ok: false, error: err?.message || String(err) });
      }
    }
  }
});

rl.on('close', cleanupAndExit);
process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);

writeLine({
  type: 'ready',
  config: configStore.getPublicState(),
});
