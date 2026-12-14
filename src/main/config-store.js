const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const DEFAULT_CONFIG = {
  engineMode: 'live', // 'live' | 'classic'
  liveModel: 'gemini-4-live',
  liveThinkingLevel: 'minimal', // 'minimal' | 'low' | 'medium'
  autoStandbySeconds: 90, // 0 = disabled, else 30..600
  classicModel: 'gemini-3.5-flash-lite',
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

    if (!fs.existsSync(this.configPath)) {
      this._writeConfig(initial);
      return initial;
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
        parsed.uiTheme === undefined
      ) {
        this._writeConfig(sanitized);
      }
      return sanitized;
    } catch {
      return initial;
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

  _writeConfig(cfg) {
    this._ensureDataDir();
    const tmpPath = `${this.configPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(cfg, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.configPath);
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

  getApiKey() {
    this._loadEnv();
    return (process.env.GEMINI_API_KEY || '').trim();
  }

  setApiKey(apiKey) {
    const cleanKey = String(apiKey || '').trim();
    process.env.GEMINI_API_KEY = cleanKey;

    let lines = [];
    if (fs.existsSync(this.envPath)) {
      lines = fs.readFileSync(this.envPath, 'utf8').split(/\r?\n/);
    }

    let found = false;
    const updated = lines
      .filter((line, idx) => !(idx === lines.length - 1 && line === ''))
      .map((line) => {
        if (/^\s*GEMINI_API_KEY\s*=/.test(line)) {
          found = true;
          return `GEMINI_API_KEY=${cleanKey}`;
        }
        return line;
      });

    if (!found) {
      updated.unshift(`GEMINI_API_KEY=${cleanKey}`);
    }

    fs.writeFileSync(this.envPath, `${updated.join('\n')}\n`, 'utf8');
    return this.getPublicState();
  }

  getMaskedApiKey() {
    const key = this.getApiKey();
    if (!key) return '';
    if (key.length <= 10) return '****';
    return `${key.slice(0, 6)}...${key.slice(-4)}`;
  }

  getPublicState() {
    const key = this.getApiKey();
    return {
      ...this.getConfig(),
      hasApiKey: Boolean(key),
      maskedApiKey: this.getMaskedApiKey(),
      availableLiveModels: VALID_LIVE_MODELS,
      availableLiveVoices: VALID_LIVE_VOICES,
      availableEdgeVoices: VALID_EDGE_VOICES,
      availableUiThemes: VALID_UI_THEMES,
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
};
