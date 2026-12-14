const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { resolveSafePath, fileManager } = require('../src/main/tools/files-and-web');
const { getSystemStats } = require('../src/main/tools/system-telemetry');
const { manageWindow } = require('../src/main/tools/windows-control');
const { synthesizeEdgeTts } = require('../src/main/ai/tts-service');

test('resolveSafePath allows JARVIS/data and blocks C:\\Windows system paths', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-files-'));
  try {
    const okPath = resolveSafePath('data/not.txt', dataDir);
    assert.ok(okPath.startsWith(path.resolve(dataDir)));

    assert.throws(
      () => resolveSafePath('C:\\Windows\\System32\\drivers\\etc\\hosts', dataDir),
      /Guvenlik siniri/
    );

    const written = fileManager(
      { action: 'write', targetPath: 'data/deneme.txt', content: 'Merhaba JARVIS' },
      dataDir
    );
    assert.equal(written.written, true);

    const read = fileManager({ action: 'read', targetPath: 'data/deneme.txt' }, dataDir);
    assert.equal(read.content, 'Merhaba JARVIS');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('getSystemStats returns CPU, RAM, and GPU telemetry on Windows', async () => {
  const stats = await getSystemStats({ detailed: false });
  assert.equal(typeof stats.cpuPercent, 'number');
  assert.equal(typeof stats.ramPercent, 'number');
  assert.ok(stats.ramTotalGB > 0);
  assert.ok(stats.gpu);
});

test('manageWindow list returns running Windows windows without error', async () => {
  const res = await manageWindow('list');
  assert.ok(Array.isArray(res.windows));
});

test('synthesizeEdgeTts produces MP3 audio or falls back cleanly if offline', async () => {
  const tts = await synthesizeEdgeTts('Merhaba Efendim', 'tr-TR-AhmetNeural');
  if (!tts.fallbackBrowserTts) {
    assert.ok(tts.audioBase64.length > 100);
    assert.equal(tts.mimeType, 'audio/mpeg');
  } else {
    assert.equal(tts.fallbackBrowserTts, true);
  }
});
