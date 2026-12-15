const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '../..');

function resolveRustCoreBinary() {
  const candidates = [
    path.join(ROOT_DIR, 'rust', 'target', 'release', 'jarvis-core.exe'),
    path.join(ROOT_DIR, 'rust', 'target', 'debug', 'jarvis-core.exe'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

class RustCoreClient {
  /**
   * Persistent NDJSON bridge to the compiled Rust `jarvis-core.exe` native daemon.
   * Replaces PowerShell + runtime C# compilation (~2000ms) with a ~5ms native Rust engine.
   */
  constructor({ binaryPath = null, unrefProcess = false } = {}) {
    this.binaryPath = binaryPath || resolveRustCoreBinary();
    this.unrefProcess = Boolean(unrefProcess);
    this.proc = null;
    this.readyPromise = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuffer = '';
    this.disposed = false;
  }

  isAvailable() {
    if (!this.binaryPath || !fs.existsSync(this.binaryPath)) {
      this.binaryPath = resolveRustCoreBinary();
    }
    return Boolean(this.binaryPath && fs.existsSync(this.binaryPath));
  }

  _ensureProcess() {
    if (this.disposed) {
      throw new Error('RustCoreClient kapatildi.');
    }
    if (this.readyPromise && this.proc && !this.proc.killed) {
      return this.readyPromise;
    }
    if (!this.isAvailable()) {
      throw new Error('Derlenmis Rust jarvis-core.exe bulunamadi.');
    }

    this.proc = spawn(this.binaryPath, [], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (this.unrefProcess && this.proc.unref) {
      this.proc.unref();
      if (this.proc.stdin?.unref) this.proc.stdin.unref();
      if (this.proc.stdout?.unref) this.proc.stdout.unref();
      if (this.proc.stderr?.unref) this.proc.stderr.unref();
    }
    this.stdoutBuffer = '';

    this.readyPromise = new Promise((resolve, reject) => {
      const bootTimer = setTimeout(() => {
        reject(new Error('Rust jarvis-core baslatma zaman asimi.'));
      }, 5000);
      // Keep the caller alive until the shared worker reports readiness.

      const onLine = (line) => {
        const clean = line.trim();
        if (!clean) return;
        let msg;
        try {
          msg = JSON.parse(clean);
        } catch {
          return;
        }
        if (msg.ready) {
          clearTimeout(bootTimer);
          resolve(true);
          return;
        }
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) entry.resolve(msg.data || {});
          else entry.reject(new Error(msg.error || 'Rust native komutu basarisiz.'));
        }
      };

      this.proc.stdout.on('data', (chunk) => {
        this.stdoutBuffer += chunk.toString('utf8');
        const lines = this.stdoutBuffer.split(/\r?\n/);
        this.stdoutBuffer = lines.pop() || '';
        for (const l of lines) onLine(l);
      });

      let errBuf = '';
      this.proc.stderr.on('data', (chunk) => {
        errBuf += chunk.toString('utf8');
      });

      this.proc.on('error', (err) => {
        clearTimeout(bootTimer);
        this.proc = null;
        this.readyPromise = null;
        reject(err);
      });

      this.proc.on('exit', (code) => {
        clearTimeout(bootTimer);
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`Rust jarvis-core kapandi (kod: ${code}). ${errBuf.trim()}`));
          this.pending.delete(id);
        }
        this.proc = null;
        this.readyPromise = null;
        reject(new Error(`Rust jarvis-core erken kapandi: ${errBuf.trim()}`));
      });
    });

    return this.readyPromise;
  }

  async send(op, payload = {}, timeoutMs = 10000) {
    await this._ensureProcess();
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('Rust jarvis-core yazilabilir degil.');
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Rust komutu zaman asimina ugradi (${op})`));
      }, timeoutMs);
      // An outstanding request must keep a headless caller alive.

      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(`${JSON.stringify({ id, op, ...payload })}\n`, 'utf8');
    });
  }

  async warmup() {
    if (this.disposed || !this.isAvailable()) return false;
    try {
      await this._ensureProcess();
      return true;
    } catch {
      return false;
    }
  }

  dispose() {
    this.disposed = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('RustCoreClient kapatildi.'));
      this.pending.delete(id);
    }
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.stdin.write(`${JSON.stringify({ id: 0, op: 'exit' })}\n`);
      } catch {}
      try {
        this.proc.kill();
      } catch {}
    }
    this.proc = null;
    this.readyPromise = null;
  }
}

let sharedClient = null;

function getSharedRustCore() {
  if (!sharedClient || sharedClient.disposed) {
    sharedClient = new RustCoreClient({ unrefProcess: true });
  }
  return sharedClient;
}

function disposeSharedRustCore() {
  if (sharedClient) {
    sharedClient.dispose();
    sharedClient = null;
  }
}

process.once('exit', () => {
  if (sharedClient && sharedClient.proc && !sharedClient.proc.killed) {
    try {
      sharedClient.proc.kill();
    } catch {}
  }
});

module.exports = {
  RustCoreClient,
  resolveRustCoreBinary,
  getSharedRustCore,
  disposeSharedRustCore,
};
