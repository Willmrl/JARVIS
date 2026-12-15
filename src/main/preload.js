const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('jarvisAPI', {
  // Window & shell controls
  windowControl: (action) => ipcRenderer.invoke('window:control', action),
  setMiniMode: (enabled) => ipcRenderer.invoke('window:mini-mode', enabled),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),

  // Config, memory & routines
  getConfig: () => ipcRenderer.invoke('config:get'),
  updateConfig: (patch) => ipcRenderer.invoke('config:update', patch),
  setApiKey: (key) => ipcRenderer.invoke('config:set-api-key', key),
  setNvidiaApiKey: (key) => ipcRenderer.invoke('config:set-nvidia-api-key', key),
  getMemory: () => ipcRenderer.invoke('memory:get'),
  addFact: (key, value) => ipcRenderer.invoke('memory:add-fact', { key, value }),
  deleteFact: (key) => ipcRenderer.invoke('memory:delete-fact', key),
  listRoutines: () => ipcRenderer.invoke('routines:list'),
  addRoutine: (payload) => ipcRenderer.invoke('routines:add', payload),
  toggleRoutine: (id, enabled) => ipcRenderer.invoke('routines:toggle', { id, enabled }),
  deleteRoutine: (id) => ipcRenderer.invoke('routines:delete', id),
  testRoutine: (id) => ipcRenderer.invoke('routines:test', id),
  notifyWakeDetected: (info) => ipcRenderer.invoke('wake:show-hud', info),

  // Telemetry & screen vision
  getTelemetry: () => ipcRenderer.invoke('system:telemetry'),
  getWeather: (city) => ipcRenderer.invoke('system:weather', city),
  captureScreenFrame: (opts) => ipcRenderer.invoke('screen:capture', opts),
  testEdgeTts: (text) => ipcRenderer.invoke('tts:test', text),

  // Live mode (Gemini 3.8 Live)
  liveConnect: () => ipcRenderer.invoke('live:connect'),
  liveDisconnect: () => ipcRenderer.invoke('live:disconnect'),
  liveSendAudio: (base64Pcm16k) => ipcRenderer.send('live:audio-in', base64Pcm16k),
  liveSendAudioEnd: () => ipcRenderer.send('live:audio-end'),
  liveSendScreen: (base64Jpeg) => ipcRenderer.send('live:screen-in', base64Jpeg),
  liveSendText: (text) => ipcRenderer.invoke('live:text', text),

  // Classic mode (Gemini 2.5 Flash + Edge-TTS)
  classicSendTurn: (payload) => ipcRenderer.invoke('classic:turn', payload),

  // Tool confirmation & autonomous abort
  resolveConfirmation: (requestId, approved) =>
    ipcRenderer.invoke('tools:confirm-resolve', { requestId, approved }),
  abortAutonomous: () => ipcRenderer.invoke('autonomous:abort'),
  sendCameraCaptureResult: (payload) => ipcRenderer.send('camera:capture-response', payload),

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
});
