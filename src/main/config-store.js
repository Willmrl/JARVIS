const { execFileSync } = require('node:child_process');

// Electron and the standalone Node sidecar share the Windows user's DPAPI store.
// Pipe bytes through stdin so the key never appears in the command line.
function transformKey(value, protect) {
  const operation = protect ? 'Protect' : 'Unprotect';
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$outputBytes = [Security.Cryptography.ProtectedData]::' + operation +
      '($inputBytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Convert]::ToBase64String($outputBytes))',
  ].join('; ');
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: protect ? Buffer.from(value).toString('base64') : value,
    encoding: 'utf8', windowsHide: true, timeout: 25000,
  }).trim();
  if (!result) throw new Error('Windows anahtar korumasi kullanilamadi.');
  return protect ? 'dpapi:' + result : Buffer.from(result, 'base64').toString('utf8');
}

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const VALID_CU_PROVIDERS = ['gemini', 'nvidia'];
const DEFAULT_NVIDIA_NIM_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_CU_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

const DEFAULT_CONFIG = {
  engineMode: 'live', // 'live' | 'classic'
  liveModel: 'gemini-4-live',
  liveThinkingLevel: 'minimal', // 'minimal' | 'low' | 'medium'
  liveNonBlockingEnabled: true,
  autoStandbySeconds: 90, // 0 = disabled, else 30..600
  classicModel: 'gemini-3.5-flash-lite',
  cuProvider: 'gemini', // 'gemini' | 'nvidia'
  nvidiaNimBaseUrl: DEFAULT_NVIDIA_NIM_BASE_URL,
  cuModel: DEFAULT_CU_MODEL,
  cuFastModel: '',
  cuRpmLimit: 36,
  persona: 'classic_jarvis', // 'classic_jarvis' | 'casual_turkish'
  liveVoice: 'Charon',
  edgeVoice: 'tr-TR-AhmetNeural',
  wakeWordEnabled: true,
  wakeWordSensitivity: 0.35,
  screenVisionAuto: false,
  sfxEnabled: true,
  launchAtStartup: false, // Strictly OFF by default
  micMuteHotkeyEnabled: false, // Strictly OFF by default
  micMuteHotkey: 'CommandOrControl+Shift+M',
  confirmTier2: false,
  controlMode: 'full_autonomous', // 'full_autonomous' | 'smart_confirm'
  autonomousMaxSteps: 20,
  protectPowerInAutonomous: false,
  city: 'Istanbul',
  uiTheme: 'titanium', // 'titanium' | 'stark_gold'
};

const VALID_UI_THEMES = ['titanium', 'stark_gold'];

const VALID_LIVE_MODELS = [
  'gemini-4-live',
  'gemini-3.8-live',
  'gemini-3.8-live-extended-thinking',
  'gemini-3.1-flash-live-preview',
];

const VALID_THINKING_LEVELS = ['minimal', 'low', 'medium'];
const VALID_LIVE_VOICES = ['Charon', 'Orus', 'Fenrir', 'Puck', 'Kore', 'Zephyr', 'Aoede'];
const VALID_EDGE_VOICES = ['tr-TR-AhmetNeural', 'tr-TR-EmelNeural'];

class ConfigStore {
  /**
   * Manages persisted HUD/AI settings and .env API credentials.
   * @param {string} rootDir Project root directory.
   */
  constructor(rootDir = path.resolve(__dirname, '../..')) {
    this.rootDir = rootDir;
    this.dataDir = path.join(this.rootDir, 'data');
    this.configPath = path.join(this.dataDir, 'config.json');
    this.envPath = path.join(this.rootDir, '.env');

    this._ensureDataDir();
    this._loadEnv();
    this.config = this._loadConfig();
  }

  _ensureDataDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  _loadEnv() {
    if (fs.existsSync(this.envPath)) {
      dotenv.config({ path: this.envPath, override: true });
    }
  }

  _loadConfig() {
    const initial = { ...DEFAULT_CONFIG };
    if (process.env.JARVIS_LIVE_MODEL) initial.liveModel = process.env.JARVIS_LIVE_MODEL;
    if (process.env.JARVIS_CLASSIC_MODEL) initial.classicModel = process.env.JARVIS_CLASSIC_MODEL;
    if (process.env.JARVIS_CITY) initial.city = process.env.JARVIS_CITY;
    if (process.env.JARVIS_CU_PROVIDER) initial.cuProvider = process.env.JARVIS_CU_PROVIDER;
    if (process.env.NVIDIA_NIM_BASE_URL) initial.nvidiaNimBaseUrl = process.env.NVIDIA_NIM_BASE_URL;
    if (process.env.JARVIS_CU_MODEL) initial.cuModel = process.env.JARVIS_CU_MODEL;
    if (process.env.JARVIS_CU_FAST_MODEL) initial.cuFastModel = process.env.JARVIS_CU_FAST_MODEL;
    if (process.env.JARVIS_CU_RPM_LIMIT) initial.cuRpmLimit = process.env.JARVIS_CU_RPM_LIMIT;

    if (!fs.existsSync(this.configPath)) {
      const sanitizedInitial = this._sanitize(initial);
      this._writeConfig(sanitizedInitial);
      return sanitizedInitial;
    }

    try {
      const raw = fs.readFileSync(this.configPath, 'utf8');
      const parsed = JSON.parse(raw);
      const sanitized = this._sanitize({ ...initial, ...parsed });
      if (
        parsed.classicModel !== sanitized.classicModel ||
        parsed.liveModel !== sanitized.liveModel ||
        parsed.launchAtStartup === undefined ||
        parsed.micMuteHotkeyEnabled === undefined ||
        parsed.uiTheme === undefined ||
        parsed.cuProvider === undefined ||
        parsed.cuModel !== sanitized.cuModel ||
        parsed.cuRpmLimit === undefined ||
        parsed.liveNonBlockingEnabled === undefined
      ) {
        this._writeConfig(sanitized);
      }
      return sanitized;
    } catch {
      return this._sanitize(initial);
    }
  }

  _sanitize(cfg) {
    const clean = { ...DEFAULT_CONFIG, ...cfg };
    if (!['live', 'classic'].includes(clean.engineMode)) clean.engineMode = 'live';
    if (!['classic_jarvis', 'casual_turkish'].includes(clean.persona)) clean.persona = 'classic_jarvis';
    if (!VALID_LIVE_VOICES.includes(clean.liveVoice)) clean.liveVoice = 'Charon';
    if (!VALID_EDGE_VOICES.includes(clean.edgeVoice)) clean.edgeVoice = 'tr-TR-AhmetNeural';
    const rawLive = typeof clean.liveModel === 'string' ? clean.liveModel.trim() : '';
    if (!rawLive || /^gemini-3\.8-live$/i.test(rawLive) || /^gemini-2\.5-flash/i.test(rawLive)) {
      clean.liveModel = 'gemini-4-live';
    }
    if (!VALID_THINKING_LEVELS.includes(clean.liveThinkingLevel)) {
      clean.liveThinkingLevel = 'minimal';
    }
    const rawStandby = Number(clean.autoStandbySeconds);
    clean.autoStandbySeconds = Number.isFinite(rawStandby)
      ? rawStandby <= 0
        ? 0
        : Math.max(30, Math.min(600, Math.round(rawStandby)))
      : 90;

    const rawClassic = typeof clean.classicModel === 'string' ? clean.classicModel.trim() : '';
    if (!rawClassic || /^(models\/)?gemini-2\.5-flash$/i.test(rawClassic)) {
      clean.classicModel = 'gemini-3.5-flash-lite';
    }
    clean.liveNonBlockingEnabled = clean.liveNonBlockingEnabled !== false;
    const rawCuProvider = typeof clean.cuProvider === 'string' ? clean.cuProvider.trim().toLowerCase() : '';
    clean.cuProvider = VALID_CU_PROVIDERS.includes(rawCuProvider) ? rawCuProvider : 'gemini';
    const rawBaseUrl = typeof clean.nvidiaNimBaseUrl === 'string' ? clean.nvidiaNimBaseUrl.trim() : '';
    clean.nvidiaNimBaseUrl = (rawBaseUrl || DEFAULT_NVIDIA_NIM_BASE_URL).replace(/\/+$/, '');
    const rawCuModel = typeof clean.cuModel === 'string' ? clean.cuModel.trim() : '';
    clean.cuModel = rawCuModel || DEFAULT_CU_MODEL;
    clean.cuFastModel = typeof clean.cuFastModel === 'string' ? clean.cuFastModel.trim() : '';
    const rawRpm = Number(clean.cuRpmLimit);
    clean.cuRpmLimit = Number.isFinite(rawRpm) ? Math.max(1, Math.min(120, Math.round(rawRpm))) : 36;
    if (typeof clean.city !== 'string' || !clean.city.trim()) clean.city = 'Istanbul';
    clean.wakeWordEnabled = Boolean(clean.wakeWordEnabled);
    const sens = Number(clean.wakeWordSensitivity);
    clean.wakeWordSensitivity = Number.isFinite(sens) ? Math.max(0.15, Math.min(0.85, Number(sens.toFixed(2)))) : 0.35;
    clean.screenVisionAuto = Boolean(clean.screenVisionAuto);
    clean.sfxEnabled = Boolean(clean.sfxEnabled);
    clean.launchAtStartup = Boolean(clean.launchAtStartup);
    clean.micMuteHotkeyEnabled = Boolean(clean.micMuteHotkeyEnabled);
    if (typeof clean.micMuteHotkey !== 'string' || !clean.micMuteHotkey.trim()) {
      clean.micMuteHotkey = 'CommandOrControl+Shift+M';
    } else {
      clean.micMuteHotkey = clean.micMuteHotkey.trim();
    }
    if (!['full_autonomous', 'smart_confirm'].includes(clean.controlMode)) {
      clean.controlMode = clean.confirmTier2 ? 'smart_confirm' : 'full_autonomous';
    }
    clean.confirmTier2 = clean.controlMode === 'smart_confirm';
    clean.autonomousMaxSteps = Math.max(1, Math.min(40, Math.round(Number(clean.autonomousMaxSteps) || 20)));
    clean.protectPowerInAutonomous = Boolean(clean.protectPowerInAutonomous);
    if (!VALID_UI_THEMES.includes(clean.uiTheme)) {
      clean.uiTheme = 'titanium';
    }
    return clean;
  }

  _atomicWriteFile(filePath, content) {
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    try {
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      if (err && ['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
        fs.writeFileSync(filePath, content, 'utf8');
        try {
          fs.unlinkSync(tmpPath);
        } catch {}
        return;
      }
      try {
        fs.unlinkSync(tmpPath);
      } catch {}
      throw err;
    }
  }

  _writeConfig(cfg) {
    this._ensureDataDir();
    this._atomicWriteFile(this.configPath, JSON.stringify(cfg, null, 2));
  }

  getConfig() {
    return { ...this.config };
  }

  updateConfig(patch = {}) {
    const merged = { ...this.config, ...patch };
    if (patch.controlMode !== undefined && patch.confirmTier2 === undefined) {
      merged.confirmTier2 = patch.controlMode === 'smart_confirm';
    } else if (patch.confirmTier2 !== undefined && patch.controlMode === undefined) {
      merged.controlMode = patch.confirmTier2 ? 'smart_confirm' : 'full_autonomous';
    }
    this.config = this._sanitize(merged);
    this._writeConfig(this.config);
    return this.getConfig();
  }

  _getEnvSecret(envName, cacheProp) {
    this._loadEnv();
    const stored = (process.env[envName] || '').trim();
    if (!stored.startsWith('dpapi:')) return stored;
    if (this[cacheProp]?.stored === stored) return this[cacheProp].key;
    try {
      const key = transformKey(stored.slice(6), false);
      this[cacheProp] = { stored, key };
      return key;
    } catch {
      // A copied .env from another Windows account must not prevent startup.
      return '';
    }
  }

  _setEnvSecret(envName, apiKey, cacheProp) {
    const cleanKey = String(apiKey || '').trim();
    const stored = cleanKey && process.platform === 'win32' ? transformKey(cleanKey, true) : cleanKey;

    let lines = [];
    if (fs.existsSync(this.envPath)) {
      lines = fs.readFileSync(this.envPath, 'utf8').split(/\r?\n/);
    }

    const pattern = new RegExp(`^\\s*${envName}\\s*=`);
    let found = false;
    const updated = lines
      .filter((line, idx) => !(idx === lines.length - 1 && line === ''))
      .map((line) => {
        if (pattern.test(line)) {
          found = true;
          return `${envName}=${stored}`;
        }
        return line;
      });

    if (!found) {
      updated.unshift(`${envName}=${stored}`);
    }

    this._atomicWriteFile(this.envPath, `${updated.join('\n')}\n`);
    this[cacheProp] = { stored, key: cleanKey };
    process.env[envName] = stored;
    return this.getPublicState();
  }

  _maskSecret(key) {
    if (!key) return '';
    if (key.length <= 10) return '****';
    return `${key.slice(0, 6)}...${key.slice(-4)}`;
  }

  getApiKey() {
    return this._getEnvSecret('GEMINI_API_KEY', '_keyCache');
  }

  setApiKey(apiKey) {
    return this._setEnvSecret('GEMINI_API_KEY', apiKey, '_keyCache');
  }

  getMaskedApiKey() {
    return this._maskSecret(this.getApiKey());
  }

  getNvidiaApiKey() {
    return this._getEnvSecret('NVIDIA_API_KEY', '_nvidiaKeyCache');
  }

  setNvidiaApiKey(apiKey) {
    return this._setEnvSecret('NVIDIA_API_KEY', apiKey, '_nvidiaKeyCache');
  }

  getMaskedNvidiaApiKey() {
    return this._maskSecret(this.getNvidiaApiKey());
  }

  getPublicState() {
    const key = this.getApiKey();
    const nvidiaKey = this.getNvidiaApiKey();
    return {
      ...this.getConfig(),
      hasApiKey: Boolean(key),
      maskedApiKey: this._maskSecret(key),
      hasNvidiaApiKey: Boolean(nvidiaKey),
      maskedNvidiaApiKey: this._maskSecret(nvidiaKey),
      availableLiveModels: VALID_LIVE_MODELS,
      availableLiveVoices: VALID_LIVE_VOICES,
      availableEdgeVoices: VALID_EDGE_VOICES,
      availableUiThemes: VALID_UI_THEMES,
      availableCuProviders: VALID_CU_PROVIDERS,
    };
  }
}

module.exports = {
  ConfigStore,
  DEFAULT_CONFIG,
  VALID_LIVE_MODELS,
  VALID_LIVE_VOICES,
  VALID_EDGE_VOICES,
  VALID_UI_THEMES,
  VALID_CU_PROVIDERS,
  DEFAULT_NVIDIA_NIM_BASE_URL,
  DEFAULT_CU_MODEL,
};
