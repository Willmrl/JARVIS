const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ConfigStore } = require('../src/main/config-store');
const { MemoryStore } = require('../src/main/memory-store');
const { RoutineScheduler } = require('../src/main/tools/routine-scheduler');
const { ToolExecutor } = require('../src/main/tools/tool-executor');
const { GuiController } = require('../src/main/tools/gui-controller');
const { AutonomousScreenAgent } = require('../src/main/ai/autonomous-agent');
const { buildSystemInstruction } = require('../src/main/personas');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mk8-'));
}

test('RoutineScheduler fires on_startup_daily once per day, on_every_startup always, and daily_time at exact HH:MM', () => {
  const dir = makeTempDir();
  try {
    const mem = new MemoryStore(dir);
    mem.addRoutine({
      title: 'TikTok Serisi',
      message: 'TikTok serinizi unutmayin Efendim',
      triggerType: 'on_startup_daily',
    });
    mem.addRoutine({
      title: 'Karsilama',
      message: 'Sistemler hazir',
      triggerType: 'on_every_startup',
    });
    mem.addRoutine({
      title: 'Sabah Raporu',
      message: 'Saat 09:00 oldu',
      triggerType: 'daily_time',
      time: '09:00',
    });

    let fakeNow = new Date(2026, 11, 14, 8, 59, 0);
    const scheduler = new RoutineScheduler({ memoryStore: mem, nowFn: () => fakeNow });

    // First startup of the day: both startup routines fire
    const first = scheduler.checkStartupRoutines();
    assert.equal(first.length, 2);

    // Second startup same day: only on_every_startup fires
    const second = scheduler.checkStartupRoutines();
    assert.equal(second.length, 1);
    assert.equal(second[0].title, 'Karsilama');

    // Clock at 08:59 -> daily_time does NOT fire
    assert.equal(scheduler.checkClockRoutines().length, 0);

    // Clock at 09:00 -> daily_time fires once
    fakeNow = new Date(2026, 11, 14, 9, 0, 0);
    const timed = scheduler.checkClockRoutines();
    assert.equal(timed.length, 1);
    assert.equal(timed[0].title, 'Sabah Raporu');
    assert.equal(scheduler.checkClockRoutines().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Explicit-only MemoryStore has no auto-chat log and ToolExecutor routine_action manages routines + emits memory-updated', async () => {
  const dir = makeTempDir();
  const configStore = new ConfigStore(dir);
  const memoryStore = new MemoryStore(configStore.dataDir);
  const executor = new ToolExecutor({ configStore, memoryStore });

  try {
    const snap = memoryStore.getSnapshot();
    assert.equal(snap.recentLogs, undefined);

    let updatedEvents = 0;
    executor.on('memory-updated', () => {
      updatedEvents += 1;
    });

    const addRes = await executor.execute('routine_action', {
      action: 'add',
      title: 'TikTok Hatirlatici',
      message: 'TikTok serinizi unutmayin Efendim',
      trigger_type: 'on_startup_daily',
    });
    assert.equal(addRes.added, true);
    assert.equal(addRes.routine.triggerType, 'on_startup_daily');

    const promptText = buildSystemInstruction('classic_jarvis', {
      memories: memoryStore.listFacts(),
      routines: memoryStore.listRoutines(),
    });
    assert.match(promptText, /ACIK IZINLI HAFIZA/);
    assert.match(promptText, /TikTok serinizi unutmayin Efendim/);

    await executor.execute('routine_action', {
      action: 'toggle',
      id: addRes.routine.id,
      enabled: false,
    });
    assert.equal(memoryStore.listRoutines()[0].enabled, false);

    await executor.execute('routine_action', {
      action: 'delete',
      id: addRes.routine.id,
    });
    assert.equal(memoryStore.listRoutines().length, 0);
    assert.ok(updatedEvents >= 3);
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GuiController.listWindows() enumerates live Windows via persistent Win32 driver quickly', async () => {
  const gui = new GuiController();
  try {
    // Warm up worker first
    await gui.getCursorPosition();
    const start = Date.now();
    const res = await gui.listWindows();
    const elapsed = Date.now() - start;
    assert.ok(Array.isArray(res.windows));
    assert.ok(elapsed < 400, `Expected <400ms via persistent worker, got ${elapsed}ms`);
  } finally {
    gui.dispose();
  }
});

test('AutonomousScreenAgent executes macro actions batching in 1 LLM turn and verifies done', async () => {
  const dir = makeTempDir();
  const configStore = new ConfigStore(dir);
  const ops = [];

  const fakeGui = {
    getCursorPosition: async () => ({ x: 500, y: 500 }),
    getForegroundWindow: async () => ({ title: 'TikTok', processName: 'chrome' }),
    listWindows: async () => ({ windows: [{ ProcessName: 'chrome', MainWindowTitle: 'TikTok' }] }),
    clickAndType: async (x, y, text) => {
      ops.push(`click_and_type:${x},${y}:${text}`);
      return { clickedAndTyped: true };
    },
    mouseClick: async (x, y) => {
      ops.push(`click:${x},${y}`);
      return { clicked: true };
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
      width: 1280,
      height: 720,
      diffFingerprint: Buffer.from([turn * 25, 10, 20, 30]),
    }),
    openApplication: async () => ({ opened: true }),
    generateDecision: async () => {
      turn += 1;
      if (turn === 1) {
        return {
          observation: 'DM sohbeti acik.',
          subgoals: [
            { step: 'Mesaji yaz', done: false },
            { step: 'Gonder dugmesine tikla', done: false },
          ],
          thought: 'Tek turda mesaji yazip gonder dugmesine tikliyorum',
          action: 'click_and_type',
          actions: [
            { action: 'click_and_type', x: 640, y: 920, text: 'Selam', use_clipboard: true },
            { action: 'click', x: 930, y: 920 },
          ],
        };
      }
      return {
        observation: 'Selam giden balon olarak gorunuyor.',
        subgoals: [
          { step: 'Mesaji yaz', done: true },
          { step: 'Gonder dugmesine tikla', done: true },
        ],
        thought: 'Mesaj gonderildi.',
        action: 'done',
        verified_evidence: 'Selam mesaji giden balon olarak gorunuyor.',
        summary: 'Mesaj gonderildi.',
      };
    },
    verifyCompletion: async () => ({ verified: true, missing: '' }),
  });

  try {
    const res = await agent.runTask({ goal: 'Mesaj gonder', maxSteps: 5 });
    assert.equal(res.completed, true);
    assert.equal(turn, 2);
    assert.deepEqual(ops, ['click_and_type:640,920:Selam', 'click:930,920']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Offline openWakeWord ONNX models load in onnxruntime-web and run valid inference', async () => {
  const ort = require('onnxruntime-web');
  const wakeDir = path.resolve(__dirname, '../assets/wakeword');
  const mel = await ort.InferenceSession.create(fs.readFileSync(path.join(wakeDir, 'melspectrogram.onnx')));
  const emb = await ort.InferenceSession.create(fs.readFileSync(path.join(wakeDir, 'embedding_model.onnx')));
  const jrv = await ort.InferenceSession.create(fs.readFileSync(path.join(wakeDir, 'hey_jarvis_v0.1.onnx')));

  const melOut = await mel.run({ [mel.inputNames[0]]: new ort.Tensor('float32', new Float32Array(1760), [1, 1760]) });
  assert.deepEqual(melOut[mel.outputNames[0]].dims, [1, 1, 8, 32]);

  const embOut = await emb.run({ [emb.inputNames[0]]: new ort.Tensor('float32', new Float32Array(76 * 32), [1, 76, 32, 1]) });
  assert.deepEqual(embOut[emb.outputNames[0]].dims, [1, 1, 1, 96]);

  const jrvOut = await jrv.run({ [jrv.inputNames[0]]: new ort.Tensor('float32', new Float32Array(16 * 96), [1, 16, 96]) });
  const score = Number(jrvOut[jrv.outputNames[0]].data[0]);
  assert.ok(Number.isFinite(score) && score >= 0 && score <= 1);
});
