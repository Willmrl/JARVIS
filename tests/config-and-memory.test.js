const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ConfigStore } = require('../src/main/config-store');
const { MemoryStore } = require('../src/main/memory-store');
const { buildSystemInstruction } = require('../src/main/personas');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
}

test('ConfigStore defaults to gemini-4-live, launchAtStartup=false, micMuteHotkeyEnabled=false, and auto-migrates legacy models', () => {
  const dir = makeTempDir();
  try {
    const store = new ConfigStore(dir);
    const cfg = store.getConfig();
    assert.equal(cfg.liveModel, 'gemini-4-live');
    assert.equal(cfg.liveThinkingLevel, 'minimal');
    assert.equal(cfg.classicModel, 'gemini-3.5-flash-lite');
    assert.equal(cfg.launchAtStartup, false);
    assert.equal(cfg.micMuteHotkeyEnabled, false);
    assert.equal(cfg.engineMode, 'live');
    assert.equal(cfg.persona, 'classic_jarvis');

    // Simulate legacy config.json with gemini-3.8-live & gemini-2.5-flash
    fs.writeFileSync(
      path.join(dir, 'data', 'config.json'),
      JSON.stringify({ liveModel: 'gemini-3.8-live', classicModel: 'gemini-2.5-flash', persona: 'classic_jarvis' }),
      'utf8'
    );
    const migrated = new ConfigStore(dir);
    assert.equal(migrated.getConfig().liveModel, 'gemini-4-live');
    assert.equal(migrated.getConfig().classicModel, 'gemini-3.5-flash-lite');
    assert.equal(migrated.getConfig().launchAtStartup, false);
    assert.equal(migrated.getConfig().micMuteHotkeyEnabled, false);
    const savedOnDisk = JSON.parse(fs.readFileSync(path.join(dir, 'data', 'config.json'), 'utf8'));
    assert.equal(savedOnDisk.liveModel, 'gemini-4-live');
    assert.equal(savedOnDisk.classicModel, 'gemini-3.5-flash-lite');

    const updated = store.updateConfig({ persona: 'casual_turkish', city: 'Ankara' });
    assert.equal(updated.persona, 'casual_turkish');
    assert.equal(updated.city, 'Ankara');

    const reloaded = new ConfigStore(dir);
    assert.equal(reloaded.getConfig().persona, 'casual_turkish');
    assert.equal(reloaded.getConfig().city, 'Ankara');

    reloaded.setApiKey('AIzaTestKey1234567890');
    const pub = reloaded.getPublicState();
    assert.equal(pub.hasApiKey, true);
    assert.equal(pub.maskedApiKey, 'AIzaTe...7890');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Personas generate distinct Classic JARVIS ("Efendim") vs Casual Turkish prompts', () => {
  const classic = buildSystemInstruction('classic_jarvis', {
    city: 'Istanbul',
    memories: [{ key: 'isim', value: 'Mami' }],
  });
  const casual = buildSystemInstruction('casual_turkish', {
    city: 'Istanbul',
    memories: [],
  });

  assert.match(classic, /Efendim/);
  assert.match(classic, /isim: Mami/);
  assert.match(casual, /samimi|gunluk/i);
  assert.doesNotMatch(casual, /daima "Efendim" diye hitap et/);
});

test('MemoryStore handles facts, notes, reminders, and reloads cleanly', () => {
  const dir = makeTempDir();
  try {
    const mem = new MemoryStore(dir);
    mem.rememberFact('favori_muzik', 'Synthwave');
    mem.addNote('Proje', 'JARVIS HUD testi');
    const rem = mem.addReminder('Su ic', new Date(Date.now() + 60000).toISOString());

    assert.equal(mem.listFacts().length, 1);
    assert.equal(mem.listNotes().length, 1);
    assert.equal(mem.getPendingReminders().length, 1);

    mem.markReminderTriggered(rem.id);
    assert.equal(mem.getPendingReminders().length, 0);

    mem.forgetFact('favori_muzik');
    assert.equal(mem.listFacts().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
