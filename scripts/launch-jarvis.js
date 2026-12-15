const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const RUST_DESKTOP_EXE = path.join(ROOT_DIR, 'rust', 'target', 'release', 'jarvis-desktop.exe');
const WEBVIEW2_DLL = path.join(ROOT_DIR, 'rust', 'target', 'release', 'WebView2Loader.dll');

function launchElectronFallback(args) {
  let electronBin = null;
  try {
    electronBin = require('electron');
  } catch {
    electronBin = null;
  }

  if (electronBin && typeof electronBin === 'string' && fs.existsSync(electronBin)) {
    const res = spawnSync(electronBin, ['.', ...args], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    });
    process.exit(res.status === null ? 1 : res.status);
  }

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const res = spawnSync(npmCmd, ['run', 'start:electron', '--', ...args], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });
  process.exit(res.status === null ? 1 : res.status);
}

function main() {
  const args = process.argv.slice(2);
  if (fs.existsSync(RUST_DESKTOP_EXE) && fs.existsSync(WEBVIEW2_DLL)) {
    const res = spawnSync(RUST_DESKTOP_EXE, args, {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      windowsHide: false,
    });
    process.exit(res.status === null ? 1 : res.status);
  }

  console.warn('[JARVIS] Rust jarvis-desktop.exe bulunamadi; Electron yedegine geciliyor...');
  launchElectronFallback(args);
}

main();
