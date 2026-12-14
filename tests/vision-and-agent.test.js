const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  annotateBitmapBgra,
  cropBitmapRegionBgra,
  createDiffFingerprint,
  computeFingerprintDiffPercent,
} = require('../src/main/tools/screen-annotator');
const {
  AutonomousScreenAgent,
  parseAgentJson,
  hasIncompleteSubgoals,
} = require('../src/main/ai/autonomous-agent');
const { GuiController } = require('../src/main/tools/gui-controller');
const { ConfigStore } = require('../src/main/config-store');
const { MemoryStore } = require('../src/main/memory-store');
const { ToolExecutor } = require('../src/main/tools/tool-executor');
const { LiveSessionManager } = require('../src/main/ai/live-session');
const { buildSystemInstruction } = require('../src/main/personas');

function makeSolidBgra(width, height, r, g, b) {
  const buf = Buffer.alloc(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = b;
    buf[i + 1] = g;
    buf[i + 2] = r;
    buf[i + 3] = 255;
  }
  return buf;
}

test('screen-annotator draws grid/markers without mutating input, crops accurately, and computes visual diff', () => {
  const w = 400;
  const h = 200;
  const base = makeSolidBgra(w, h, 20, 30, 40);
  const copyBefore = Buffer.from(base);

  const annotated = annotateBitmapBgra(base, w, h, {
    grid: true,
    cursor: { x: 500, y: 500 },
    lastClick: { x: 250, y: 750 },
  });

  // Original buffer must remain untouched
  assert.deepEqual(base, copyBefore);
  // Annotated buffer must differ from plain background
  assert.notDeepEqual(annotated, base);

  // Visual diff fingerprint: identical frames = 0%, bright frame = 100%
  const fpA = createDiffFingerprint(base, w, h);
  const fpA2 = createDiffFingerprint(copyBefore, w, h);
  const bright = makeSolidBgra(w, h, 220, 230, 240);
  const fpB = createDiffFingerprint(bright, w, h);

  assert.equal(computeFingerprintDiffPercent(fpA, fpA2), 0);
  assert.equal(computeFingerprintDiffPercent(fpA, fpB), 100);
  assert.equal(computeFingerprintDiffPercent(null, fpB), null);

  // Crop at corner clamps cleanly inside 0..1000
  const cornerCrop = cropBitmapRegionBgra(base, w, h, { x: 20, y: 15, boxWidth: 300, boxHeight: 300 });
  assert.ok(cornerCrop.width > 0 && cornerCrop.height > 0);
  assert.equal(cornerCrop.regionBounds.left, 0);
  assert.equal(cornerCrop.regionBounds.top, 0);
  assert.ok(cornerCrop.regionBounds.right <= 1000);
  assert.ok(cornerCrop.regionBounds.bottom <= 1000);

  // Annotating cropped bitmap with global regionBounds succeeds
  const cropAnnotated = annotateBitmapBgra(cornerCrop.bitmap, cornerCrop.width, cornerCrop.height, {
    grid: true,
    regionBounds: cornerCrop.regionBounds,
  });
  assert.equal(cropAnnotated.length, cornerCrop.bitmap.length);
});

test('parseAgentJson handles fenced/prose JSON and hasIncompleteSubgoals flags unfinished steps', () => {
  assert.deepEqual(parseAgentJson('{"action":"click","x":100,"y":200}'), {
    action: 'click',
    x: 100,
    y: 200,
  });

  assert.deepEqual(
    parseAgentJson('```json\n{"action":"type","text":"Merhaba {dunya}"}\n```'),
    { action: 'type', text: 'Merhaba {dunya}' }
  );

  assert.deepEqual(
    parseAgentJson('Analiz tamam:\n{"action":"done","summary":"Bitti"}\nTesekkurler.'),
    { action: 'done', summary: 'Bitti' }
  );

  assert.throws(() => parseAgentJson(''), /Bos ajan yaniti/);
  assert.throws(() => parseAgentJson('Sadece duz metin'), /JSON nesnesi bulunamadi/);

  const missing = hasIncompleteSubgoals([
    { step: 'TikTok acildi', done: true },
    { step: 'DM kutusu acildi', done: true },
    { step: 'Ahmet sohbeti acilip mesaj gonderildi', done: false },
  ]);
  assert.deepEqual(missing, ['Ahmet sohbeti acilip mesaj gonderildi']);

  assert.deepEqual(
    hasIncompleteSubgoals([
      { step: 'A', done: true },
      { step: 'B', done: true },
    ]),
    []
  );
});

test('AutonomousScreenAgent blocks premature TikTok DM done via Layer 1 & Layer 2 verification until message is actually sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-tiktok-'));
  const configStore = new ConfigStore(dir);

  const actions = [];
  const rejectedEvents = [];
  let verifyCalls = 0;

  const fakeGui = {
    getCursorPosition: async () => ({ x: 500, y: 500 }),
    getForegroundWindow: async () => ({ title: 'TikTok - Chrome', processName: 'chrome' }),
    mouseClick: async (x, y) => {
      actions.push(`click:${x},${y}`);
      return { clicked: true };
    },
    clickAndType: async (x, y, text, opts) => {
      actions.push(`click_and_type:${x},${y}:${text}:enter=${Boolean(opts.pressEnter)}`);
      return { clickedAndTyped: true };
    },
    releaseAllModifiers: async () => ({ released: true }),
  };

  let frameSeq = 0;
  const agent = new AutonomousScreenAgent({
    configStore,
    guiController: fakeGui,
    captureScreen: async () => {
      frameSeq += 1;
      const fp = new Uint8Array(48 * 48 * 3).fill((frameSeq * 45) % 255);
      return { base64: 'ZmFrZQ==', mimeType: 'image/jpeg', width: 1600, height: 900, diffFingerprint: fp };
    },
    manageWindow: async () => ({ windows: [{ ProcessName: 'chrome', MainWindowTitle: 'TikTok' }] }),
    openApplication: async () => ({ opened: true }),
    openUrl: async (url) => {
      actions.push(`open_url:${url}`);
      return { opened: true, url };
    },
    generateDecision: async ({ step, verificationFeedback }) => {
      if (step === 1) {
        return {
          thought: 'TikTok ac',
          action: 'open_url',
          url: 'https://www.tiktok.com',
        };
      }
      if (step === 2) {
        return {
          thought: 'DM kutusuna tikla',
          action: 'click',
          x: 820,
          y: 95,
        };
      }
      if (step === 3) {
        // Premature done with incomplete subgoal -> Layer 1 must reject!
        return {
          thought: 'DM kutusu acildi',
          action: 'done',
          subgoals: [
            { step: 'TikTok acildi', done: true },
            { step: 'DM kutusu acildi', done: true },
            { step: 'Ahmet secilip mesaj gonderildi', done: false },
          ],
          summary: 'DM kutusunu actim',
        };
      }
      if (step === 4) {
        assert.ok(verificationFeedback && /Ahmet secilip mesaj gonderildi/.test(verificationFeedback.missing));
        // Agent still falsely claims done -> Layer 2 visual verifier must reject!
        return {
          thought: 'Sanirim bitti',
          action: 'done',
          subgoals: [
            { step: 'TikTok acildi', done: true },
            { step: 'DM kutusu acildi', done: true },
            { step: 'Ahmet secilip mesaj gonderildi', done: true },
          ],
          summary: 'Gorevi yaptim',
        };
      }
      if (step === 5) {
        assert.ok(verificationFeedback && /mesaj gonderilmedi/i.test(verificationFeedback.missing));
        return {
          thought: 'Ahmet sohbetini fare ile ac',
          action: 'click',
          x: 185,
          y: 315,
        };
      }
      if (step === 6) {
        return {
          thought: 'Mesaj kutusuna tikla, yaz ve gonder',
          action: 'click_and_type',
          x: 560,
          y: 910,
          text: 'Selam nasilsin',
          press_enter: true,
        };
      }
      return {
        thought: 'Mesaj balonu ekranda gorundu',
        action: 'done',
        subgoals: [
          { step: 'TikTok acildi', done: true },
          { step: 'DM kutusu acildi', done: true },
          { step: 'Ahmet secilip mesaj gonderildi', done: true },
        ],
        verified_evidence: 'Ahmet sohbetinde "Selam nasilsin" mesaj balonu gorunuyor.',
        summary: 'TikTok DM uzerinden Ahmet kisisine "Selam nasilsin" mesaji gonderildi.',
      };
    },
    verifyCompletion: async () => {
      verifyCalls += 1;
      if (verifyCalls === 1) {
        return {
          verified: false,
          missing: 'Sadece DM kutusu acik, Ahmet sohbetine girilip mesaj gonderilmedi!',
          nextHint: 'Sol listeden Ahmet satirina fare ile tikla, sonra mesaji yazip gonder.',
        };
      }
      return { verified: true, missing: '', nextHint: '' };
    },
  });

  agent.on('verification-rejected', (ev) => rejectedEvents.push(ev));

  try {
    const res = await agent.runTask({
      goal: 'TikTok ac, DM kutusundan Ahmet kisisine "Selam nasilsin" mesaji gonder',
      maxSteps: 10,
    });

    assert.equal(res.completed, true);
    assert.equal(res.verified, true);
    assert.equal(verifyCalls, 2);
    assert.equal(rejectedEvents.length, 2);
    assert.deepEqual(actions, [
      'open_url:https://www.tiktok.com',
      'click:820,95',
      'click:185,315',
      'click_and_type:560,910:Selam nasilsin:enter=true',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AutonomousScreenAgent detects stuck unchanged screens, supports inspect_region zoom, recovers from open_app error, and refuses incomplete done on final step', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-stuck-'));
  const configStore = new ConfigStore(dir);

  const staticFp = new Uint8Array(48 * 48 * 3).fill(99);
  const observedStuckWarnings = [];
  const captureOptsSeen = [];
  const urlsOpened = [];

  const fakeGui = {
    getCursorPosition: async () => ({ x: 400, y: 400 }),
    getForegroundWindow: async () => ({ title: 'Browser', processName: 'chrome' }),
    mouseClick: async () => ({ clicked: true }),
    releaseAllModifiers: async () => ({ released: true }),
  };

  const agent = new AutonomousScreenAgent({
    configStore,
    guiController: fakeGui,
    captureScreen: async (opts) => {
      captureOptsSeen.push(opts);
      return {
        base64: 'ZmFrZQ==',
        mimeType: 'image/jpeg',
        width: 1600,
        height: 900,
        diffFingerprint: staticFp,
        regionBounds: opts.cropRegion ? { left: 100, top: 100, right: 460, bottom: 460 } : { left: 0, top: 0, right: 1000, bottom: 1000 },
      };
    },
    manageWindow: async () => ({ windows: [] }),
    openApplication: async () => {
      throw new Error('TikTok masaustu uygulamasi bulunamadi');
    },
    openUrl: async (url) => {
      urlsOpened.push(url);
      return { opened: true };
    },
    generateDecision: async ({ step, stuckWarning, isZoomedCrop, history }) => {
      if (stuckWarning) observedStuckWarnings.push({ step, stuckWarning });
      if (step === 1) {
        return { thought: 'Uygulamayi acmayi dene', action: 'open_app', app_name: 'TikTok' };
      }
      if (step === 2) {
        // Error from open_app must be recorded in history without aborting task
        assert.match(history[0].status, /error:/);
        return { thought: 'Tarayicidan ac', action: 'open_url', url: 'https://www.tiktok.com/messages' };
      }
      if (step === 3) {
        return { thought: 'Butona tikla', action: 'click', x: 300, y: 300 };
      }
      if (step === 4) {
        // Screen did not change -> stuckWarning must be injected!
        return { thought: 'Tekrar ayni yere tikla', action: 'click', x: 305, y: 302 };
      }
      if (step === 5) {
        // Zoom into region to inspect small text
        return { thought: 'Bolgeyi yakinlastir', action: 'inspect_region', x: 280, y: 280, box_width: 360, box_height: 360 };
      }
      if (step === 6) {
        assert.equal(isZoomedCrop, true);
        // Final step emits done with unfinished subgoal -> must NOT report completed: true!
        return {
          thought: 'Bitti sanirim',
          action: 'done',
          subgoals: [{ step: 'Mesaj gonderildi', done: false }],
        };
      }
      return { action: 'failed', summary: 'Tamamlanamadi' };
    },
  });

  try {
    const res = await agent.runTask({ goal: 'Test takilma ve yakinlastirma', maxSteps: 6 });
    assert.equal(res.completed, false);
    assert.equal(res.verified, false);
    assert.ok(res.incompleteWarning);
    assert.deepEqual(urlsOpened, ['https://www.tiktok.com/messages']);
    // Step 4 gets unchanged warning, Step 5 gets critical repeated-click warning
    assert.ok(observedStuckWarnings.some((w) => w.step === 4 && /degismedi/i.test(w.stuckWarning)));
    assert.ok(observedStuckWarnings.some((w) => w.step === 5 && /KRITIK TAKILMA/i.test(w.stuckWarning)));
    // Step 6 capture received cropRegion from step 5 inspect_region
    assert.ok(captureOptsSeen[5] && captureOptsSeen[5].cropRegion);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GuiController persistent Win32 driver returns live foreground window info alongside cursor position', async () => {
  const gui = new GuiController();
  try {
    const [pos, fg] = await Promise.all([gui.getCursorPosition(), gui.getForegroundWindow()]);
    assert.ok(pos.screenWidth >= 640);
    assert.equal(typeof fg.title, 'string');
    assert.equal(typeof fg.processName, 'string');
    assert.ok(fg.rectNorm && typeof fg.rectNorm.left === 'number');
  } finally {
    gui.dispose();
  }
});

test('ToolExecutor supports gui_mouse_action click_and_type and passes capture hooks to screen vision', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-exec-v2-'));
  const configStore = new ConfigStore(dir);
  const memoryStore = new MemoryStore(configStore.dataDir);
  assert.equal(configStore.getConfig().autonomousMaxSteps, 20);

  let clickAndTypeArgs = null;
  let visionArgsReceived = null;
  const fakeGui = {
    clickAndType: async (x, y, text, opts) => {
      clickAndTypeArgs = { x, y, text, opts };
      return { clickedAndTyped: true, x, y };
    },
    releaseAllModifiers: async () => ({ released: true }),
    dispose: () => {},
  };

  const beforeHook = async () => {};
  const afterHook = async () => {};
  const executor = new ToolExecutor({
    configStore,
    memoryStore,
    guiController: fakeGui,
    beforeScreenCapture: beforeHook,
    afterScreenCapture: afterHook,
    adapters: {
      captureAndAnalyzeScreen: async (opts) => {
        visionArgsReceived = opts;
        return { analysis: 'TikTok acik' };
      },
    },
  });

  try {
    const res = await executor.execute('gui_mouse_action', {
      action: 'click_and_type',
      x: 520,
      y: 880,
      text: 'Merhaba!',
      clear_first: true,
      press_enter: true,
    });
    assert.equal(res.clickedAndTyped, true);
    assert.deepEqual(clickAndTypeArgs, {
      x: 520,
      y: 880,
      text: 'Merhaba!',
      opts: { pressEnter: true, clearFirst: true, useClipboard: false, clicks: 1 },
    });

    const visRes = await executor.execute('capture_and_analyze_screen', {
      question: 'Ekranda kim var?',
      region_x: 200,
      region_y: 350,
      region_size: 320,
    });
    assert.equal(visRes.analysis, 'TikTok acik');
    assert.equal(visionArgsReceived.beforeCapture, beforeHook);
    assert.equal(visionArgsReceived.afterCapture, afterHook);
    assert.equal(visionArgsReceived.guiController, fakeGui);
    assert.deepEqual(visionArgsReceived.region, { x: 200, y: 350, boxWidth: 320, boxHeight: 320 });

    // Check persona instructions reinforce honesty and full end-to-end autonomous task usage
    const sysPrompt = buildSystemInstruction('classic_jarvis', { controlMode: 'full_autonomous' });
    assert.match(sysPrompt, /completed: false/);
    assert.match(sysPrompt, /autonomous_screen_task/);
    assert.match(sysPrompt, /TikTok/);
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('screen-annotator handles zero-origin crop and draws visible dual-tone grid on pure white', () => {
  const w = 400;
  const h = 200;
  const white = makeSolidBgra(w, h, 255, 255, 255);
  const annotated = annotateBitmapBgra(white, w, h, { grid: true });
  assert.notDeepEqual(annotated, white);

  // Verify dark tone pixels exist along grid line x=200 (nx=500) on white background
  let hasDarkPixelOnGrid = false;
  const gx = Math.round(0.5 * (w - 1));
  for (let py = 30; py < h - 30; py++) {
    const idx = (py * w + gx) * 4;
    if (annotated[idx + 2] < 180 && annotated[idx + 1] < 180) {
      hasDarkPixelOnGrid = true;
      break;
    }
  }
  assert.equal(hasDarkPixelOnGrid, true);

  // x=0, y=0 must NOT silently default to 500, 500
  const zeroCrop = cropBitmapRegionBgra(white, w, h, { x: 0, y: 0, boxWidth: 200, boxHeight: 200 });
  assert.equal(zeroCrop.regionBounds.left, 0);
  assert.equal(zeroCrop.regionBounds.top, 0);
  assert.ok(zeroCrop.regionBounds.right <= 210);
  assert.ok(zeroCrop.regionBounds.bottom <= 210);
});

test('GuiController validates finite coordinates instead of silently clicking (0, 0)', async () => {
  const gui = new GuiController();
  try {
    await assert.rejects(() => gui.mouseMove(undefined, 100), /koordinati/i);
    await assert.rejects(() => gui.clickAndType(NaN, 500, 'test'), /koordinati/i);
    await assert.rejects(() => gui.mouseDrag(100, 100, null, 200), /koordinati/i);
  } finally {
    gui.dispose();
  }
});

test('AutonomousScreenAgent hides HUD/dodges pointer, guards missing coords, fails closed on verifier errors, and supports clipboard paste', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-hardened-'));
  const configStore = new ConfigStore(dir);

  const staticFp = new Uint8Array(48 * 48 * 3).fill(77);
  const events = [];
  const dodgedCoords = [];
  let captureBeforeCount = 0;
  let captureAfterCount = 0;
  let clipboardCalls = [];
  let verifyAttempts = 0;
  let decisionAttemptsStep2 = 0;
  let stuckPromptSeen = '';

  const fakeGui = {
    getCursorPosition: async () => ({ x: 500, y: 500 }),
    getForegroundWindow: async () => ({ title: 'TikTok Messages', processName: 'chrome' }),
    mouseClick: async (x, y) => {
      events.push(`click:${x},${y}`);
      return { clicked: true };
    },
    clickAndType: async (x, y, text, opts) => {
      clipboardCalls.push({ x, y, text, useClipboard: opts.useClipboard, pressEnter: opts.pressEnter });
      return { clickedAndTyped: true };
    },
    releaseAllModifiers: async () => ({ released: true }),
  };

  const agent = new AutonomousScreenAgent({
    configStore,
    guiController: fakeGui,
    beforeScreenCapture: async (opts) => {
      captureBeforeCount += 1;
      assert.equal(opts.allowHideMini, true);
    },
    afterScreenCapture: async () => {
      captureAfterCount += 1;
    },
    beforePointerAction: async ({ x, y, action }) => {
      dodgedCoords.push({ x, y, action });
    },
    captureScreen: async () => ({
      base64: 'ZmFrZQ==',
      mimeType: 'image/jpeg',
      width: 1600,
      height: 900,
      diffFingerprint: staticFp,
    }),
    manageWindow: async () => ({ windows: [] }),
    openApplication: async () => ({ opened: true }),
    generateDecision: async ({ step, history, stuckWarning, verificationFeedback }) => {
      if (step === 1) {
        // Missing x/y on click -> must record error without calling mouseClick(0, 0)
        return { thought: 'Koordinatsiz tikla', action: 'click' };
      }
      if (step === 2) {
        assert.match(history[0].status, /error:/);
        assert.equal(events.length, 0);
        // Simulate transient API failure on first attempt -> must retry cleanly!
        decisionAttemptsStep2 += 1;
        if (decisionAttemptsStep2 === 1) {
          throw new Error('503 Transient Gemini Error');
        }
        return {
          thought: 'Mesaj kutusuna pano ile yaz ve gonder',
          action: 'click_and_type',
          x: 910,
          y: 890,
          text: 'Selam nasilsin 😊',
          use_clipboard: true,
          press_enter: true,
        };
      }
      if (step === 3) {
        stuckPromptSeen = stuckWarning;
        // Attempt done while verifier throws -> must fail closed and NOT crash!
        return {
          thought: 'Bitti',
          action: 'done',
          subgoals: [{ step: 'Mesaj gonderildi', done: true }],
          summary: 'Gonderdim',
        };
      }
      if (step === 4) {
        assert.ok(verificationFeedback && /hata olustu/i.test(verificationFeedback.missing));
        return {
          thought: 'Tekrar dogrula',
          action: 'done',
          subgoals: [{ step: 'Mesaj gonderildi', done: true }],
          verified_evidence: 'Balon gorundu',
          summary: 'Mesaj gonderildi ve dogrulandi.',
        };
      }
      return { action: 'failed', summary: 'Unexpected' };
    },
    verifyCompletion: async () => {
      verifyAttempts += 1;
      if (verifyAttempts === 1) {
        throw new Error('Verifier network timeout');
      }
      return { verified: true, missing: '', nextHint: '' };
    },
  });

  try {
    const res = await agent.runTask({ goal: 'TikTok DM gonder', maxSteps: 6 });
    assert.equal(res.completed, true);
    assert.equal(res.verified, true);
    assert.equal(res.status, 'COMPLETED_AND_VERIFIED');
    assert.equal(captureBeforeCount, 4);
    assert.equal(captureAfterCount, 4);
    assert.equal(decisionAttemptsStep2, 2);
    assert.equal(verifyAttempts, 2);
    assert.deepEqual(dodgedCoords, [{ x: 910, y: 890, action: 'click_and_type' }]);
    assert.deepEqual(clipboardCalls, [
      { x: 910, y: 890, text: 'Selam nasilsin 😊', useClipboard: true, pressEnter: true },
    ]);
    assert.match(stuckPromptSeen, /use_clipboard/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ToolExecutor marks incomplete autonomous task status as incomplete and LiveSession handles cancellation & offline fallback', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-live-resilience-'));
  const configStore = new ConfigStore(dir);
  const memoryStore = new MemoryStore(configStore.dataDir);

  let abortedReason = '';
  const fakeAgent = {
    isRunning: false,
    runTask: async () => ({
      status: 'INCOMPLETE_OR_FAILED',
      completed: false,
      verified: false,
      summary: 'DM kutusu acildi ama kisi bulunamadi.',
      missing: 'Hedef kisiye mesaj gonderilmedi.',
      incompleteWarning: 'TAMAMLANMADI',
      stepsTaken: 4,
      history: [{ step: 1, action: 'open_url', params: 'url="https://tiktok.com"', status: 'ok' }],
    }),
    abort: (reason) => {
      abortedReason = reason;
      return true;
    },
  };

  const executor = new ToolExecutor({
    configStore,
    memoryStore,
    autonomousAgent: fakeAgent,
  });

  const toolStatuses = [];
  executor.on('tool-event', (ev) => toolStatuses.push(ev.status));

  const live = new LiveSessionManager({ configStore, memoryStore, toolExecutor: executor });
  const offlineEvents = [];
  live.on('tool-result-offline', (ev) => offlineEvents.push(ev));

  try {
    // 1. LiveSession disconnects before tool returns -> emits tool-result-offline cleanly
    live.isConnected = false;
    live.session = null;
    await live._handleServerMessage({
      toolCall: {
        functionCalls: [{ id: 'call_1', name: 'autonomous_screen_task', args: { goal: 'TikTok DM' } }],
      },
    });
    assert.deepEqual(toolStatuses, ['running', 'incomplete']);
    assert.equal(offlineEvents.length, 1);
    assert.equal(offlineEvents[0].result.status, 'INCOMPLETE_OR_FAILED');
    assert.equal(offlineEvents[0].result.completed, false);
    assert.equal(offlineEvents[0].result.recentSteps.length, 1);

    // 2. LiveSession toolCallCancellation aborts active autonomous task
    live._activeToolCalls.set('call_2', 'autonomous_screen_task');
    await live._handleServerMessage({
      toolCallCancellation: { ids: ['call_2'] },
    });
    assert.match(abortedReason, /iptal/i);
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
