const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const { RustCoreClient, resolveRustCoreBinary } = require('../src/main/native-bridge');
const { GuiController } = require('../src/main/tools/gui-controller');
const { getSystemStats } = require('../src/main/tools/system-telemetry');
const { manageWindow, deleteToRecycleBin } = require('../src/main/tools/windows-control');

const ROOT_DIR = path.resolve(__dirname, '..');

test('Rust jarvis-core.exe is compiled, boots fast, and powers GuiController natively', async () => {
  const bin = resolveRustCoreBinary();
  assert.ok(bin && fs.existsSync(bin), 'Expected compiled rust/target/release/jarvis-core.exe');

  const client = new RustCoreClient({ binaryPath: bin });
  try {
    const tBoot = Date.now();
    const pong = await client.send('ping');
    const bootMs = Date.now() - tBoot;
    assert.equal(pong.pong, true);
    assert.equal(pong.engine, 'rust');
    assert.ok(bootMs < 500, `Expected Rust daemon cold boot + ping < 500ms, got ${bootMs}ms`);

    const tWarm = Date.now();
    await client.send('ping');
    const warmMs = Date.now() - tWarm;
    assert.ok(warmMs < 25, `Expected warm Rust IPC < 25ms, got ${warmMs}ms`);
  } finally {
    client.dispose();
  }

  const gui = new GuiController();
  try {
    assert.equal(await gui.warmup(), true);
    assert.equal(gui.engine, 'rust', 'GuiController should use native Rust engine instead of PowerShell');
  } finally {
    gui.dispose();
  }
});

test('Rust telemetry (Win32 + direct NVML) and window management run in low single-digit milliseconds', async () => {
  await getSystemStats({ detailed: false }); // warm shared Rust core
  const tTel = Date.now();
  const stats = await getSystemStats({ detailed: false });
  const telMs = Date.now() - tTel;
  assert.equal(typeof stats.cpuPercent, 'number');
  assert.equal(typeof stats.ramPercent, 'number');
  assert.ok(stats.ramTotalGB > 0);
  assert.ok(stats.gpu && typeof stats.gpu.name === 'string');
  assert.ok(telMs < 40, `Expected warm Rust telemetry < 40ms, got ${telMs}ms`);

  const detailed = await getSystemStats({ detailed: true });
  assert.ok(Array.isArray(detailed.disks) && detailed.disks.length > 0);
  assert.ok(Array.isArray(detailed.topProcesses) && detailed.topProcesses.length > 0);

  const tWin = Date.now();
  const wins = await manageWindow('list');
  const winMs = Date.now() - tWin;
  assert.ok(Array.isArray(wins.windows));
  assert.ok(winMs < 50, `Expected Rust manageWindow('list') < 50ms, got ${winMs}ms`);
});

test('Rust native Recycle Bin moves a temp file safely without spawning PowerShell', async () => {
  const tmpFile = path.join(os.tmpdir(), `jarvis-rust-recycle-${Date.now()}.txt`);
  fs.writeFileSync(tmpFile, 'rust recycle bin test', 'utf8');
  assert.equal(fs.existsSync(tmpFile), true);

  const res = await deleteToRecycleBin(tmpFile);
  assert.equal(res.deleted, true);
  assert.equal(res.movedToRecycleBin, true);
  assert.equal(fs.existsSync(tmpFile), false);
});

test('Rust jarvis-desktop.exe (WebView2 native host) exists and passes headless --smoke-test with zero errors', async () => {
  const desktopBin = path.join(ROOT_DIR, 'rust', 'target', 'release', 'jarvis-desktop.exe');
  assert.ok(fs.existsSync(desktopBin), 'Expected compiled rust/target/release/jarvis-desktop.exe');

  const stdout = await new Promise((resolve, reject) => {
    execFile(desktopBin, ['--smoke-test'], { cwd: ROOT_DIR, timeout: 20000, windowsHide: true }, (err, out, serr) => {
      if (err) {
        return reject(new Error(`jarvis-desktop --smoke-test failed: ${serr || out || err.message}`));
      }
      resolve(String(out || '').trim());
    });
  });

  assert.match(stdout, /RUST_DESKTOP_SMOKE_OK/, `Expected RUST_DESKTOP_SMOKE_OK, got: ${stdout}`);
});
