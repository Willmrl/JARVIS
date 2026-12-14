const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ConfigStore, VALID_UI_THEMES } = require('../src/main/config-store');
const { MemoryStore } = require('../src/main/memory-store');
const { ToolExecutor } = require('../src/main/tools/tool-executor');
const { GuiController } = require('../src/main/tools/gui-controller');
const { AutonomousScreenAgent } = require('../src/main/ai/autonomous-agent');
const { LiveSessionManager } = require('../src/main/ai/live-session');
const { getSystemStats } = require('../src/main/tools/system-telemetry');
const {
  FUNCTION_DECLARATIONS,
  TIER2_TOOLS,
  ALWAYS_CONFIRM_TOOLS,
} = require('../src/main/tools/tool-declarations');
const { buildSystemInstruction } = require('../src/main/personas');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mk9-'));
}

test('ConfigStore defaults uiTheme to titanium, validates stark_gold, sanitizes invalid values, and persists to disk', () => {
  const dir = makeTempDir();
  try {
    assert.deepEqual(VALID_UI_THEMES, ['titanium', 'stark_gold']);
    const store = new ConfigStore(dir);
    assert.equal(store.getConfig().uiTheme, 'titanium');
    assert.deepEqual(store.getPublicState().availableUiThemes, ['titanium', 'stark_gold']);

    const gold = store.updateConfig({ uiTheme: 'stark_gold' });
    assert.equal(gold.uiTheme, 'stark_gold');

    const reloaded = new ConfigStore(dir);
    assert.equal(reloaded.getConfig().uiTheme, 'stark_gold');

    // Invalid theme must sanitize back to titanium
    const sanitized = reloaded.updateConfig({ uiTheme: 'neon_cyan_legacy' });
    assert.equal(sanitized.uiTheme, 'titanium');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('capture_and_analyze_camera ALWAYS requires explicit confirmation even in full_autonomous mode', async () => {
  const dir = makeTempDir();
  const configStore = new ConfigStore(dir);
  const memoryStore = new MemoryStore(configStore.dataDir);
  assert.equal(configStore.getConfig().controlMode, 'full_autonomous');

  assert.ok(FUNCTION_DECLARATIONS.some((d) => d.name === 'capture_and_analyze_camera'));
  assert.ok(TIER2_TOOLS.has('capture_and_analyze_camera'));
  assert.ok(ALWAYS_CONFIRM_TOOLS.has('capture_and_analyze_camera'));

  let captureCalls = 0;
  let analyzeArgs = null;

  const executor = new ToolExecutor({
    configStore,
    memoryStore,
    captureCameraFrame: async () => {
      captureCalls += 1;
      return { base64: 'FAKE_CAMERA_JPEG', mimeType: 'image/jpeg', width: 1280, height: 720 };
    },
    adapters: {
      analyzeCameraFrame: async (opts) => {
        analyzeArgs = opts;
        return { analysis: 'Elinizde mavi bir tukenmez kalem goruyorum.', resolution: '1280x720', cameraClosed: true };
      },
    },
  });

  try {
    // 1. Reject confirmation -> camera MUST NOT open
    let seenReq = null;
    executor.once('confirm-request', (req) => {
      seenReq = req;
      assert.equal(req.toolName, 'capture_and_analyze_camera');
      assert.match(req.title, /Kamera/i);
      executor.resolveConfirmation(req.requestId, false);
    });

    const denied = await executor.execute('capture_and_analyze_camera', {
      question: 'Kameraya ne gosteriyorum?',
    });
    assert.ok(seenReq, 'confirm-request must fire even in full_autonomous mode');
    assert.equal(denied.cancelled, true);
    assert.equal(captureCalls, 0);

    // 2. Approve via voice ("onayla") -> captures once, analyzes, reports cameraClosed
    executor.once('confirm-request', () => {
      const voice = executor.tryVoiceConfirmation('evet onayla');
      assert.equal(voice.approved, true);
    });

    const approved = await executor.execute('capture_and_analyze_camera', {
      question: 'Elimde ne var?',
    });
    assert.equal(captureCalls, 1);
    assert.equal(approved.cameraClosed, true);
    assert.match(approved.analysis, /kalem/i);
    assert.equal(analyzeArgs.imageBase64, 'FAKE_CAMERA_JPEG');
    assert.equal(analyzeArgs.question, 'Elimde ne var?');

    // 3. Persona prompt enforces explicit-only camera privacy rule
    const prompt = buildSystemInstruction('classic_jarvis', { controlMode: 'full_autonomous' });
    assert.match(prompt, /capture_and_analyze_camera/);
    assert.match(prompt, /kamerama bak/i);
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GuiController fast Win32 worker supports getState, fast volume query, and executeBatch in minimal latency', async () => {
  const gui = new GuiController();
  try {
    const warmed = await gui.warmup();
    assert.equal(warmed, true);

    const t0 = Date.now();
    const state = await gui.getState();
    const stateMs = Date.now() - t0;
    assert.ok(state.cursor && typeof state.cursor.x === 'number');
    assert.ok(state.foreground && typeof state.foreground.title === 'string');
    assert.ok(Array.isArray(state.windows));
    assert.ok(stateMs < 350, `Expected getState() < 350ms, got ${stateMs}ms`);

    const t1 = Date.now();
    const vol = await gui.controlVolume('get');
    const volMs = Date.now() - t1;
    assert.ok(typeof vol.volume === 'number' && vol.volume >= 0 && vol.volume <= 100);
    assert.equal(typeof vol.muted, 'boolean');
    assert.ok(volMs < 350, `Expected persistent controlVolume('get') < 350ms, got ${volMs}ms`);

    const t2 = Date.now();
    const batchRes = await gui.executeBatch([{ op: 'sleep', ms: 10 }, { op: 'sleep', ms: 10 }], 5);
    const batchMs = Date.now() - t2;
    assert.equal(batchRes.executed, 2);
    assert.ok(batchMs < 350, `Expected executeBatch() < 350ms, got ${batchMs}ms`);

    // Single-IPC captureAndState fast GDI screenshot + window state (20x faster than desktopCapturer)
    await gui.captureAndState({ width: 1152, height: 648, quality: 74, annotateGrid: true });
    const t3 = Date.now();
    const combo = await gui.captureAndState({ width: 1152, height: 648, quality: 74, annotateGrid: true });
    const comboMs = Date.now() - t3;
    assert.ok(combo.screenshot.base64.length > 2000);
    assert.equal(combo.screenshot.diffFingerprint.length, 48 * 48 * 3);
    assert.ok(combo.state.cursor && Array.isArray(combo.state.windows));
    assert.ok(comboMs < 250, `Expected warm captureAndState() < 250ms, got ${comboMs}ms`);
  } finally {
    gui.dispose();
  }
});

test('LiveSessionManager prevents pre-confirmation speech from auto-approving camera and cancels camera confirmation on toolCallCancellation', async () => {
  const dir = makeTempDir();
  const configStore = new ConfigStore(dir);
  const memoryStore = new MemoryStore(configStore.dataDir);
  let captureCalls = 0;

  const executor = new ToolExecutor({
    configStore,
    memoryStore,
    captureCameraFrame: async () => {
      captureCalls += 1;
      return { base64: 'FAKE_CAM', mimeType: 'image/jpeg', width: 1280, height: 720 };
    },
    adapters: {
      analyzeCameraFrame: async () => ({ analysis: 'Mavi kalem goruyorum.', cameraClosed: true }),
    },
  });

  const live = new LiveSessionManager({ configStore, memoryStore, toolExecutor: executor });
  live.isConnected = false;
  live.session = null;

  try {
    // 1. User says "Evet, kamerama bak" BEFORE confirm-request opens
    await live._handleServerMessage({
      serverContent: { inputTranscription: { text: 'Evet, kamerama bak', finished: false } },
    });

    // Start camera tool call (triggers confirm-request asynchronously)
    const callPromise = live._handleServerMessage({
      toolCall: {
        functionCalls: [{ id: 'cam_1', name: 'capture_and_analyze_camera', args: { question: 'Ne var?' } }],
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(executor.pendingConfirmations.size, 1);

    // Trailing punctuation arrives on old turn -> MUST NOT auto-approve from earlier "Evet"!
    await live._handleServerMessage({
      serverContent: { inputTranscription: { text: ' lutfen', finished: true } },
    });
    assert.equal(executor.pendingConfirmations.size, 1, 'Pre-confirmation "Evet" must NOT auto-approve camera');
    assert.equal(captureCalls, 0);

    // Now user explicitly says "onayla" AFTER confirmation opened -> approves cleanly!
    await live._handleServerMessage({
      serverContent: { inputTranscription: { text: ' onayla', finished: true } },
    });
    await callPromise;
    assert.equal(captureCalls, 1);

    // 2. toolCallCancellation while camera confirmation is open MUST cancel confirmation without opening camera
    const cancelPromise = live._handleServerMessage({
      toolCall: {
        functionCalls: [{ id: 'cam_2', name: 'capture_and_analyze_camera', args: { question: 'Bak' } }],
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(executor.pendingConfirmations.size, 1);

    await live._handleServerMessage({
      toolCallCancellation: { ids: ['cam_2'] },
    });
    await cancelPromise;
    assert.equal(executor.pendingConfirmations.size, 0);
    assert.equal(captureCalls, 1, 'Cancelled camera tool call must NEVER capture a frame');
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getSystemStats warm telemetry ticks avoid PowerShell/WMI thrashing (<100ms)', async () => {
  await getSystemStats({ detailed: false });
  const t0 = Date.now();
  const warm = await getSystemStats({ detailed: false });
  const ms = Date.now() - t0;
  assert.equal(typeof warm.cpuPercent, 'number');
  assert.equal(typeof warm.ramPercent, 'number');
  assert.ok(ms < 100, `Expected warm getSystemStats() < 100ms, got ${ms}ms`);
});

test('AutonomousScreenAgent routes 5-action macro sequence through native executeBatch and uses single-call getState()', async () => {
  const dir = makeTempDir();
  const configStore = new ConfigStore(dir);
  let stateCalls = 0;
  const batches = [];

  const fakeGui = {
    getState: async () => {
      stateCalls += 1;
      return {
        cursor: { x: 500, y: 500 },
        foreground: { title: 'Browser', processName: 'chrome' },
        windows: [{ ProcessName: 'chrome', MainWindowTitle: 'Browser' }],
      };
    },
    executeBatch: async (ops) => {
      batches.push(ops);
      return { executed: ops.length };
    },
    releaseAllModifiers: async () => ({ released: true }),
  };

  let turn = 0;
  const agent = new AutonomousScreenAgent({
    configStore,
    guiController: fakeGui,
    captureScreen: async () => ({
      base64: 'ZmFrZQ==',
      mimeType: 'image/jpeg',
      width: 1152,
      height: 648,
      diffFingerprint: new Uint8Array(48 * 48 * 3).fill(turn * 40),
    }),
    openApplication: async () => ({ opened: true }),
    generateDecision: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          observation: 'Form acik.',
          subgoals: [{ step: 'Form doldur ve gonder', done: false }],
          thought: '5 mikro aksiyonu tek turda native batch ile calistiriyorum',
          action: 'click',
          actions: [
            { action: 'click', x: 200, y: 200 },
            { action: 'type', text: 'Ali' },
            { action: 'shortcut', keys: ['tab'] },
            { action: 'type', text: 'Merhaba' },
            { action: 'click', x: 800, y: 700 },
          ],
        };
      }
      return {
        observation: 'Form gonderildi.',
        subgoals: [{ step: 'Form doldur ve gonder', done: true }],
        thought: 'Tamamlandi.',
        action: 'done',
        verified_evidence: 'Gonderildi mesaji ekranda.',
        summary: 'Form tek turda doldurulup gonderildi.',
      };
    },
    verifyCompletion: async () => ({ verified: true, missing: '' }),
  });

  try {
    const res = await agent.runTask({ goal: 'Form doldur', maxSteps: 4 });
    assert.equal(res.completed, true);
    assert.equal(stateCalls, 2);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].length, 5);
    assert.deepEqual(
      batches[0].map((o) => o.op),
      ['click', 'type', 'shortcut', 'type', 'click']
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Mark IX Precision Avionics UI satisfies design bans, dual-theme tokens, DOM ID preservation, and wake/camera hardening', () => {
  const root = path.resolve(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/renderer/styles/hud.css'), 'utf8');
  const reactor = fs.readFileSync(path.join(root, 'src/renderer/js/arc-reactor.js'), 'utf8');
  const wake = fs.readFileSync(path.join(root, 'src/renderer/js/wake-word-engine.js'), 'utf8');
  const mainJs = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');

  // Zero banned neon cyan colors in renderer
  for (const [label, src] of [['index.html', html], ['hud.css', css], ['arc-reactor.js', reactor]]) {
    assert.doesNotMatch(src, /#38bdf8/i, `${label} must not contain banned #38bdf8`);
    assert.doesNotMatch(src, /#22d3ee/i, `${label} must not contain banned #22d3ee`);
  }

  // Zero CRT scanlines & zero circular donut gauges
  assert.doesNotMatch(html, /hud-scanlines/);
  assert.doesNotMatch(html, /gauge-svg/);
  assert.doesNotMatch(css, /hud-scanlines/);

  // Dual-theme tokens & reduced motion support
  assert.match(css, /:root\[data-theme="titanium"\]/);
  assert.match(css, /:root\[data-theme="stark_gold"\]/);
  assert.match(css, /--signal-amber:\s*#F59E0B/i);
  assert.match(css, /--signal-crimson:\s*#FF3B30/i);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /tabular-nums/);

  // Required preserved DOM IDs
  const requiredIds = [
    'btnVoiceMain', 'btnMicMute', 'textCommandForm', 'textCommandInput',
    'arcReactorCanvas', 'miniReactorCanvas', 'valCpu', 'valRam', 'valGpu', 'valBat',
    'engineSwitch', 'personaSwitch', 'controlModeSwitch', 'chkLiveVision', 'chkWakeWord',
    'tabChat', 'tabActions', 'tabMemory', 'tabControls', 'confirmCard', 'settingsModal',
    'themeSelector', 'intelDrawerShell',
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing preserved DOM id="${id}"`);
  }

  // Wake-word absolute URL resolution, silence priming & start/stop race serialization
  assert.match(wake, /new URL\('\.\.\/\.\.\/node_modules\/onnxruntime-web\/dist\/'/);
  assert.match(wake, /_silentMelFrame/);
  assert.match(wake, /_startGen/);

  // 3D Neural Core must be 100% CSS-token driven (zero hardcoded THEME_PALETTES)
  assert.doesNotMatch(reactor, /THEME_PALETTES/);
  assert.match(reactor, /getComputedStyle\(document\.documentElement\)/);

  // Zero hardcoded colors outside :root token definitions in hud.css
  const cssAfterRoot = css.slice(css.indexOf('/* === BASE RESET === */'));
  assert.doesNotMatch(cssAfterRoot, /#[0-9a-fA-F]{3,8}\b/, 'hud.css must not hardcode hex colors outside :root');
  assert.doesNotMatch(cssAfterRoot, /rgba?\(\s*\d+/i, 'hud.css must not hardcode rgb/rgba colors outside :root');

  // Main process autoplay policy, backgroundThrottling=false, and full camera permission lock
  assert.match(mainJs, /autoplay-policy/);
  assert.match(mainJs, /backgroundThrottling:\s*false/);
  assert.match(mainJs, /setPermissionCheckHandler/);
  assert.match(mainJs, /cameraCaptureAuthorized/);
});
