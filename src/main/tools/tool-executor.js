const { EventEmitter } = require('events');
const { TIER2_TOOLS, ALWAYS_CONFIRM_TOOLS } = require('./tool-declarations');
const winControl = require('./windows-control');
const telemetry = require('./system-telemetry');
const screenVision = require('./screen-vision');
const cameraVision = require('./camera-vision');
const filesAndWeb = require('./files-and-web');
const { GuiController } = require('./gui-controller');
const { AutonomousScreenAgent } = require('../ai/autonomous-agent');
const { NvidiaNimClient } = require('../ai/nvidia-nim-client');
const { ComputerUseBroker } = require('../ai/computer-use-broker');

class ToolExecutor extends EventEmitter {
  /**
   * Executes JARVIS tool calls and enforces the Tier-2 Smart Approval Gate.
   * @param {object} deps
   */
  constructor(deps = {}) {
    super();
    this.configStore = deps.configStore;
    this.memoryStore = deps.memoryStore;
    this.shell = deps.shell || null;
    this.clipboard = deps.clipboard || null;
    this.onTimerFired = deps.onTimerFired || (() => {});
    this.onPersonaChanged = deps.onPersonaChanged || (() => {});
    this.onControlModeChanged = deps.onControlModeChanged || (() => {});
    this.beforeScreenCapture = deps.beforeScreenCapture || null;
    this.afterScreenCapture = deps.afterScreenCapture || null;
    this.beforePointerAction = deps.beforePointerAction || null;
    this.captureCameraFrame = deps.captureCameraFrame || null;
    this.adapters = deps.adapters || {};

    this.guiController = deps.guiController || new GuiController();
    this.nvidiaClient = deps.nvidiaClient || new NvidiaNimClient({ configStore: this.configStore });
    this.autonomousAgent =
      deps.autonomousAgent ||
      new AutonomousScreenAgent({
        configStore: this.configStore,
        guiController: this.guiController,
        nvidiaClient: this.nvidiaClient,
        captureScreen: this.adapters.captureScreenJpeg || screenVision.captureScreenJpeg,
        manageWindow: this.adapters.manageWindow || winControl.manageWindow,
        openApplication: this.adapters.openApplication || winControl.openApplication,
        beforeScreenCapture: this.beforeScreenCapture,
        afterScreenCapture: this.afterScreenCapture,
        beforePointerAction: this.beforePointerAction,
        openUrl:
          this.adapters.openExternalUrl ||
          ((url) => {
            if (!this.shell) {
              return winControl.runPS(`Start-Process '${String(url || '').replace(/'/g, "''")}'`).then(() => ({
                opened: true,
                url,
              }));
            }
            return filesAndWeb.openExternalUrl(url, this.shell);
          }),
      });
    this.computerUseBroker = deps.computerUseBroker || new ComputerUseBroker({ toolExecutor: this });

    this.pendingConfirmations = new Map();
    this.activeTimers = new Map();
  }

  _describeTier2(name, args) {
    if (name === 'run_powershell_command') {
      return {
        title: 'PowerShell Komutu Calistirma Onayi',
        detail: args.reason || 'Sistem komutu calistirilacak.',
        preview: args.command || '',
      };
    }
    if (name === 'delete_file') {
      return {
        title: 'Dosya Silme Onayi (Geri Donusum Kutusu)',
        detail: 'Belirtilen oge Geri Donusum Kutusuna tasinacak.',
        preview: args.path || '',
      };
    }
    if (name === 'close_application') {
      return {
        title: 'Uygulama Kapatma Onayi',
        detail: 'Calisan surec sonlandirilacak.',
        preview: args.process_name || '',
      };
    }
    if (name === 'system_power') {
      const labels = {
        lock: 'Oturumu Kilitle',
        sleep: 'Uyku Modu',
        restart: 'Bilgisayari Yeniden Baslat',
        shutdown: 'Bilgisayari Kapat',
      };
      return {
        title: 'Sistem Guc Islemi Onayi',
        detail: labels[args.action] || args.action,
        preview: `system_power(${args.action})`,
      };
    }
    if (name === 'gui_mouse_action') {
      return {
        title: 'Fare Kontrolu Onayi',
        detail: `Fare eylemi: ${args.action}`,
        preview: JSON.stringify(args),
      };
    }
    if (name === 'gui_keyboard_action') {
      return {
        title: 'Klavye Kontrolu Onayi',
        detail: `Klavye eylemi: ${args.action}`,
        preview: args.text || (args.keys ? args.keys.join('+') : ''),
      };
    }
    if (name === 'autonomous_screen_task') {
      return {
        title: 'Otonom Ekran Gorevi Onayi',
        detail: 'JARVIS ekrani gorup fare/klavye ile adim adim gorev yurutecek.',
        preview: args.goal || '',
      };
    }
    if (name === 'capture_and_analyze_camera') {
      return {
        title: 'Kamera Erisim Onayi (Tek Kare Analiz)',
        detail: 'JARVIS yalnizca tek bir fotograf karesi almak icin kameranizi kisa sureligine acacak, ardindan kamerayi derhal kapatip gordugunu analiz edecektir.',
        preview: args.question || 'Kameraya gosterilen nesne / goruntu analizi',
      };
    }
    return {
      title: 'Kritik Islem Onayi',
      detail: `${name} calistirilacak.`,
      preview: JSON.stringify(args),
    };
  }

  async _requestConfirmation(name, args) {
    const requestId = `confirm_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const info = this._describeTier2(name, args);

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingConfirmations.has(requestId)) {
          this.pendingConfirmations.delete(requestId);
          this.emit('confirm-resolved', { requestId, approved: false, timedOut: true });
          resolve(false);
        }
      }, 60000);

      this.pendingConfirmations.set(requestId, {
        requestId,
        name,
        args,
        resolve: (approved) => {
          clearTimeout(timer);
          this.pendingConfirmations.delete(requestId);
          this.emit('confirm-resolved', { requestId, approved });
          resolve(approved);
        },
      });

      this.emit('confirm-request', {
        requestId,
        toolName: name,
        args,
        ...info,
      });
    });
  }

  resolveConfirmation(requestId, approved) {
    const entry = this.pendingConfirmations.get(requestId);
    if (!entry) return false;
    entry.resolve(Boolean(approved));
    return true;
  }

  cancelPendingConfirmations(toolName = null) {
    let cancelled = 0;
    for (const entry of Array.from(this.pendingConfirmations.values())) {
      if (!toolName || entry.name === toolName) {
        entry.resolve(false);
        cancelled += 1;
      }
    }
    return cancelled;
  }

  /**
   * Allows user to say "onayla" / "iptal" by voice while a Tier-2 modal is active.
   */
  tryVoiceConfirmation(transcript) {
    if (this.pendingConfirmations.size === 0) return null;
    const text = String(transcript || '')
      .toLowerCase()
      .replace(/ı/g, 'i')
      .trim();
    if (!text) return null;

    const latest = Array.from(this.pendingConfirmations.values()).pop();
    if (!latest) return null;

    if (/\b(onayla|onayliyorum|evet|devam et|yapabilirsin|olur)\b/.test(text)) {
      latest.resolve(true);
      return { requestId: latest.requestId, approved: true };
    }
    if (/\b(iptal|hayir|vazgec|yapma|reddet)\b/.test(text)) {
      latest.resolve(false);
      return { requestId: latest.requestId, approved: false };
    }
    return null;
  }

  restoreTimers() {
    for (const reminder of this.memoryStore.getPendingReminders()) {
      if (this.activeTimers.has(reminder.id) || !Number.isFinite(Date.parse(reminder.triggerAt))) continue;
      this._armTimer(reminder.id, reminder.message, reminder.triggerAt);
    }
    this.emit('timers-updated', this.getActiveTimers());
  }

  _armTimer(id, message, endsAt) {
    const deadline = Date.parse(endsAt);
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const tick = () => {
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        // Recheck wall time after Windows sleep and avoid setTimeout overflow.
        timer.handle = setTimeout(tick, Math.min(remaining, 10000));
        timer.handle.unref();
        return;
      }
      try {
        this.memoryStore?.markReminderTriggered(id);
      } catch {
        timer.handle = setTimeout(tick, 5000);
        return;
      }
      this.activeTimers.delete(id);
      this.emit('timers-updated', this.getActiveTimers());
      Promise.resolve(this.onTimerFired({ id, message, seconds })).catch(console.error);
    };
    const timer = { id, message, endsAt, handle: setTimeout(tick, 0) };
    this.activeTimers.set(id, timer);
  }

  getActiveTimers() {
    return Array.from(this.activeTimers.values()).map((t) => ({
      id: t.id,
      message: t.message,
      endsAt: t.endsAt,
    }));
  }

  async execute(name, args = {}) {
    const callId = `tool_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const startedAt = Date.now();
    this.emit('tool-event', { callId, name, args, status: 'running' });

    try {
      const cfg = this.configStore
        ? this.configStore.getConfig()
        : { controlMode: 'full_autonomous', confirmTier2: false, protectPowerInAutonomous: false };
      const isFullAuto = cfg.controlMode === 'full_autonomous';
      const riskyCommand = name === 'run_powershell_command' &&
        /\b(remove-item|remove-itemproperty|clear-content|clear-disk|format-volume|format|diskpart|reg(?:\.exe)?\s+delete|invoke-expression|iex|stop-computer|restart-computer|shutdown|del|erase|rd|rmdir|rm|ri|sc(?:\.exe)?\s+delete)\b|-(?:enc|encodedcommand)\b/i.test(
          String(args.command || '').replace(/[\x60'"]/g, '')
        );
      const needsConfirm = riskyCommand || ALWAYS_CONFIRM_TOOLS.has(name)
        ? true
        : isFullAuto
          ? name === 'system_power' && Boolean(cfg.protectPowerInAutonomous)
          : TIER2_TOOLS.has(name) && cfg.confirmTier2 !== false;

      if (needsConfirm) {
        this.emit('tool-event', { callId, name, args, status: 'awaiting_confirmation' });
        const approved = await this._requestConfirmation(name, args);
        if (!approved) {
          const rejectedResult = {
            cancelled: true,
            message: 'Islem kullanici tarafindan iptal edildi veya onay zaman asimina ugradi.',
          };
          this.emit('tool-event', {
            callId,
            name,
            args,
            status: 'rejected',
            durationMs: Date.now() - startedAt,
            result: rejectedResult,
          });
          return rejectedResult;
        }
      }

      const result = await this._dispatch(name, args);
      const isIncomplete =
        result &&
        typeof result === 'object' &&
        (result.completed === false || result.verified === false || result.aborted === true);
      this.emit('tool-event', {
        callId,
        name,
        args,
        status: isIncomplete ? 'incomplete' : 'completed',
        durationMs: Date.now() - startedAt,
        result,
      });
      return result;
    } catch (err) {
      const errRes = { error: err.message || String(err) };
      this.emit('tool-event', {
        callId,
        name,
        args,
        status: 'error',
        durationMs: Date.now() - startedAt,
        result: errRes,
      });
      return errRes;
    }
  }

  async _dispatch(name, args) {
    const a = { ...winControl, ...telemetry, ...screenVision, ...cameraVision, ...filesAndWeb, ...this.adapters };
    const cfg = this.configStore ? this.configStore.getConfig() : {};
    const dataDir = this.configStore ? this.configStore.dataDir : undefined;

    switch (name) {
      case 'open_application':
        return a.openApplication(args.app_name);

      case 'open_url':
        return a.openExternalUrl(args.url, this.shell);

      case 'play_youtube':
        return a.playYoutube(args.query, this.shell);

      case 'search_web':
        return a.searchWeb(args.query, Boolean(args.open_in_browser), this.shell);

      case 'get_weather':
        return a.getWeather(args.city || cfg.city || 'Istanbul');

      case 'control_volume':
        if (!this.adapters.controlVolume && this.guiController && typeof this.guiController.controlVolume === 'function') {
          return this.guiController
            .controlVolume(args.action, args.level)
            .catch(() => a.controlVolume(args.action, args.level));
        }
        return a.controlVolume(args.action, args.level);

      case 'control_media':
        if (!this.adapters.controlMedia && this.guiController && typeof this.guiController.controlMedia === 'function') {
          return this.guiController
            .controlMedia(args.action)
            .catch(() => a.controlMedia(args.action));
        }
        return a.controlMedia(args.action);

      case 'control_brightness':
        return a.controlBrightness(args.level);

      case 'manage_window':
        if (!this.adapters.manageWindow && this.guiController && typeof this.guiController.manageWindow === 'function') {
          return this.guiController
            .manageWindow(args.action, args.title_query)
            .catch(() => a.manageWindow(args.action, args.title_query));
        }
        return a.manageWindow(args.action, args.title_query);

      case 'capture_and_analyze_camera': {
        const captureFn = this.adapters.captureCameraFrame || this.captureCameraFrame;
        if (typeof captureFn !== 'function') {
          throw new Error('Kamera yakalama arayuzu bu ortamda kullanilamiyor.');
        }
        const frame = await captureFn();
        if (!frame || !frame.base64) {
          throw new Error('Kameradan goruntu alinamadi.');
        }
        return a.analyzeCameraFrame({
          apiKey: this.configStore ? this.configStore.getApiKey() : '',
          model: cfg.classicModel || 'gemini-3.5-flash-lite',
          question: args.question,
          imageBase64: frame.base64,
          mimeType: frame.mimeType || 'image/jpeg',
          width: frame.width || 0,
          height: frame.height || 0,
        });
      }

      case 'capture_and_analyze_screen': {
        const hasRegion =
          args.region_x !== undefined &&
          args.region_x !== null &&
          args.region_y !== undefined &&
          args.region_y !== null &&
          Number.isFinite(Number(args.region_x)) &&
          Number.isFinite(Number(args.region_y));
        const region = hasRegion
          ? {
              x: Number(args.region_x),
              y: Number(args.region_y),
              boxWidth: Number(args.region_size) || 400,
              boxHeight: Number(args.region_size) || 400,
            }
          : null;
        return a.captureAndAnalyzeScreen({
          apiKey: this.configStore ? this.configStore.getApiKey() : '',
          model: cfg.classicModel || 'gemini-3.5-flash-lite',
          question: args.question,
          region,
          guiController: this.guiController,
          beforeCapture: this.beforeScreenCapture,
          afterCapture: this.afterScreenCapture,
        });
      }

      case 'get_system_stats':
        return a.getSystemStats({ detailed: Boolean(args.detailed) });

      case 'clipboard_action': {
        if (!this.clipboard) throw new Error('Pano erisimi hazir degil.');
        if (args.action === 'read') return { text: this.clipboard.readText() || '' };
        if (args.action === 'write') {
          this.clipboard.writeText(String(args.text || ''));
          return { copied: true, length: String(args.text || '').length };
        }
        throw new Error(`Gecersiz pano eylemi: ${args.action}`);
      }

      case 'file_manager':
        return a.fileManager(
          { action: args.action, targetPath: args.path, content: args.content, query: args.query },
          dataDir
        );

      case 'set_timer_or_reminder': {
        const seconds = Math.max(1, Math.round(Number(args.seconds || 60)));
        const message = String(args.message || 'Zamanlayici doldu').trim();
        const endsAt = new Date(Date.now() + seconds * 1000).toISOString();
        const id = this.memoryStore?.addReminder(message, endsAt).id || require('crypto').randomUUID();
        this._armTimer(id, message, endsAt);
        this.emit('timers-updated', this.getActiveTimers());
        return { scheduled: true, id, seconds, message, endsAt };
      }

      case 'list_timers':
        return { timers: this.getActiveTimers() };

      case 'cancel_timer': {
        const timer = this.activeTimers.get(args.id);
        if (!timer) return { cancelled: false };
        this.memoryStore?.cancelReminder(timer.id);
        clearTimeout(timer.handle);
        this.activeTimers.delete(timer.id);
        this.emit('timers-updated', this.getActiveTimers());
        return { cancelled: true, id: timer.id };
      }

      case 'memory_action': {
        if (!this.memoryStore) throw new Error('Hafiza deposu bagli degil.');
        if (args.action === 'remember') {
          const saved = this.memoryStore.rememberFact(args.key, args.value);
          this.emit('memory-updated', this.memoryStore.getSnapshot());
          return { saved };
        }
        if (args.action === 'forget') {
          const res = this.memoryStore.forgetFact(args.key);
          this.emit('memory-updated', this.memoryStore.getSnapshot());
          return res;
        }
        if (args.action === 'add_note') {
          const note = this.memoryStore.addNote(args.key || 'Not', args.value || '');
          this.emit('memory-updated', this.memoryStore.getSnapshot());
          return { note };
        }
        if (args.action === 'list') {
          return this.memoryStore.getSnapshot();
        }
        throw new Error(`Gecersiz hafiza eylemi: ${args.action}`);
      }

      case 'routine_action': {
        if (!this.memoryStore) throw new Error('Hafiza deposu bagli degil.');
        if (args.action === 'add') {
          const routine = this.memoryStore.addRoutine({
            title: args.title,
            message: args.message,
            triggerType: args.trigger_type || 'on_startup_daily',
            time: args.time || '',
            days: args.days || [],
          });
          this.emit('memory-updated', this.memoryStore.getSnapshot());
          return { added: true, routine };
        }
        if (args.action === 'list') {
          return { routines: this.memoryStore.listRoutines() };
        }
        if (args.action === 'delete') {
          const res = this.memoryStore.deleteRoutine(args.id || args.title);
          this.emit('memory-updated', this.memoryStore.getSnapshot());
          return res;
        }
        if (args.action === 'toggle') {
          const updated = this.memoryStore.toggleRoutine(args.id, args.enabled);
          this.emit('memory-updated', this.memoryStore.getSnapshot());
          return { updated };
        }
        throw new Error(`Gecersiz program/rutin eylemi: ${args.action}`);
      }

      case 'switch_persona': {
        const mode = args.mode === 'casual_turkish' ? 'casual_turkish' : 'classic_jarvis';
        if (this.configStore) {
          this.configStore.updateConfig({ persona: mode });
        }
        this.onPersonaChanged(mode);
        return { switched: true, persona: mode };
      }

      case 'switch_control_mode': {
        const mode = args.mode === 'smart_confirm' ? 'smart_confirm' : 'full_autonomous';
        if (this.configStore) {
          this.configStore.updateConfig({ controlMode: mode });
        }
        this.onControlModeChanged(mode);
        return { switched: true, controlMode: mode };
      }

      case 'gui_mouse_action': {
        const act = String(args.action || '').toLowerCase();
        const dodgeIfTargeted = async (tx, ty) => {
          if (
            typeof this.beforePointerAction === 'function' &&
            tx !== undefined &&
            tx !== null &&
            ty !== undefined &&
            ty !== null &&
            Number.isFinite(Number(tx)) &&
            Number.isFinite(Number(ty))
          ) {
            await this.beforePointerAction({ x: Number(tx), y: Number(ty), action: act }).catch(() => {});
          }
        };
        if (act === 'get_position') return this.guiController.getCursorPosition();
        if (act === 'move') {
          await dodgeIfTargeted(args.x, args.y);
          return this.guiController.mouseMove(args.x, args.y, true);
        }
        if (act === 'click') {
          await dodgeIfTargeted(args.x, args.y);
          return this.guiController.mouseClick(args.x, args.y, {
            button: args.button || 'left',
            clicks: 1,
          });
        }
        if (act === 'double_click') {
          await dodgeIfTargeted(args.x, args.y);
          return this.guiController.mouseClick(args.x, args.y, { button: 'left', clicks: 2 });
        }
        if (act === 'right_click') {
          await dodgeIfTargeted(args.x, args.y);
          return this.guiController.mouseClick(args.x, args.y, { button: 'right', clicks: 1 });
        }
        if (act === 'click_and_type') {
          await dodgeIfTargeted(args.x, args.y);
          if (typeof this.guiController.clickAndType === 'function') {
            return this.guiController.clickAndType(args.x, args.y, args.text || '', {
              pressEnter: Boolean(args.press_enter),
              clearFirst: Boolean(args.clear_first),
              useClipboard: Boolean(args.use_clipboard),
              clicks: 1,
            });
          }
          await this.guiController.mouseClick(args.x, args.y, { button: 'left', clicks: 1 });
          return this.guiController.keyboardType(args.text || '', {
            pressEnter: Boolean(args.press_enter),
            clearFirst: Boolean(args.clear_first),
            useClipboard: Boolean(args.use_clipboard),
          });
        }
        if (act === 'drag') {
          await dodgeIfTargeted(args.x, args.y);
          return this.guiController.mouseDrag(args.x, args.y, args.to_x, args.to_y);
        }
        if (act === 'scroll') {
          await dodgeIfTargeted(args.x, args.y);
          return this.guiController.mouseScroll(args.scroll_delta ?? -3, args.x, args.y);
        }
        throw new Error(`Desteklenmeyen fare eylemi: ${args.action}`);
      }

      case 'gui_keyboard_action': {
        const act = String(args.action || '').toLowerCase();
        if (act === 'type') {
          return this.guiController.keyboardType(args.text || '', {
            pressEnter: Boolean(args.press_enter),
            clearFirst: Boolean(args.clear_first),
            useClipboard: Boolean(args.use_clipboard),
          });
        }
        if (act === 'shortcut') {
          return this.guiController.keyboardShortcut(args.keys || []);
        }
        throw new Error(`Desteklenmeyen klavye eylemi: ${args.action}`);
      }

      case 'autonomous_screen_task':
        return this.autonomousAgent.runTask({
          goal: args.goal,
          maxSteps: args.max_steps,
        });

      case 'run_powershell_command':
        return a.runPowershellCommand(args.command);

      case 'delete_file': {
        const safePath = a.resolveSafePath(args.path, dataDir);
        return a.deleteToRecycleBin(safePath);
      }

      case 'close_application':
        return a.closeApplication(args.process_name);

      case 'system_power':
        return a.systemPower(args.action);

      default:
        throw new Error(`Bilinmeyen arac: ${name}`);
    }
  }

  abortAutonomousTask(reason) {
    if (this.computerUseBroker && typeof this.computerUseBroker.abortActive === 'function') {
      return this.computerUseBroker.abortActive(reason);
    }
    return this.autonomousAgent ? this.autonomousAgent.abort(reason) : false;
  }

  dispose() {
    for (const t of this.activeTimers.values()) {
      clearTimeout(t.handle);
    }
    this.activeTimers.clear();
    if (this.autonomousAgent && this.autonomousAgent.isRunning) {
      this.autonomousAgent.abort('Uygulama kapatiliyor');
    }
    if (this.guiController) {
      this.guiController.dispose();
    }
  }
}

module.exports = { ToolExecutor };
