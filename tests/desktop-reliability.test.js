const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { ConfigStore } = require('../src/main/config-store');
const { MemoryStore } = require('../src/main/memory-store');
const { ToolExecutor } = require('../src/main/tools/tool-executor');
const { RoutineScheduler } = require('../src/main/tools/routine-scheduler');
const { resolveSafePath } = require('../src/main/tools/files-and-web');
const { LiveSessionManager } = require('../src/main/ai/live-session');
const { ClassicSessionManager } = require('../src/main/ai/classic-session');
const { getCachedGenAi } = require('../src/main/ai/gemini-fast-call');
const { GuiController } = require('../src/main/tools/gui-controller');
const { getSharedRustCore } = require('../src/main/native-bridge');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('timers survive restart, fire once when overdue and stay cancelled', async t => {
  const dir = tempDir(t);
  const first = new ToolExecutor({ memoryStore: new MemoryStore(dir) });
  const saved = await first.execute('set_timer_or_reminder', { seconds: 3600, message: 'later' });
  first.dispose();
  const memoryStore = new MemoryStore(dir);
  memoryStore.addReminder('overdue', new Date(Date.now() - 60000).toISOString());
  const fired = [];
  const second = new ToolExecutor({ memoryStore, onTimerFired: timer => fired.push(timer.message) });
  t.after(() => second.dispose());
  second.restoreTimers();
  second.restoreTimers();
  assert.equal((await second.execute('list_timers')).timers.length, 2);
  assert.equal((await second.execute('cancel_timer', { id: saved.id })).cancelled, true);
  await once(second, 'timers-updated');
  assert.deepEqual(fired, ['overdue']);
  assert.deepEqual(new MemoryStore(dir).getPendingReminders(), []);
});

test('weekly routine catches up once after midnight on the scheduled weekday', t => {
  const memoryStore = new MemoryStore(tempDir(t));
  const now = new Date(2026, 11, 15, 0, 4);
  memoryStore.addRoutine({ title: 'test', message: 'test', triggerType: 'weekly_time', time: '23:59', days: [1] });
  const scheduler = new RoutineScheduler({ memoryStore, nowFn: () => now });
  assert.equal(scheduler.checkClockRoutines().length, 1);
  assert.equal(scheduler.checkClockRoutines().length, 0);
});

test('destructive commands and deletion request confirmation even in full autonomous mode', async t => {
  const executor = new ToolExecutor();
  t.after(() => executor.dispose());
  executor.on('confirm-request', req => executor.resolveConfirmation(req.requestId, false));
  const result = await executor.execute('run_powershell_command', { command: 'Remove-Item -WhatIf example.txt' });
  assert.equal(result.cancelled, true);
  assert.equal((await executor.execute('delete_file', { path: 'example.txt' })).cancelled, true);
});

test('safe paths reject junction escapes even for a new file', t => {
  const dir = tempDir(t);
  const outside = tempDir(t);
  fs.symlinkSync(outside, path.join(dir, 'link'), 'junction');
  assert.throws(() => resolveSafePath('data/link/new.txt', dir), /Guvenlik/);
});

test('Windows stores a protected key and loads it in a new ConfigStore', { skip: process.platform !== 'win32' }, t => {
  const dir = tempDir(t);
  const old = process.env.GEMINI_API_KEY;
  t.after(() => {
    if (old === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = old;
  });
  fs.writeFileSync(path.join(dir, '.env'), 'GEMINI_API_KEY=legacy-test-key\n');
  const config = new ConfigStore(dir);
  assert.equal(config.getApiKey(), 'legacy-test-key');
  config.setApiKey('replacement-test-key');
  assert.doesNotMatch(fs.readFileSync(config.envPath, 'utf8'), /replacement-test-key/);
  assert.equal(new ConfigStore(dir).getApiKey(), 'replacement-test-key');
});

test('unexpected Live close retries once and manual disconnect cancels pending retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const live = new LiveSessionManager({});
  let callbacks;
  const ai = { live: { connect: async opts => {
    callbacks = opts.callbacks;
    return { close() {} };
  } } };
  live.session = await live._connectSingle(ai, 'test', {});
  live.isConnected = true;
  const open = t.mock.method(live, '_open', async () => { throw new Error('offline'); });
  callbacks.onclose({ code: 1006 });
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(open.mock.callCount(), 1);
  assert.ok(live._retryTimer);
  live.disconnect();
  t.mock.timers.tick(60000);
  assert.equal(open.mock.callCount(), 1);
});

test('Classic history starts at a complete turn after trimming tool responses', async t => {
  const client = await getCachedGenAi('classic-test');
  t.mock.method(client.models, 'generateContent', async () => { throw new Error('stop before network'); });
  const classic = new ClassicSessionManager({
    configStore: { getApiKey: () => 'classic-test', getConfig: () => ({}) },
    memoryStore: new MemoryStore(tempDir(t)),
  });
  classic.history = [
    { role: 'model', parts: [{ functionCall: {} }] },
    { role: 'user', parts: [{ functionResponse: {} }] },
    ...Array.from({ length: 22 }, () => ({ role: 'user', parts: [{ text: 'turn' }] })),
  ];
  await assert.rejects(classic.sendTurn({ text: 'next' }), /stop before network/);
  assert.equal(classic.history[0].parts[0].text, 'turn');
});

test('UIA capture shares the Rust process and disposal preserves other clients', async t => {
  const core = getSharedRustCore();
  const gui = new GuiController();
  t.after(() => gui.dispose());
  const capture = await gui.captureAndState({ includeUiTree: true });
  assert.equal(gui.core, core);
  assert.ok(capture.screenshot.base64);
  assert.ok(Array.isArray(await core.send('get_ui_tree')));
  for (const [, , x, y] of capture.uiTree) {
    assert.ok(x >= 0 && x <= 1000 && y >= 0 && y <= 1000);
  }
  gui.dispose();
  assert.equal((await core.send('ping')).pong, true);
});
