const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const RUST_DESKTOP_EXE = path.join(ROOT_DIR, 'rust', 'target', 'release', 'jarvis-desktop.exe');
const WEBVIEW2_DLL = path.join(ROOT_DIR, 'rust', 'target', 'release', 'WebView2Loader.dll');

function findElectron() {
  try {
    const electronBin = require('electron');
    return typeof electronBin === 'string' && fs.existsSync(electronBin) ? electronBin : null;
  } catch {
    return null;
  }
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: ROOT_DIR, stdio: 'inherit', env });
  if (result.error) {
    console.error('[JARVIS] Baslatma hatasi:', result.error.message);
  }
  return result.status ?? 1;
}

function runNpm(args) {
  const env = { ...process.env };
  // Electron's postinstall runs in a child Node process and downloads over HTTPS.
  if (process.platform === 'win32' && process.allowedNodeEnvironmentFlags.has('--use-system-ca')) {
    env.NODE_OPTIONS = [env.NODE_OPTIONS, '--use-system-ca'].filter(Boolean).join(' ');
  }
  if (process.env.npm_execpath) {
    return run(process.execPath, [process.env.npm_execpath, ...args], env);
  }
  if (process.platform === 'win32') {
    return run('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], env);
  }
  return run('npm', args, env);
}

function launchElectronFallback(args) {
  let electronBin = findElectron();
  if (!electronBin) {
    console.log('[JARVIS] Electron kuruluyor...');
    const installStatus = runNpm(['install', '--include=dev', '--ignore-scripts=false']);
    if (installStatus !== 0) return installStatus;

    electronBin = findElectron();
    if (!electronBin) {
      // npm install can leave an existing package with a missing binary untouched.
      const rebuildStatus = runNpm(['rebuild', 'electron', '--ignore-scripts=false']);
      if (rebuildStatus !== 0) return rebuildStatus;
      electronBin = findElectron();
    }
  }

  if (!electronBin) {
    console.error('[JARVIS] Electron calistirilabilir dosyasi kurulumdan sonra bulunamadi.');
    return 1;
  }
  return run(electronBin, ['.', ...args]);
}

function main() {
  const args = process.argv.slice(2);
  const electronOnly = args[0] === '--electron';
  if (electronOnly) args.shift();
  if (!electronOnly && fs.existsSync(RUST_DESKTOP_EXE) && fs.existsSync(WEBVIEW2_DLL)) {
    process.exitCode = run(RUST_DESKTOP_EXE, args);
    return;
  }

  if (!electronOnly) {
    console.warn('[JARVIS] Rust masaustu surumu hazir degil; Electron kullaniliyor...');
  }
  process.exitCode = launchElectronFallback(args);
}

main();
