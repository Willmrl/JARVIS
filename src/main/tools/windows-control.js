const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { getSharedRustCore } = require('../native-bridge');

async function tryRustCore(op, payload = {}, timeoutMs = 8000) {
  const rust = getSharedRustCore();
  if (!rust.isAvailable()) return null;
  return rust.send(op, payload, timeoutMs);
}

const KNOWN_INSTALL_PATHS = {
  'chrome.exe': [
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  ],
  'msedge.exe': [
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
  ],
  'Discord.exe': [
    path.join(process.env.LOCALAPPDATA || '', 'Discord\\Update.exe'),
  ],
};

function resolveFastExecutable(target) {
  const clean = String(target || '').trim();
  if (!clean) return null;
  // URI schemes (ms-settings:, spotify:, steam://...) never pop "cannot find" via explorer.exe
  if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) {
    return { kind: 'uri', target: clean };
  }
  // Built-in Windows System32 binaries
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', clean);
  if (fs.existsSync(sys32)) return { kind: 'exe', exe: sys32, args: [] };
  const winDir = path.join(process.env.SystemRoot || 'C:\\Windows', clean);
  if (fs.existsSync(winDir)) return { kind: 'exe', exe: winDir, args: [] };

  // Known popular install locations (e.g. Chrome, Edge, Discord Update.exe)
  const known = KNOWN_INSTALL_PATHS[clean];
  if (known) {
    for (const p of known) {
      if (p && fs.existsSync(p)) {
        if (clean === 'Discord.exe' && p.toLowerCase().endsWith('update.exe')) {
          return { kind: 'exe', exe: p, args: ['--processStart', 'Discord.exe'] };
        }
        return { kind: 'exe', exe: p, args: [] };
      }
    }
  }
  return null;
}

function launchFastTarget(target) {
  return new Promise((resolve, reject) => {
    const resolved = resolveFastExecutable(target);
    if (!resolved) {
      return reject(new Error(`Fast executable not resolved: ${target}`));
    }
    try {
      let child;
      if (resolved.kind === 'uri') {
        child = spawn('explorer.exe', [resolved.target], {
          windowsHide: true,
          detached: true,
          stdio: 'ignore',
        });
      } else {
        child = spawn(resolved.exe, resolved.args, {
          windowsHide: false,
          detached: true,
          stdio: 'ignore',
        });
      }
      child.once('error', reject);
      child.unref();
      // Detached GUI apps launch asynchronously in ~5-15ms without popping OS error dialogs
      setTimeout(() => resolve(true), 20);
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Runs a PowerShell script safely using UTF-16LE Base64 EncodedCommand
 * and UTF-8 console output so Turkish characters never break.
 * @param {string} script
 * @param {number} timeoutMs
 * @returns {Promise<string>}
 */
function runPS(script, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const fullScript = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;\n${script}`;
    const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024 * 4, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || 'PowerShell komutu basarisiz oldu.').trim();
          return reject(new Error(msg));
        }
        resolve((stdout || '').trim());
      }
    );
  });
}

const APP_ALIASES = {
  chrome: 'chrome.exe',
  'google chrome': 'chrome.exe',
  tarayici: 'msedge.exe',
  edge: 'msedge.exe',
  'microsoft edge': 'msedge.exe',
  notepad: 'notepad.exe',
  'not defteri': 'notepad.exe',
  calc: 'calc.exe',
  hesap: 'calc.exe',
  'hesap makinesi': 'calc.exe',
  calculator: 'calc.exe',
  paint: 'mspaint.exe',
  explorer: 'explorer.exe',
  'dosya gezgini': 'explorer.exe',
  dosyalar: 'explorer.exe',
  cmd: 'cmd.exe',
  powershell: 'powershell.exe',
  terminal: 'wt.exe',
  'windows terminal': 'wt.exe',
  settings: 'ms-settings:',
  ayarlar: 'ms-settings:',
  spotify: 'spotify:',
  discord: 'Discord.exe',
  steam: 'steam://open/main',
  vscode: 'code',
  'vs code': 'code',
  'visual studio code': 'code',
  taskmgr: 'taskmgr.exe',
  'gorev yoneticisi': 'taskmgr.exe',
  word: 'winword.exe',
  excel: 'excel.exe',
  powerpoint: 'powerpnt.exe',
};

function normalizeTr(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .trim();
}

function escapePsSingle(val) {
  return String(val || '').replace(/'/g, "''");
}

async function openApplication(appName) {
  const raw = String(appName || '').trim();
  if (!raw) throw new Error('Uygulama adi belirtilmedi.');

  try {
    const nativeRes = await tryRustCore('open_app', { appName: raw }, 8000);
    if (nativeRes && nativeRes.opened) return nativeRes;
  } catch {
    // Fall through to JS/PowerShell fallback below
  }

  const key = normalizeTr(raw);
  const mapped = APP_ALIASES[key];

  if (mapped) {
    try {
      await launchFastTarget(mapped);
      return { opened: true, app: raw, target: mapped };
    } catch {
      try {
        await runPS(`Start-Process -FilePath '${escapePsSingle(mapped)}'`);
        return { opened: true, app: raw, target: mapped };
      } catch {
        // Fall through to Start Menu shortcut search
      }
    }
  }

  // Search Start Menu shortcuts or run directly via Start-Process
  const safeQuery = escapePsSingle(raw);
  const script = `
    $query = '${safeQuery}'
    $paths = @(
      "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
      "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs"
    )
    $match = Get-ChildItem -Path $paths -Recurse -Filter "*.lnk" -ErrorAction SilentlyContinue |
      Where-Object { $_.BaseName -like "*$query*" } |
      Select-Object -First 1
    if ($match) {
      Start-Process -FilePath $match.FullName
      Write-Output ("SHORTCUT:" + $match.BaseName)
    } else {
      Start-Process -FilePath $query
      Write-Output ("DIRECT:" + $query)
    }
  `;
  const result = await runPS(script, 15000);
  return { opened: true, app: raw, detail: result };
}

async function closeApplication(processName) {
  const raw = String(processName || '').trim().replace(/\.exe$/i, '');
  if (!raw) throw new Error('Kapatilacak uygulama adi belirtilmedi.');

  const rust = getSharedRustCore();
  if (rust.isAvailable()) {
    return rust.send('close_app', { processName: raw }, 8000);
  }

  const safe = escapePsSingle(raw);
  const script = `
    $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object {
      $_.ProcessName -like "*${safe}*" -or $_.MainWindowTitle -like "*${safe}*"
    }
    if (-not $procs) {
      throw "Calisan eslesen uygulama bulunamadi: ${safe}"
    }
    $names = ($procs | Select-Object -ExpandProperty ProcessName -Unique) -join ', '
    $procs | Stop-Process -Force -ErrorAction Stop
    Write-Output $names
  `;
  const closed = await runPS(script, 12000);
  return { closed: true, process: closed };
}

const VOLUME_CSHARP = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
    int GetMute(out bool pbMute);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumeratorComObject { }

public class AudioController {
    private static IAudioEndpointVolume GetVol() {
        var enumerator = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
        IMMDevice dev;
        enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
        var iid = typeof(IAudioEndpointVolume).GUID;
        object o;
        dev.Activate(ref iid, 23, IntPtr.Zero, out o);
        return (IAudioEndpointVolume)o;
    }
    public static int GetVolume() {
        float v; GetVol().GetMasterVolumeLevelScalar(out v);
        return (int)Math.Round(v * 100);
    }
    public static void SetVolume(int pct) {
        if (pct < 0) pct = 0; if (pct > 100) pct = 100;
        GetVol().SetMasterVolumeLevelScalar(pct / 100.0f, Guid.Empty);
    }
    public static bool GetMute() {
        bool m; GetVol().GetMute(out m); return m;
    }
    public static void SetMute(bool m) {
        GetVol().SetMute(m, Guid.Empty);
    }
}
"@
`;

async function controlVolume(action = 'get', level = null) {
  const act = String(action || 'get').toLowerCase();
  try {
    const nativeRes = await tryRustCore('volume', {
      action: act,
      level: Number.isFinite(Number(level)) ? Math.round(Number(level)) : 0,
    });
    if (nativeRes && typeof nativeRes.volume === 'number') return nativeRes;
  } catch {
    // Fall back to PowerShell CoreAudio below
  }
  let cmd = '';

  if (act === 'set') {
    const val = Math.max(0, Math.min(100, Math.round(Number(level ?? 50))));
    cmd = `[AudioController]::SetVolume(${val}); [AudioController]::SetMute($false);`;
  } else if (act === 'up') {
    const delta = Number(level) > 0 ? Number(level) : 10;
    cmd = `$cur = [AudioController]::GetVolume(); [AudioController]::SetVolume($cur + ${delta}); [AudioController]::SetMute($false);`;
  } else if (act === 'down') {
    const delta = Number(level) > 0 ? Number(level) : 10;
    cmd = `$cur = [AudioController]::GetVolume(); [AudioController]::SetVolume($cur - ${delta});`;
  } else if (act === 'mute') {
    cmd = `[AudioController]::SetMute($true);`;
  } else if (act === 'unmute') {
    cmd = `[AudioController]::SetMute($false);`;
  } else if (act === 'toggle_mute') {
    cmd = `$m = [AudioController]::GetMute(); [AudioController]::SetMute(-not $m);`;
  }

  const script = `
    ${VOLUME_CSHARP}
    ${cmd}
    [PSCustomObject]@{
      volume = [AudioController]::GetVolume()
      muted = [AudioController]::GetMute()
    } | ConvertTo-Json -Compress
  `;
  const out = await runPS(script, 12000);
  return JSON.parse(out);
}

async function controlMedia(action = 'play_pause') {
  const map = {
    play_pause: 0xb3,
    play: 0xb3,
    pause: 0xb3,
    next: 0xb0,
    previous: 0xb1,
    prev: 0xb1,
    stop: 0xb2,
  };
  const vk = map[String(action || 'play_pause').toLowerCase()];
  if (!vk) throw new Error(`Gecersiz medya eylemi: ${action}`);

  try {
    const nativeRes = await tryRustCore('media_key', { vk });
    if (nativeRes && nativeRes.success) return { success: true, action };
  } catch {
    // Fall back to PowerShell keybd_event below
  }

  const script = `
    Add-Type -TypeDefinition @"
    using System.Runtime.InteropServices;
    public class MediaKeys {
      [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);
      public static void Press(byte vk) {
        keybd_event(vk, 0, 0, 0);
        keybd_event(vk, 0, 2, 0);
      }
    }
"@
    [MediaKeys]::Press(${vk})
  `;
  await runPS(script, 10000);
  return { success: true, action };
}

async function controlBrightness(level) {
  const val = Math.max(0, Math.min(100, Math.round(Number(level ?? 70))));
  const script = `
    $mon = Get-WmiObject -Namespace root/WMI -Class WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $mon) {
      throw "Bu ekranda WMI parlaklik kontrolu desteklenmiyor (harici monitor olabilir)."
    }
    $mon.WmiSetBrightness(1, ${val}) | Out-Null
    Write-Output ${val}
  `;
  const out = await runPS(script, 10000);
  return { success: true, brightness: Number(out) };
}

async function manageWindow(action = 'list', titleQuery = '') {
  const act = String(action || 'list').toLowerCase();
  const rust = getSharedRustCore();
  if (rust.isAvailable()) {
    if (act === 'list') {
      const res = await rust.send('list_windows', {}, 5000);
      return { windows: Array.isArray(res.windows) ? res.windows : [] };
    }
    return rust.send('manage_window', { action: act, titleQuery: String(titleQuery || '') }, 5000);
  }
  if (act === 'list') {
    const script = `
      Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne '' } |
        Select-Object ProcessName, Id, MainWindowTitle |
        ConvertTo-Json -Compress
    `;
    const out = await runPS(script, 10000);
    if (!out) return { windows: [] };
    const parsed = JSON.parse(out);
    return { windows: Array.isArray(parsed) ? parsed : [parsed] };
  }

  const safeQuery = escapePsSingle(titleQuery);
  if (!safeQuery) throw new Error('Pencere islemi icin uygulama veya baslik adi gerekli.');

  const swCode = act === 'minimize' ? 6 : act === 'maximize' ? 3 : 9;
  const shouldFocus = act === 'focus' || act === 'maximize' ? '$true' : '$false';

  const script = `
    Add-Type -TypeDefinition @"
    using System;
    using System.Runtime.InteropServices;
    public class WinMgr {
      [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
      [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    }
"@
    $target = Get-Process | Where-Object {
      $_.MainWindowHandle -ne 0 -and (
        $_.MainWindowTitle -like "*${safeQuery}*" -or $_.ProcessName -like "*${safeQuery}*"
      )
    } | Select-Object -First 1
    if (-not $target) {
      throw "Eslesen acik pencere bulunamadi: ${safeQuery}"
    }
    [WinMgr]::ShowWindow($target.MainWindowHandle, ${swCode}) | Out-Null
    if (${shouldFocus}) {
      [WinMgr]::SetForegroundWindow($target.MainWindowHandle) | Out-Null
    }
    [PSCustomObject]@{
      ProcessName = $target.ProcessName
      MainWindowTitle = $target.MainWindowTitle
      Action = "${act}"
    } | ConvertTo-Json -Compress
  `;
  const out = await runPS(script, 10000);
  return JSON.parse(out);
}

async function systemPower(action) {
  const act = String(action || '').toLowerCase();
  if (!['lock', 'sleep', 'restart', 'shutdown'].includes(act)) {
    throw new Error(`Desteklenmeyen guc islemi: ${action}`);
  }
  const rust = getSharedRustCore();
  if (rust.isAvailable()) {
    return rust.send('system_power', { action: act }, 8000);
  }
  if (act === 'lock') {
    await runPS('rundll32.exe user32.dll,LockWorkStation');
    return { executed: true, action: 'lock' };
  }
  if (act === 'sleep') {
    await runPS('Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend", $false, $false)');
    return { executed: true, action: 'sleep' };
  }
  if (act === 'restart') {
    await runPS('Restart-Computer -Force');
    return { executed: true, action: 'restart' };
  }
  if (act === 'shutdown') {
    await runPS('Stop-Computer -Force');
    return { executed: true, action: 'shutdown' };
  }
  throw new Error(`Desteklenmeyen guc islemi: ${action}`);
}

async function runPowershellCommand(command) {
  const cmd = String(command || '').trim();
  if (!cmd) throw new Error('Calistirilacak PowerShell komutu bos.');
  const output = await runPS(cmd, 20000);
  const truncated = output.length > 4000 ? `${output.slice(0, 4000)}\n...(kisaltildi)` : output;
  return { success: true, output: truncated || '(Komut cikti uretmeden tamamlandi)' };
}

async function deleteToRecycleBin(filePath) {
  const rust = getSharedRustCore();
  if (rust.isAvailable()) {
    return rust.send('delete_recycle', { path: filePath }, 10000);
  }
  const safe = escapePsSingle(filePath);
  const script = `
    Add-Type -AssemblyName Microsoft.VisualBasic
    if (Test-Path -LiteralPath '${safe}' -PathType Container) {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory('${safe}', 'OnlyErrorDialogs', 'SendToRecycleBin')
    } elseif (Test-Path -LiteralPath '${safe}' -PathType Leaf) {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${safe}', 'OnlyErrorDialogs', 'SendToRecycleBin')
    } else {
      throw "Silinecek dosya veya klasor bulunamadi: ${safe}"
    }
    Write-Output "OK"
  `;
  await runPS(script, 12000);
  return { deleted: true, movedToRecycleBin: true, path: filePath };
}

module.exports = {
  runPS,
  openApplication,
  closeApplication,
  controlVolume,
  controlMedia,
  controlBrightness,
  manageWindow,
  systemPower,
  runPowershellCommand,
  deleteToRecycleBin,
};
