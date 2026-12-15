const { EventEmitter } = require('events');

function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getLocalTimeKey(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

class RoutineScheduler extends EventEmitter {
  /**
   * Executes user-saved startup and scheduled briefings without spending AI tokens.
   */
  constructor({ memoryStore, nowFn = () => new Date() }) {
    super();
    this.memoryStore = memoryStore;
    this.nowFn = nowFn;
    this._timer = null;
  }

  checkStartupRoutines() {
    const now = this.nowFn();
    const today = getLocalDateKey(now);
    const routines = this.memoryStore.listRoutines();
    const fired = [];

    for (const r of routines) {
      if (!r.enabled) continue;
      if (r.triggerType === 'on_every_startup') {
        this.memoryStore.markRoutineTriggered(r.id, today);
        fired.push(r);
        this.emit('routine-fired', r);
      } else if (r.triggerType === 'on_startup_daily' && r.lastTriggeredDate !== today) {
        this.memoryStore.markRoutineTriggered(r.id, today);
        fired.push(r);
        this.emit('routine-fired', r);
      }
    }
    return fired;
  }

  checkClockRoutines() {
    const now = this.nowFn();
    const fired = [];
    for (const r of this.memoryStore.listRoutines()) {
      if (!r.enabled || !['daily_time', 'weekly_time'].includes(r.triggerType)) continue;
      if (!/^\d{2}:\d{2}$/.test(r.time)) continue;
      const [hours, minutes] = r.time.split(':').map(Number);
      const due = new Date(now);
      due.setHours(hours, minutes, 0, 0);
      if (due > now) due.setDate(due.getDate() - 1);
      const dateKey = getLocalDateKey(due);
      if (now - due > 600000 || r.lastTriggeredDate === dateKey) continue;
      if (r.triggerType === 'weekly_time' && r.days?.length && !r.days.includes(due.getDay())) continue;
      this.memoryStore.markRoutineTriggered(r.id, dateKey);
      fired.push(r);
      this.emit('routine-fired', r);
    }
    return fired;
  }

  triggerNow(id) {
    const target = this.memoryStore.listRoutines().find((r) => r.id === id);
    if (!target) return null;
    this.emit('routine-fired', target);
    return target;
  }

  start() {
    if (this._timer) return;
    this.checkClockRoutines();
    this._timer = setInterval(() => {
      try {
        this.checkClockRoutines();
      } catch {}
    }, 25000);
    if (this._timer.unref) this._timer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

module.exports = {
  RoutineScheduler,
  getLocalDateKey,
  getLocalTimeKey,
};
