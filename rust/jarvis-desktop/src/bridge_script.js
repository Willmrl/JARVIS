(function () {
  if (window.jarvisAPI) return;

  const pending = new Map();
  const listeners = new Map();
  let nextReqId = 1;

  function postToHost(msg) {
    if (window.ipc && typeof window.ipc.postMessage === 'function') {
      window.ipc.postMessage(JSON.stringify(msg));
    }
  }

  function invoke(channel, args) {
    const id = nextReqId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      postToHost({ kind: 'invoke', id, channel, args: args === undefined ? null : args });
    });
  }

  function send(channel, args) {
    postToHost({ kind: 'send', channel, args: args === undefined ? null : args });
  }

  function subscribe(channel, cb) {
    let set = listeners.get(channel);
    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }
    set.add(cb);
    return () => {
      const s = listeners.get(channel);
      if (s) s.delete(cb);
    };
  }

  window.__jarvisResolve = function (id, ok, data, error) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (ok) entry.resolve(data);
    else entry.reject(new Error(error || 'IPC hatasi'));
  };

  window.__jarvisEmit = function (channel, payload) {
    const set = listeners.get(channel);
    if (!set) return;
    for (const cb of Array.from(set)) {
      try {
        cb(payload);
      } catch (err) {
        console.error('[JARVIS Bridge] listener error:', channel, err);
      }
    }
  };

  subscribe('__host:notify', (p) => {
    try {
      if (typeof Notification !== 'undefined' && p) {
        new Notification(p.title || 'J.A.R.V.I.S.', { body: p.body || '' });
      }
    } catch {}
  });

  window.jarvisAPI = {
    // Window & shell controls
    windowControl: (action) => invoke('window:control', action),
    setMiniMode: (enabled) => invoke('window:mini-mode', enabled),
    openExternal: (url) => invoke('shell:open-external', url),

    // Config, memory & routines
    getConfig: () => invoke('config:get'),
    updateConfig: (patch) => invoke('config:update', patch),
    setApiKey: (key) => invoke('config:set-api-key', key),
    setNvidiaApiKey: (key) => invoke('config:set-nvidia-api-key', key),
    getMemory: () => invoke('memory:get'),
    addFact: (key, value) => invoke('memory:add-fact', { key, value }),
    deleteFact: (key) => invoke('memory:delete-fact', key),
    listRoutines: () => invoke('routines:list'),
    addRoutine: (payload) => invoke('routines:add', payload),
    toggleRoutine: (id, enabled) => invoke('routines:toggle', { id, enabled }),
    deleteRoutine: (id) => invoke('routines:delete', id),
    testRoutine: (id) => invoke('routines:test', id),
    notifyWakeDetected: (info) => invoke('wake:show-hud', info),

    // Telemetry & screen vision
    getTelemetry: () => invoke('system:telemetry'),
    getWeather: (city) => invoke('system:weather', city),
    captureScreenFrame: (opts) => invoke('screen:capture', opts || {}),
    testEdgeTts: (text) => invoke('tts:test', text),

    // Live mode (Gemini 4 Live)
    liveConnect: () => invoke('live:connect'),
    liveDisconnect: () => invoke('live:disconnect'),
    liveSendAudio: (base64Pcm16k) => send('live:audio-in', base64Pcm16k),
    liveSendAudioEnd: () => send('live:audio-end'),
    liveSendScreen: (base64Jpeg) => send('live:screen-in', base64Jpeg),
    liveSendText: (text) => invoke('live:text', text),

    // Classic mode (Gemini 3.5 Flash Lite + Edge-TTS)
    classicSendTurn: (payload) => invoke('classic:turn', payload),

    // Tool confirmation & autonomous abort
    resolveConfirmation: (requestId, approved) =>
      invoke('tools:confirm-resolve', { requestId, approved }),
    abortAutonomous: () => invoke('autonomous:abort'),
    sendCameraCaptureResult: (payload) => send('camera:capture-response', payload),

    // Event listeners
    onLiveStatus: (cb) => subscribe('live:status', cb),
    onLiveAudioOut: (cb) => subscribe('live:audio-out', cb),
    onLiveInterrupted: (cb) => subscribe('live:interrupted', cb),
    onLiveInputTranscript: (cb) => subscribe('live:input-transcript', cb),
    onLiveOutputTranscript: (cb) => subscribe('live:output-transcript', cb),
    onLiveTurnComplete: (cb) => subscribe('live:turn-complete', cb),
    onLiveOfflineResult: (cb) => subscribe('live:offline-result', cb),
    onToolEvent: (cb) => subscribe('tools:event', cb),
    onConfirmRequest: (cb) => subscribe('tools:confirm-request', cb),
    onConfirmResolved: (cb) => subscribe('tools:confirm-resolved', cb),
    onTimersUpdated: (cb) => subscribe('tools:timers-updated', cb),
    onTimerFired: (cb) => subscribe('tools:timer-fired', cb),
    onPersonaChanged: (cb) => subscribe('config:persona-changed', cb),
    onMemoryUpdated: (cb) => subscribe('memory:updated', cb),
    onRoutineFired: (cb) => subscribe('routine:fired', cb),
    onLiveInteractionStatus: (cb) => subscribe('live:interaction-status', cb),
    onAutonomousStatus: (cb) => subscribe('autonomous:status', cb),
    onAutonomousStep: (cb) => subscribe('autonomous:step', cb),
    onTelemetry: (cb) => subscribe('system:telemetry-update', cb),
    onWakeDetected: (cb) => subscribe('wake:detected', cb),
    onWakeStatus: (cb) => subscribe('wake:status', cb),
    onToggleListeningShortcut: (cb) => subscribe('shortcut:toggle-listen', cb),
    onToggleMicMuteShortcut: (cb) => subscribe('shortcut:toggle-mic-mute', cb),
    onMiniModeChanged: (cb) => subscribe('window:mini-mode-changed', cb),
    onCameraCaptureRequest: (cb) => subscribe('camera:capture-request', cb),
  };

  // Native frameless window drag for -webkit-app-region: drag areas (.av-topbar & .mini-widget)
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('button, input, select, textarea, a, label, .win-controls, .mini-controls, .av-telemetry, .av-btn')) {
      return;
    }
    if (target.closest('.av-topbar, .mini-widget')) {
      send('window:start-drag', null);
    }
  });

  // Forward uncaught runtime errors to Rust host for diagnostics / smoke test
  window.addEventListener('error', (ev) => {
    send('__smoke:error', ev.message || String(ev.error || 'Window error'));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    send('__smoke:error', String(ev.reason?.message || ev.reason || 'Unhandled rejection'));
  });

  window.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
      send('__lifecycle:dom-ready', {
        title: document.title,
        theme: document.documentElement.getAttribute('data-theme'),
        hasCanvas: Boolean(document.getElementById('arcReactorCanvas')),
      });
    }, 50);
  });
})();
