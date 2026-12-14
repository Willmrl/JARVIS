const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ConfigStore } = require('../src/main/config-store');
const { MemoryStore } = require('../src/main/memory-store');
const { ToolExecutor } = require('../src/main/tools/tool-executor');

function setupExecutor(adapters = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-exec-'));
  const configStore = new ConfigStore(dir);
  const memoryStore = new MemoryStore(configStore.dataDir);
  const executor = new ToolExecutor({
    configStore,
    memoryStore,
    adapters,
  });
  return { dir, configStore, memoryStore, executor };
}

test('Tier-1 tools execute immediately without confirmation and emit lifecycle events', async () => {
  const { dir, executor } = setupExecutor({
    openApplication: async (app) => ({ opened: true, app }),
  });

  try {
    const events = [];
    executor.on('tool-event', (e) => events.push(e.status));

    const res = await executor.execute('open_application', { app_name: 'Notepad' });
    assert.equal(res.opened, true);
    assert.equal(res.app, 'Notepad');
    assert.deepEqual(events, ['running', 'completed']);
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Tier-2 tools require approval in smart_confirm mode, execute when approved, and cancel when rejected', async () => {
  let psRunCount = 0;
  const { dir, configStore, executor } = setupExecutor({
    runPowershellCommand: async (cmd) => {
      psRunCount += 1;
      return { success: true, output: `ran:${cmd}` };
    },
  });
  configStore.updateConfig({ controlMode: 'smart_confirm' });

  try {
    // 1. Test Approval
    executor.once('confirm-request', (req) => {
      assert.equal(req.toolName, 'run_powershell_command');
      executor.resolveConfirmation(req.requestId, true);
    });

    const approvedRes = await executor.execute('run_powershell_command', {
      command: 'Get-Date',
      reason: 'Tarih kontrolu',
    });
    assert.equal(approvedRes.success, true);
    assert.equal(psRunCount, 1);

    // 2. Test Voice Rejection ("iptal")
    executor.once('confirm-request', () => {
      const voiceRes = executor.tryVoiceConfirmation('iptal et');
      assert.equal(voiceRes.approved, false);
    });

    const rejectedRes = await executor.execute('run_powershell_command', {
      command: 'Get-Process',
      reason: 'Surec kontrolu',
    });
    assert.equal(rejectedRes.cancelled, true);
    assert.equal(psRunCount, 1);

    // 3. Test Voice Approval ("onayla")
    executor.once('confirm-request', () => {
      const voiceRes = executor.tryVoiceConfirmation('evet onayla');
      assert.equal(voiceRes.approved, true);
    });

    const voiceApprovedRes = await executor.execute('run_powershell_command', {
      command: 'whoami',
      reason: 'Kullanici kontrolu',
    });
    assert.equal(voiceApprovedRes.success, true);
    assert.equal(psRunCount, 2);
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('switch_persona updates ConfigStore and invokes onPersonaChanged', async () => {
  const { dir, configStore, memoryStore, executor: initExec } = setupExecutor();
  initExec.dispose();
  let changedTo = null;
  const executor = new ToolExecutor({
    configStore,
    memoryStore,
    onPersonaChanged: (mode) => {
      changedTo = mode;
    },
  });

  try {
    const res = await executor.execute('switch_persona', { mode: 'casual_turkish' });
    assert.equal(res.switched, true);
    assert.equal(configStore.getConfig().persona, 'casual_turkish');
    assert.equal(changedTo, 'casual_turkish');
  } finally {
    executor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
