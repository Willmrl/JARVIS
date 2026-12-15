const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const RUST_DIR = path.join(ROOT_DIR, 'rust');
const RELEASE_DIR = path.join(RUST_DIR, 'target', 'release');
const CARGO_BIN = path.join(os.homedir(), '.cargo', 'bin');

function findLlvmMingwBin() {
  const packagesRoot = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'Microsoft',
    'WinGet',
    'Packages'
  );
  if (!fs.existsSync(packagesRoot)) return null;

  let entries;
  try {
    entries = fs.readdirSync(packagesRoot, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.toLowerCase().includes('mingw')) continue;
    const pkgDir = path.join(packagesRoot, entry.name);
    let subEntries;
    try {
      subEntries = fs.readdirSync(pkgDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sub of subEntries) {
      if (!sub.isDirectory()) continue;
      const binDir = path.join(pkgDir, sub.name, 'bin');
      if (fs.existsSync(path.join(binDir, 'dlltool.exe'))) {
        return binDir;
      }
    }
    const directBin = path.join(pkgDir, 'bin');
    if (fs.existsSync(path.join(directBin, 'dlltool.exe'))) {
      return directBin;
    }
  }
  return null;
}

function findWebView2LoaderInDir(dir, depth = 0) {
  if (depth > 4 || !fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === 'WebView2Loader.dll') {
      if (path.basename(dir).toLowerCase() === 'x64') return full;
    } else if (entry.isDirectory()) {
      const found = findWebView2LoaderInDir(full, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function findWebView2LoaderInBuild() {
  const buildDir = path.join(RELEASE_DIR, 'build');
  if (!fs.existsSync(buildDir)) return null;
  for (const entry of fs.readdirSync(buildDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('webview2-com-sys')) continue;
    const found = findWebView2LoaderInDir(path.join(buildDir, entry.name), 0);
    if (found) return found;
  }
  return null;
}

function runCargo(cargoArgs, env) {
  console.log(`[JARVIS Rust] Running: cargo ${cargoArgs.join(' ')}`);
  return spawnSync('cargo', cargoArgs, {
    cwd: RUST_DIR,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
}

function main() {
  const runClean = process.argv.includes('--clean');
  const runTests = process.argv.includes('--test');
  const env = { ...process.env };
  const inheritedPath = env.Path || env.PATH || '';

  const pathParts = [];
  if (fs.existsSync(CARGO_BIN)) pathParts.push(CARGO_BIN);
  const llvmBin = findLlvmMingwBin();
  if (llvmBin) pathParts.push(llvmBin);
  if (inheritedPath) pathParts.push(inheritedPath);

  const combinedPath = pathParts.join(path.delimiter);
  env.Path = combinedPath;
  env.PATH = combinedPath;

  if (runClean) {
    const cleanRes = runCargo(['clean'], env);
    if (cleanRes.status !== 0) {
      process.exit(cleanRes.status || 1);
    }
  }

  const cargoArgs = runTests ? ['test'] : ['build', '--release'];
  const res = runCargo(cargoArgs, env);
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }

  if (!runTests) {
    const coreExe = path.join(RELEASE_DIR, 'jarvis-core.exe');
    const desktopExe = path.join(RELEASE_DIR, 'jarvis-desktop.exe');
    const loaderDll = path.join(RELEASE_DIR, 'WebView2Loader.dll');

    if (!fs.existsSync(loaderDll)) {
      const builtDll = findWebView2LoaderInBuild();
      if (builtDll) {
        fs.copyFileSync(builtDll, loaderDll);
      }
    }

    for (const required of [coreExe, desktopExe, loaderDll]) {
      if (!fs.existsSync(required)) {
        console.error(`[JARVIS Rust] Missing expected release artifact: ${required}`);
        process.exit(1);
      }
    }
    console.log('[JARVIS Rust] Release artifacts verified:', [coreExe, desktopExe, loaderDll]);
  }
}

main();
