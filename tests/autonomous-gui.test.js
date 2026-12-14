const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ConfigStore } = require('../src/main/config-store');
const { MemoryStore } = require('../src/main/memory-store');
const { ToolExecutor } = require('../src/main/tools/tool-executor');
const { GuiController, normToAbs, absToNorm, resolveKeyCodes } = require('../src/main/tools/gui-controller');
const { AutonomousScreenAgent } = require('../src/main/ai/autonomous-agent');

test('normToAbs and absToNorm clamp coordinates and map 0..1000 cleanly', () => {
  assert.equal(normToAbs(0), 0);
  assert.equal(normToAbs(1000), 65535);
  assert.equal(normToAbs(-50), 0);
  assert.equal(normToAbs(1500), 65535);
  assert.equal(absToNorm(960, 1920), 500);
  assert.deepEqual(resolveKeyCodes(['ctrl', 'c']), [0x11, 0x43]);
  assert.deepEqual(resolveKeyCodes('alt+tab'), [0x12, 0x09]);
});

test('GuiController reads live Windows cursor position via persistent Win32 worker and disposes cleanly', async () => {
  const gui = new GuiController();
  try {
    const pos = await gui.getCursorPosition();
    assert.ok(pos.screenWidth >= 640);
    assert.ok(pos.screenHeight >= 480);
    assert.ok(pos.x >= 0 && pos.x <= 1000);
    assert.ok(pos.y >= 0 && pos.y <= 1000);
  } finally {
    gui.dispose();
  }
});

test('ToolExecutor runs Tier-2 and GUI tools directly in full_autonomous mode', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-auto-'));
  const configStore = new ConfigStore(dir);
  const memoryStore = new MemoryStore(configStore.dataDir);
  assert.equal(configStore.getConfig().controlMode, 'full_autonomous');

  const fakeGui = {
    mouseClick: async (x, y) => ({ clicked: true, x, y }),
    keyboardType: async (text) => ({ typed: true, text }),
    releaseAllModifiers: async () => ({ released: true }),
    dispose: () => {},
  };

  let powerCalls = 0;
  const executor = new ToolExecutor({
    configStore,
    memoryStore,
    guiController: fakeGui,
    adapters: {
      systemPower: async (action) => {
        powerCalls += 1;
        return { executed: true, action };
      },
    },
  });

  try {
    const clickRes = await executor.execute('gui_mouse_action', { action: 'click', x: 500, y: 300 });
    assert.equal(clickRes.clicked, true);

    const typeRes = await executor.execute('gui_keyboard_action', { action: 'type', text: 'Merhaba Şükrü' });
    assert.equal(typeRes.typed, true);

    // With protectPowerInAutonomous = true, system_power still asks confirmation
    configStore.updateConfig({ protectPowerInAutonomous: true });
    executor.once('confirm-request', (req) => {
      executor.resolveConfirmation(req.requestId, false);
    });
    const blockedPower = await executor.execute('system_power', { action: 'shutdown' });
    assert.equal(blockedPower.cancelled, true);
    assert.equal(powerCalls, 0);

    // Voice mode switch to smart_confirm
    const switched = await executor.execute('switch_control_mode', { mode: 'smart_confirm' });
    assert.equal(switched.controlMode, 'smart_confirm');
    assert.equal(configStore.getConfig().confirmTier2, true);
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AutonomousScreenAgent executes Observe->Think->Act->Verify loop, supports abort(), and enforces corner fail-safe', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-agent-'));
  const configStore = new ConfigStore(dir);

  const actionsDone = [];
  let cursorPos = { x: 500, y: 500 };
  const fakeGui = {
    getCursorPosition: async () => cursorPos,
    mouseClick: async (x, y) => {
      actionsDone.push(`click:${x},${y}`);
      return { clicked: true };
    },
    keyboardType: async (text) => {
      actionsDone.push(`type:${text}`);
      return { typed: true };
    },
    releaseAllModifiers: async () => ({ released: true }),
  };

  let stepCounter = 0;
  const agent = new AutonomousScreenAgent({
    configStore,
    guiController: fakeGui,
    captureScreen: async () => ({ base64: 'ZmFrZQ==', mimeType: 'image/jpeg', width: 1280, height: 720 }),
    manageWindow: async () => ({ windows: [] }),
    openApplication: async () => ({ opened: true }),
    generateDecision: async ({ step }) => {
      stepCounter = step;
      if (step === 1) return { thought: 'Arama kutusuna tikla', action: 'click', x: 320, y: 120 };
      if (step === 2) return { thought: 'Metin yaz', action: 'type', text: 'Daft Punk', press_enter: true };
      return { thought: 'Tamamlandi', action: 'done', summary: 'Arama yapildi' };
    },
  });

  try {
    // 1. Complete multi-step goal
    const okRes = await agent.runTask({ goal: 'Muzik ara', maxSteps: 5 });
    assert.equal(okRes.completed, true);
    assert.equal(stepCounter, 3);
    assert.deepEqual(actionsDone, ['click:320,120', 'type:Daft Punk']);

    // 2. Abort mid-task
    const abortAgent = new AutonomousScreenAgent({
      configStore,
      guiController: fakeGui,
      captureScreen: async () => ({ base64: 'ZmFrZQ==', mimeType: 'image/jpeg' }),
      manageWindow: async () => ({ windows: [] }),
      openApplication: async () => ({ opened: true }),
      generateDecision: async () => {
        abortAgent.abort('Test acil durdurma');
        return { thought: 'Bekle', action: 'click', x: 100, y: 100 };
      },
    });
    const abortedRes = await abortAgent.runTask({ goal: 'Durdurulacak gorev', maxSteps: 5 });
    assert.equal(abortedRes.completed, false);
    assert.equal(abortedRes.aborted, true);

    // 3. Top-left corner fail-safe on step 2
    cursorPos = { x: 500, y: 500 };
    const cornerAgent = new AutonomousScreenAgent({
      configStore,
      guiController: fakeGui,
      captureScreen: async () => ({ base64: 'ZmFrZQ==', mimeType: 'image/jpeg' }),
      manageWindow: async () => ({ windows: [] }),
      openApplication: async () => ({ opened: true }),
      generateDecision: async () => {
        cursorPos = { x: 2, y: 3 }; // User moves mouse to top-left corner
        return { thought: 'Devam', action: 'wait', ms: 50 };
      },
    });
    const failSafeRes = await cornerAgent.runTask({ goal: 'Kose korumasi testi', maxSteps: 5 });
    assert.equal(failSafeRes.completed, false);
    assert.equal(failSafeRes.aborted, true);
    assert.match(failSafeRes.reason, /fail-safe/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
