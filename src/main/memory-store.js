const fs = require('fs');
const path = require('path');

const DEFAULT_MEMORY = {
  facts: [],
  notes: [],
  routines: [],
  reminders: [],
};

const VALID_TRIGGER_TYPES = ['on_startup_daily', 'on_every_startup', 'daily_time', 'weekly_time'];

class MemoryStore {
  /**
   * Explicit-only persistent JSON memory store for user-requested facts, notes,
   * daily/startup routines (programs), and reminders. Ordinary chat is NEVER auto-saved.
   * @param {string} dataDir Directory where memory.json lives.
   */
  constructor(dataDir = path.resolve(__dirname, '../../data')) {
    this.dataDir = dataDir;
    this.memoryPath = path.join(this.dataDir, 'memory.json');
    this._ensureDir();
    this.state = this._load();
  }

  _ensureDir() {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
  }

  _load() {
    if (!fs.existsSync(this.memoryPath)) {
      this._save(DEFAULT_MEMORY);
      return JSON.parse(JSON.stringify(DEFAULT_MEMORY));
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.memoryPath, 'utf8'));
      return {
        facts: Array.isArray(parsed.facts) ? parsed.facts : [],
        notes: Array.isArray(parsed.notes) ? parsed.notes : [],
        routines: Array.isArray(parsed.routines) ? parsed.routines : [],
        reminders: Array.isArray(parsed.reminders) ? parsed.reminders : [],
      };
    } catch {
      return JSON.parse(JSON.stringify(DEFAULT_MEMORY));
    }
  }

  _save(state = this.state) {
    this._ensureDir();
    const tmp = `${this.memoryPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, this.memoryPath);
  }

  rememberFact(key, value) {
    const cleanKey = String(key || '').trim();
    const cleanVal = String(value || '').trim();
    if (!cleanKey || !cleanVal) {
      throw new Error('Hafiza kaydi icin anahtar ve deger gereklidir.');
    }

    const idx = this.state.facts.findIndex(
      (f) => f.key.toLowerCase() === cleanKey.toLowerCase()
    );
    const entry = {
      key: cleanKey,
      value: cleanVal,
      updatedAt: new Date().toISOString(),
    };

    if (idx >= 0) {
      this.state.facts[idx] = entry;
    } else {
      this.state.facts.push(entry);
    }
    this._save();
    return entry;
  }

  forgetFact(key) {
    const cleanKey = String(key || '').trim().toLowerCase();
    const before = this.state.facts.length;
    this.state.facts = this.state.facts.filter(
      (f) => f.key.toLowerCase() !== cleanKey && !f.key.toLowerCase().includes(cleanKey)
    );
    const removed = before - this.state.facts.length;
    this._save();
    return { removed };
  }

  listFacts() {
    return [...this.state.facts];
  }

  addNote(title, content) {
    const note = {
      id: `note_${Date.now()}`,
      title: String(title || 'Not').trim(),
      content: String(content || '').trim(),
      createdAt: new Date().toISOString(),
    };
    this.state.notes.unshift(note);
    if (this.state.notes.length > 100) this.state.notes.length = 100;
    this._save();
    return note;
  }

  listNotes() {
    return [...this.state.notes];
  }

  addRoutine({ title = '', message = '', triggerType = 'on_startup_daily', time = '', days = [] } = {}) {
    const cleanMsg = String(message || '').trim();
    if (!cleanMsg) {
      throw new Error('Program/rutin kaydi icin okunacak mesaj gereklidir.');
    }
    const trig = VALID_TRIGGER_TYPES.includes(triggerType) ? triggerType : 'on_startup_daily';
    let cleanTime = String(time || '').trim();
    if ((trig === 'daily_time' || trig === 'weekly_time') && !/^\d{1,2}:\d{2}$/.test(cleanTime)) {
      throw new Error('Saatli rutinler icin HH:MM formatinda saat gereklidir (or. 09:00).');
    }
    if (cleanTime && /^\d:\d{2}$/.test(cleanTime)) {
      cleanTime = `0${cleanTime}`;
    }

    const cleanDays = Array.isArray(days)
      ? days.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      : [];

    const routine = {
      id: `rtn_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      title: String(title || cleanMsg.slice(0, 36)).trim(),
      message: cleanMsg,
      triggerType: trig,
      time: cleanTime,
      days: cleanDays,
      enabled: true,
      lastTriggeredDate: null,
      createdAt: new Date().toISOString(),
    };
    this.state.routines.push(routine);
    this._save();
    return routine;
  }

  listRoutines() {
    return this.state.routines.map((r) => ({ ...r }));
  }

  toggleRoutine(id, enabled) {
    const target = this.state.routines.find((r) => r.id === id);
    if (!target) return null;
    target.enabled = enabled === undefined ? !target.enabled : Boolean(enabled);
    this._save();
    return { ...target };
  }

  deleteRoutine(idOrTitle) {
    const query = String(idOrTitle || '').trim().toLowerCase();
    const before = this.state.routines.length;
    this.state.routines = this.state.routines.filter(
      (r) => r.id.toLowerCase() !== query && !r.title.toLowerCase().includes(query)
    );
    const removed = before - this.state.routines.length;
    this._save();
    return { removed };
  }

  markRoutineTriggered(id, dateStr) {
    const target = this.state.routines.find((r) => r.id === id);
    if (!target) return null;
    target.lastTriggeredDate = dateStr;
    this._save();
    return { ...target };
  }

  addReminder(message, triggerAtIso) {
    const reminder = {
      id: `rem_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      message: String(message || 'Hatirlatici').trim(),
      triggerAt: triggerAtIso,
      triggered: false,
      createdAt: new Date().toISOString(),
    };
    const reminders = [...this.state.reminders, reminder];
    this._save({ ...this.state, reminders });
    this.state.reminders = reminders;
    return reminder;
  }

  getPendingReminders() {
    return this.state.reminders.filter((r) => !r.triggered);
  }

  cancelReminder(id) {
    const reminders = this.state.reminders.filter(r => r.id !== id || r.triggered);
    this._save({ ...this.state, reminders });
    this.state.reminders = reminders;
  }

  markReminderTriggered(id) {
    const target = this.state.reminders.find((r) => r.id === id);
    if (target) {
      const reminders = this.state.reminders.map(r => r === target ? { ...r, triggered: true } : r);
      this._save({ ...this.state, reminders });
      target.triggered = true;
    }
    return target;
  }

  getSnapshot() {
    return {
      facts: this.listFacts(),
      notes: this.listNotes().slice(0, 15),
      routines: this.listRoutines(),
      pendingReminders: this.getPendingReminders(),
    };
  }
}

module.exports = { MemoryStore, VALID_TRIGGER_TYPES };
