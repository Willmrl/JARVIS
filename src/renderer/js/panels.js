(function () {
  const TRIGGER_LABELS = {
    on_startup_daily: 'Günde ilk açılışta',
    on_every_startup: 'Her açılışta',
    daily_time: 'Her gün saatli',
    weekly_time: 'Haftalık saatli',
  };

  function updateMicroBar(unitEl, fillEl, percent, warn, critical) {
    if (fillEl) {
      const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
      fillEl.style.width = `${clamped}%`;
    }
    if (unitEl) {
      unitEl.classList.toggle('is-critical', Boolean(critical));
      unitEl.classList.toggle('is-warn', Boolean(warn && !critical));
    }
  }

  class HudPanels {
    constructor(handlers = {}) {
      this.handlers = handlers;

      // Inline 2px micro-telemetry bars
      this.tmCpu = document.getElementById('tmCpu');
      this.tmRam = document.getElementById('tmRam');
      this.tmGpu = document.getElementById('tmGpu');
      this.tmBat = document.getElementById('tmBat');
      this.barCpu = document.getElementById('barCpu');
      this.barRam = document.getElementById('barRam');
      this.barGpu = document.getElementById('barGpu');
      this.barBat = document.getElementById('barBat');

      // Preserved telemetry value IDs
      this.valCpu = document.getElementById('valCpu');
      this.valRam = document.getElementById('valRam');
      this.subRam = document.getElementById('subRam');
      this.valGpu = document.getElementById('valGpu');
      this.subGpu = document.getElementById('subGpu');
      this.valBat = document.getElementById('valBat');
      this.subBat = document.getElementById('subBat');

      this.clockEl = document.getElementById('hudClock');
      this.dateEl = document.getElementById('hudDate');
      this.weatherCityEl = document.getElementById('weatherCity');
      this.weatherSumEl = document.getElementById('weatherSummary');
      this.nextRoutineEl = document.getElementById('nextRoutineStrip');

      this.chatLog = document.getElementById('chatLog');
      this.actionLog = document.getElementById('actionLog');
      this.timersBox = document.getElementById('timersBox');
      this.timersList = document.getElementById('timersList');

      this.routinesList = document.getElementById('routinesList');
      this.factsList = document.getElementById('factsList');

      this.actionNodes = new Map();
      this.activeTimers = [];
      this._startClock();
    }

    _startClock() {
      const update = () => {
        const now = new Date();
        if (this.clockEl) {
          this.clockEl.textContent = now.toLocaleTimeString('tr-TR', { hour12: false });
        }
        if (this.dateEl) {
          this.dateEl.textContent = now.toLocaleDateString('tr-TR', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
          });
        }
        this._renderTimers();
      };
      update();
      setInterval(update, 1000);
    }

    updateTelemetry(stats) {
      if (!stats) return;
      const cpu = Number(stats.cpuPercent) || 0;
      updateMicroBar(this.tmCpu, this.barCpu, cpu, cpu > 85, cpu >= 94);
      if (this.valCpu) this.valCpu.textContent = `${cpu}%`;

      const ram = Number(stats.ramPercent) || 0;
      updateMicroBar(this.tmRam, this.barRam, ram, ram > 88, ram >= 95);
      if (this.valRam) this.valRam.textContent = `${ram}%`;
      if (this.subRam) this.subRam.textContent = `${stats.ramUsedGB}/${stats.ramTotalGB}G`;

      const gpuPct = Number(stats.gpu?.utilization) || 0;
      const gpuTemp = Number(stats.gpu?.temperature) || 0;
      updateMicroBar(
        this.tmGpu,
        this.barGpu,
        gpuPct,
        gpuPct > 85 || gpuTemp > 80,
        gpuTemp >= 88
      );
      if (this.valGpu) this.valGpu.textContent = `${gpuPct}%`;
      if (this.subGpu) this.subGpu.textContent = gpuTemp ? `${gpuTemp}°C` : 'RTX';

      const batPct = stats.battery?.percent ?? 100;
      const isCharging = Boolean(stats.battery?.isCharging);
      const hasBattery = stats.battery?.hasBattery !== false;
      updateMicroBar(
        this.tmBat,
        this.barBat,
        batPct,
        hasBattery && !isCharging && batPct <= 20,
        hasBattery && !isCharging && batPct <= 10
      );
      if (this.valBat) this.valBat.textContent = `${batPct}%`;
      if (this.subBat) this.subBat.textContent = isCharging ? 'ŞARJ' : 'PİL';
    }

    updateWeather(wx) {
      if (!wx) return;
      if (this.weatherCityEl) this.weatherCityEl.textContent = wx.city;
      if (this.weatherSumEl) {
        this.weatherSumEl.textContent = `${wx.temperatureC}°C ${wx.condition}`;
      }
    }

    appendChat(role, text) {
      if (!this.chatLog || !text) return;
      const div = document.createElement('div');
      div.className = `chat-msg ${role}`;
      const prefix = role === 'user' ? 'SEN: ' : role === 'jarvis' ? 'J.A.R.V.I.S.: ' : '';
      div.textContent = `${prefix}${text}`;
      this.chatLog.appendChild(div);
      while (this.chatLog.children.length > 70) {
        this.chatLog.removeChild(this.chatLog.firstChild);
      }
      this.chatLog.scrollTop = this.chatLog.scrollHeight;
      this.handlers.onChatActivity?.(role);
    }

    upsertToolEvent(ev) {
      if (!this.actionLog || !ev) return;
      let node = this.actionNodes.get(ev.callId);
      if (!node) {
        node = document.createElement('div');
        node.className = 'action-item';
        this.actionLog.appendChild(node);
        this.actionNodes.set(ev.callId, node);
      }

      const statusLabels = {
        running: 'ÇALIŞIYOR',
        awaiting_confirmation: 'ONAY BEKLİYOR',
        completed: `TAMAM (${ev.durationMs || 0}ms)`,
        incomplete: `EKSİK (${ev.durationMs || 0}ms)`,
        rejected: 'İPTAL',
        error: 'HATA',
      };

      const argPreview = ev.args ? JSON.stringify(ev.args) : '{}';
      node.innerHTML = '';
      const top = document.createElement('div');
      top.className = 'action-top';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'act-name';
      nameSpan.textContent = ev.name;

      const stSpan = document.createElement('span');
      stSpan.className = `act-status ${ev.status}`;
      stSpan.textContent = statusLabels[ev.status] || ev.status;

      top.appendChild(nameSpan);
      top.appendChild(stSpan);

      const argsDiv = document.createElement('div');
      argsDiv.className = 'act-args';
      argsDiv.textContent = argPreview.length > 110 ? `${argPreview.slice(0, 110)}...` : argPreview;

      node.appendChild(top);
      node.appendChild(argsDiv);

      while (this.actionLog.children.length > 40) {
        this.actionLog.removeChild(this.actionLog.firstChild);
      }
      this.actionLog.scrollTop = this.actionLog.scrollHeight;
      this.handlers.onActionActivity?.(ev);
    }

    renderMemory(snapshot) {
      const routines = Array.isArray(snapshot?.routines) ? snapshot.routines : [];
      const facts = Array.isArray(snapshot?.facts) ? snapshot.facts : [];

      if (this.nextRoutineEl) {
        const firstActive = routines.find((r) => r.enabled);
        this.nextRoutineEl.textContent = firstActive
          ? `${firstActive.title} (${TRIGGER_LABELS[firstActive.triggerType] || firstActive.triggerType}${firstActive.time ? ' ' + firstActive.time : ''})`
          : 'Programlı brifing yok';
      }

      if (this.routinesList) {
        this.routinesList.innerHTML = '';
        if (routines.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'mem-empty';
          empty.textContent = 'Henüz kayıtlı günlük/açılış programı yok.';
          this.routinesList.appendChild(empty);
        } else {
          for (const r of routines) {
            const card = document.createElement('div');
            card.className = 'mem-item';

            const top = document.createElement('div');
            top.className = 'mem-item-top';

            const title = document.createElement('span');
            title.className = 'mem-item-title';
            title.textContent = r.title;

            const acts = document.createElement('div');
            acts.className = 'mem-item-actions';

            const btnTest = document.createElement('button');
            btnTest.className = 'ghost-micro-btn';
            btnTest.textContent = 'OKU';
            btnTest.onclick = () => this.handlers.onTestRoutine?.(r.id);

            const btnToggle = document.createElement('button');
            btnToggle.className = 'ghost-micro-btn';
            btnToggle.textContent = r.enabled ? 'AÇIK' : 'KAPALI';
            btnToggle.onclick = () => this.handlers.onToggleRoutine?.(r.id, !r.enabled);

            const btnDel = document.createElement('button');
            btnDel.className = 'ghost-micro-btn danger';
            btnDel.textContent = 'SİL';
            btnDel.onclick = () => this.handlers.onDeleteRoutine?.(r.id);

            acts.append(btnTest, btnToggle, btnDel);
            top.append(title, acts);

            const meta = document.createElement('div');
            meta.className = 'mem-item-meta';
            meta.textContent = `${TRIGGER_LABELS[r.triggerType] || r.triggerType}${r.time ? ' · ' + r.time : ''}${r.enabled ? '' : ' (Devre dışı)'}`;

            const body = document.createElement('div');
            body.className = 'mem-item-body';
            body.textContent = r.message;

            card.append(top, meta, body);
            this.routinesList.appendChild(card);
          }
        }
      }

      if (this.factsList) {
        this.factsList.innerHTML = '';
        if (facts.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'mem-empty';
          empty.textContent = 'Yalnızca siz "bu bilgiyi kaydet" dediğinizde burada saklanır.';
          this.factsList.appendChild(empty);
        } else {
          for (const f of facts) {
            const card = document.createElement('div');
            card.className = 'mem-item';

            const top = document.createElement('div');
            top.className = 'mem-item-top';

            const title = document.createElement('span');
            title.className = 'mem-item-title';
            title.textContent = f.key;

            const btnDel = document.createElement('button');
            btnDel.className = 'ghost-micro-btn danger';
            btnDel.textContent = 'SİL';
            btnDel.onclick = () => this.handlers.onDeleteFact?.(f.key);

            top.append(title, btnDel);

            const body = document.createElement('div');
            body.className = 'mem-item-body';
            body.textContent = f.value;

            card.append(top, body);
            this.factsList.appendChild(card);
          }
        }
      }
    }

    setTimers(list) {
      this.activeTimers = Array.isArray(list) ? list : [];
      this._renderTimers();
    }

    _renderTimers() {
      if (!this.timersBox || !this.timersList) return;
      if (this.activeTimers.length === 0) {
        this.timersBox.classList.add('hidden');
        return;
      }
      this.timersBox.classList.remove('hidden');
      this.timersList.innerHTML = '';
      const now = Date.now();
      for (const t of this.activeTimers) {
        const remSec = Math.max(0, Math.round((new Date(t.endsAt).getTime() - now) / 1000));
        const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
        const ss = String(remSec % 60).padStart(2, '0');
        const row = document.createElement('div');
        row.className = 'timer-pill';
        row.innerHTML = `<span></span><span>${mm}:${ss}</span>`;
        row.firstChild.textContent = t.message;
        this.timersList.appendChild(row);
      }
    }

    clearFeeds() {
      if (this.chatLog) this.chatLog.innerHTML = '';
      if (this.actionLog) this.actionLog.innerHTML = '';
      this.actionNodes.clear();
    }
  }

  window.HudPanels = HudPanels;
})();
