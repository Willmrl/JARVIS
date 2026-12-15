(function () {
  const api = window.jarvisAPI;
  const audio = new window.JarvisAudioEngine();

  // Smart Expandable Intelligence Drawer State
  const cockpitMain = document.querySelector('.cockpit-main');
  const intelDrawerShell = document.getElementById('intelDrawerShell');
  const intelDrawerPanel = document.getElementById('intelDrawerPanel');
  const drawerTitle = document.getElementById('drawerTitle');
  const btnPinDrawer = document.getElementById('btnPinDrawer');
  const btnCloseDrawer = document.getElementById('btnCloseDrawer');
  const btnClearFeed = document.getElementById('btnClearFeed');
  const dotChat = document.getElementById('dotChat');
  const dotActions = document.getElementById('dotActions');
  const cameraPrivacyBadge = document.getElementById('cameraPrivacyBadge');

  const DRAWER_TITLES = {
    chat: 'SOHBET AKIŞI',
    actions: 'AKSİYON TERMİNALİ',
    memory: 'HAFIZA & RUTİNLER',
    controls: 'ÇEKİRDEK KONTROLÜ',
  };

  let drawerOpen = false;
  let drawerPinned = false;
  let activeDrawerTab = 'chat';

  function setDrawerTab(tab, openDrawer = true) {
    const valid = ['chat', 'actions', 'memory', 'controls'].includes(tab) ? tab : 'chat';
    activeDrawerTab = valid;

    document.querySelectorAll('.rail-btn.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === valid);
    });
    document.getElementById('tabChat')?.classList.toggle('active', valid === 'chat');
    document.getElementById('tabActions')?.classList.toggle('active', valid === 'actions');
    document.getElementById('tabMemory')?.classList.toggle('active', valid === 'memory');
    document.getElementById('tabControls')?.classList.toggle('active', valid === 'controls');

    if (drawerTitle) drawerTitle.textContent = DRAWER_TITLES[valid] || 'İSTİHBARAT';
    if (btnClearFeed) {
      btnClearFeed.classList.toggle('hidden', valid !== 'chat' && valid !== 'actions');
    }

    if (openDrawer) {
      drawerOpen = true;
      intelDrawerShell?.classList.add('is-open');
      cockpitMain?.classList.add('drawer-open');
      intelDrawerPanel?.setAttribute('aria-hidden', 'false');
    }

    if (drawerOpen) {
      if (valid === 'chat') dotChat?.classList.remove('unread');
      if (valid === 'actions') dotActions?.classList.remove('unread');
    }
  }

  function closeDrawer() {
    drawerOpen = false;
    drawerPinned = false;
    intelDrawerShell?.classList.remove('is-open');
    cockpitMain?.classList.remove('drawer-open');
    intelDrawerPanel?.setAttribute('aria-hidden', 'true');
    btnPinDrawer?.setAttribute('aria-pressed', 'false');
    btnPinDrawer?.classList.remove('is-active');
  }

  function handleAutoDrawerOpen(targetTab) {
    if (drawerPinned && drawerOpen && activeDrawerTab !== targetTab) {
      if (targetTab === 'chat') dotChat?.classList.add('unread');
      if (targetTab === 'actions') dotActions?.classList.add('unread');
      return;
    }
    setDrawerTab(targetTab, true);
  }

  const panels = new window.HudPanels({
    onTestRoutine: (id) => api.testRoutine(id),
    onToggleRoutine: (id, enabled) => api.toggleRoutine(id, enabled),
    onDeleteRoutine: (id) => api.deleteRoutine(id),
    onDeleteFact: (key) => api.deleteFact(key),
    onChatActivity: () => handleAutoDrawerOpen('chat'),
    onActionActivity: (ev) => {
      if (ev?.status === 'running' || ev?.status === 'awaiting_confirmation') {
        handleAutoDrawerOpen('actions');
      } else if (!drawerOpen || activeDrawerTab !== 'actions') {
        dotActions?.classList.add('unread');
      }
    },
  });

  const mainReactor = new window.ArcReactorRenderer(
    document.getElementById('arcReactorCanvas'),
    audio
  );
  const miniReactor = new window.ArcReactorRenderer(
    document.getElementById('miniReactorCanvas'),
    audio
  );
  mainReactor.start();
  miniReactor.setPaused(true);
  miniReactor.start();

  let configState = null;
  let pendingThemeSelection = 'titanium';
  let liveSessionActive = false;
  let classicRecording = false;
  let isMicMuted = false;
  let isAutonomousRunning = false;
  let screenVisionTimer = null;
  let standbyTimer = null;
  let pendingConfirmId = null;
  let lastLiveInputAdded = '';
  let lastLiveOutputAdded = '';
  let isRecordingHotkey = false;
  let wakeTriggerInFlight = false;

  // DOM refs
  const connDot = document.getElementById('connDot');
  const coreStateDot = document.getElementById('coreStateDot');
  const activeModelBadge = document.getElementById('activeModelBadge');
  const activePersonaBadge = document.getElementById('activePersonaBadge');
  const activeControlBadge = document.getElementById('activeControlBadge');
  const wakeBadge = document.getElementById('wakeBadge');
  const coreStateText = document.getElementById('coreStateText');
  const coreSubText = document.getElementById('coreSubText');
  const liveCaption = document.getElementById('liveCaption');
  const btnVoiceMain = document.getElementById('btnVoiceMain');
  const btnVoiceLabel = document.getElementById('btnVoiceLabel');
  const btnMicMute = document.getElementById('btnMicMute');
  const btnMicMuteLabel = document.getElementById('btnMicMuteLabel');
  const btnTopMicMute = document.getElementById('btnTopMicMute');
  const topMicMuteText = document.getElementById('topMicMuteText');
  const miniStatusLabel = document.getElementById('miniStatusLabel');
  const miniMicBtn = document.getElementById('miniMicBtn');
  const miniMicMuteBtn = document.getElementById('miniMicMuteBtn');
  const miniAbortBtn = document.getElementById('miniAbortBtn');
  const autoBanner = document.getElementById('autoBanner');
  const autoBannerText = document.getElementById('autoBannerText');
  const routineToast = document.getElementById('routineToast');
  const routineToastTitle = document.getElementById('routineToastTitle');
  const routineToastBody = document.getElementById('routineToastBody');

  function applyUiTheme(themeName, persistLocal = false, snapImmediate = false) {
    const clean = themeName === 'stark_gold' ? 'stark_gold' : 'titanium';
    document.documentElement.dataset.theme = clean;
    mainReactor.setTheme(clean, snapImmediate);
    miniReactor.setTheme(clean, snapImmediate);

    document.querySelectorAll('#themeSelector .theme-card').forEach((card) => {
      const isSelected = card.dataset.themeChoice === clean;
      card.classList.toggle('active', isSelected);
      card.setAttribute('aria-checked', String(isSelected));
    });

    if (persistLocal) {
      try {
        window.localStorage?.setItem('jarvis.uiTheme', clean);
      } catch {}
    }
  }

  function formatCompactModel(modelName, isLive) {
    if (!isLive) return 'KLASİK-TTS';
    const raw = String(modelName || 'gemini-4-live').toLowerCase();
    if (raw.includes('gemini-4')) return 'G4-LIVE';
    if (raw.includes('3.8')) return 'G3.8-LIVE';
    if (raw.includes('3.1')) return 'G3.1-LIVE';
    return raw.toUpperCase();
  }

  function setVisualState(state, label, sub) {
    mainReactor.setState(state);
    miniReactor.setState(state);
    if (coreStateText && label) coreStateText.textContent = label;
    if (coreSubText && sub) coreSubText.textContent = sub;
    if (miniStatusLabel && label) miniStatusLabel.textContent = label;

    const dotKind =
      state === 'muted'
        ? 'muted'
        : state === 'confirm' || state === 'error'
          ? 'confirm'
          : state === 'thinking' || state === 'autonomous' || state === 'connecting'
            ? 'thinking'
            : state === 'listening' || state === 'speaking'
              ? 'live'
              : 'online';

    if (coreStateDot) {
      coreStateDot.className = `core-state-dot ${dotKind}`;
    }
    if (connDot) {
      connDot.className = `pulse-dot ${dotKind}`;
    }
  }

  function setCaption(text, activeSpeech = true) {
    if (!liveCaption) return;
    liveCaption.textContent = text;
    liveCaption.classList.toggle('has-speech', Boolean(activeSpeech));
  }

  function updateWakeBadge(st) {
    if (!wakeBadge) return;
    wakeBadge.classList.remove('is-warn', 'is-critical');
    wakeBadge.removeAttribute('title');

    if (isMicMuted) {
      wakeBadge.textContent = 'MİK KAPALI';
      wakeBadge.classList.add('is-critical');
      return;
    }
    if (!configState?.wakeWordEnabled) {
      wakeBadge.textContent = 'UYANDIRMA KAPALI';
      return;
    }
    if (liveSessionActive) {
      wakeBadge.textContent = 'CANLI';
      return;
    }
    if (st?.state === 'loading') {
      wakeBadge.textContent = 'ONNX YÜKLENİYOR';
      wakeBadge.classList.add('is-warn');
    } else if (st?.active) {
      wakeBadge.textContent = 'ONNX';
      wakeBadge.title = 'Sıfır-token çevrimdışı uyandırma hazır ("Hey Jarvis" veya "Jarvis")';
    } else if (st?.error || wakeEngine.lastError) {
      wakeBadge.textContent = 'ONNX HATA';
      wakeBadge.classList.add('is-critical');
      wakeBadge.title = st?.error || wakeEngine.lastError;
    } else {
      wakeBadge.textContent = 'ONNX BEKLİYOR';
    }
  }

  const wakeEngine = new window.OfflineWakeWordEngine({
    onLevel: (lvl) => {
      if (!liveSessionActive && !isMicMuted) {
        mainReactor.setMicLevel(lvl * 0.65);
        miniReactor.setMicLevel(lvl * 0.65);
      }
    },
    onStatus: (st) => {
      updateWakeBadge(st);
      if (st.active && !audio.isMicActive && !isMicMuted && !isAutonomousRunning && !pendingConfirmId) {
        setVisualState('wake-armed', 'BEKLEMEDE', 'Sıfır-token ONNX hazır — "Hey Jarvis" veya "Jarvis" deyin');
      } else if (st.error && !audio.isMicActive && !isMicMuted) {
        console.warn('[WakeWord] Başlatılamadı:', st.error);
      }
    },
    onDetected: async (ev) => {
      if (audio.isMicActive || classicRecording || isMicMuted || wakeTriggerInFlight) return;
      wakeTriggerInFlight = true;
      try {
        // Release wake-word microphone stream cleanly BEFORE opening Gemini Live mic
        await wakeEngine.stop(true);
        setDrawerTab('chat', true);
        panels.appendChat(
          'system',
          `Uyandırma algılandı ("${ev.phrase}", güven: ${ev.confidence}) — sesli sohbet açılıyor.`
        );
        setCaption('Uyandırma algılandı, dinlemeye geçiliyor...', true);
        await api.notifyWakeDetected(ev);
        await new Promise((r) => setTimeout(r, 50));
        await startVoiceSession({ fromWake: true });
      } finally {
        wakeTriggerInFlight = false;
      }
    },
  });

  function resetStandbyTimer() {
    if (standbyTimer) {
      clearTimeout(standbyTimer);
      standbyTimer = null;
    }
    const sec = Number(configState?.autoStandbySeconds || 0);
    if (!liveSessionActive || sec <= 0 || isAutonomousRunning) return;
    standbyTimer = setTimeout(() => {
      if (liveSessionActive && !isAutonomousRunning) {
        panels.appendChat('system', `${sec} sn sessizlik — sifir-token bekleme moduna gecildi.`);
        stopLiveVoice();
      }
    }, sec * 1000);
  }

  async function syncWakeWordLifecycle() {
    if (!configState) return;
    wakeEngine.setSensitivity(configState.wakeWordSensitivity || 0.35);
    // Keep zero-token wake-word armed whenever active voice capture is NOT holding the mic
    const shouldArmWake =
      Boolean(configState.wakeWordEnabled) &&
      !isMicMuted &&
      !audio.isMicActive &&
      !classicRecording;

    if (shouldArmWake) {
      if (!wakeEngine.isRunning && !wakeEngine.isStarting) {
        await wakeEngine.start();
      }
    } else if (wakeEngine.isRunning || wakeEngine.isStarting) {
      await wakeEngine.stop();
    }

    updateWakeBadge({
      active: wakeEngine.isRunning,
      error: wakeEngine.isRunning ? '' : wakeEngine.lastError,
    });
  }

  function applyMicMuteUi() {
    audio.setMicMuted(isMicMuted);
    btnMicMute.classList.toggle('is-muted', isMicMuted);
    btnTopMicMute.classList.toggle('is-muted', isMicMuted);
    miniMicMuteBtn.classList.toggle('is-muted', isMicMuted);
    btnMicMuteLabel.textContent = isMicMuted ? 'MİKROFONU AÇ' : 'MİKROFONU KAPAT';
    topMicMuteText.textContent = isMicMuted ? 'MİKROFON KAPALI' : 'MİKROFON AÇIK';

    if (isMicMuted) {
      setVisualState('muted', 'MİKROFON KAPALI', 'Ses girişi devre dışı');
    } else if (liveSessionActive && audio.isMicActive) {
      setVisualState('listening', 'DİNLİYOR', 'Gemini 4 Live aktif — konuşabilirsiniz');
    } else {
      setVisualState('idle', 'BEKLEMEDE', 'Sohbet için "Hey Jarvis" veya "Jarvis" deyin');
    }
    syncWakeWordLifecycle();
  }

  function toggleMicMute() {
    isMicMuted = !isMicMuted;
    if (isMicMuted && liveSessionActive) {
      api.liveSendAudioEnd();
    }
    audio.playSfx(isMicMuted ? 'stop' : 'listen');
    applyMicMuteUi();
  }

  audio.onMicLevel = (lvl) => {
    if (isMicMuted) return;
    mainReactor.setMicLevel(lvl);
    miniReactor.setMicLevel(lvl);
    if (lvl > 0.08 && liveSessionActive) {
      resetStandbyTimer();
    }
  };

  audio.onPlaybackActive = (playing) => {
    if (pendingConfirmId || isAutonomousRunning || isMicMuted) return;
    if (playing) {
      resetStandbyTimer();
      setVisualState('speaking', 'KONUŞUYOR', 'J.A.R.V.I.S. yanıt veriyor');
    } else if (liveSessionActive && audio.isMicActive) {
      resetStandbyTimer();
      setVisualState('listening', 'DİNLİYOR', 'Konuşabilirsiniz (araya girebilirsiniz)');
    } else if (wakeEngine.isRunning) {
      setVisualState('wake-armed', 'BEKLEMEDE', 'Sıfır-token ONNX hazır — "Hey Jarvis" veya "Jarvis" deyin');
    } else {
      setVisualState('idle', 'BEKLEMEDE', 'Başlatmak için komuta çubuğunu kullanın veya Alt+Space basın');
    }
  };

  function syncUiWithConfig(cfg, snapTheme = false) {
    configState = cfg;
    audio.sfxEnabled = cfg.sfxEnabled !== false;

    const theme = cfg.uiTheme === 'stark_gold' ? 'stark_gold' : 'titanium';
    pendingThemeSelection = theme;
    applyUiTheme(theme, true, snapTheme);

    const isLive = cfg.engineMode === 'live';
    activeModelBadge.textContent = formatCompactModel(cfg.liveModel, isLive);
    activePersonaBadge.textContent =
      cfg.persona === 'casual_turkish' ? 'SAMİMİ TÜRKÇE' : 'KLASİK JARVIS';

    const isAuto = cfg.controlMode === 'full_autonomous';
    activeControlBadge.textContent = isAuto ? 'OTONOM' : 'ONAYLI';
    activeControlBadge.className = `meta-token${isAuto ? '' : ' is-warn'}`;

    document.querySelectorAll('#engineSwitch .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.engine === cfg.engineMode);
    });
    document.querySelectorAll('#personaSwitch .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.persona === cfg.persona);
    });
    document.querySelectorAll('#controlModeSwitch .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.control === cfg.controlMode);
    });

    document.getElementById('chkLiveVision').checked = Boolean(cfg.screenVisionAuto);
    document.getElementById('chkWakeWord').checked = Boolean(cfg.wakeWordEnabled);

    if (!liveSessionActive && !classicRecording) {
      btnVoiceLabel.textContent = isLive ? 'BAŞLAT' : 'KONUŞ';
    }

    syncWakeWordLifecycle();
  }

  async function startVoiceSession({ fromWake = false } = {}) {
    if (!configState?.hasApiKey) {
      openSettingsModal();
      panels.appendChat('system', 'Başlamak için lütfen Google AI Studio GEMINI_API_KEY girin.');
      return false;
    }

    if (isMicMuted) {
      isMicMuted = false;
      applyMicMuteUi();
    }

    if (configState.engineMode === 'classic') {
      if (classicRecording) return true;
      try {
        if (wakeEngine.isRunning || wakeEngine.isStarting) await wakeEngine.stop(true);
        audio.interruptPlayback();
        await audio.startClassicRecording();
        classicRecording = true;
        btnVoiceMain.classList.add('active');
        miniMicBtn.classList.add('active');
        btnVoiceLabel.textContent = 'GÖNDER';
        setVisualState('listening', 'DİNLİYOR', 'Klasik mod kaydı alınıyor...');
        audio.playSfx('listen');
        return true;
      } catch (err) {
        panels.appendChat('system', `Mikrofon hatası: ${err.message}`);
        syncWakeWordLifecycle();
        return false;
      }
    }

    // LIVE MODE (Gemini 4 Live) — idempotent start (handles both fresh connect and text-only -> mic upgrade)
    if (liveSessionActive && audio.isMicActive) {
      return true;
    }

    try {
      if (wakeEngine.isRunning || wakeEngine.isStarting) await wakeEngine.stop(true);
      if (!liveSessionActive) {
        setVisualState('connecting', 'BAĞLANIYOR', `${configState.liveModel} oturumu açılıyor...`);
        const res = await api.liveConnect();
        if (res?.model) {
          activeModelBadge.textContent = formatCompactModel(res.model, true);
        }
        liveSessionActive = true;
      }
      await audio.startLiveMic((b64) => api.liveSendAudio(b64));
      btnVoiceMain.classList.add('active');
      miniMicBtn.classList.add('active');
      btnVoiceLabel.textContent = 'DURDUR';
      setVisualState('listening', 'DİNLİYOR', 'Gemini 4 Live aktif — konuşabilirsiniz');
      audio.playSfx('listen');
      updateWakeBadge({ active: false });
      resetStandbyTimer();

      if (configState.screenVisionAuto) {
        startLiveVisionLoop();
      }
      return true;
    } catch (err) {
      liveSessionActive = false;
      audio.stopLiveMic();
      btnVoiceMain.classList.remove('active');
      miniMicBtn.classList.remove('active');
      btnVoiceLabel.textContent = 'BAŞLAT';
      setVisualState('error', 'BAĞLANTI HATASI', err.message);
      panels.appendChat('system', `Canlı oturum başlatılamadı: ${err.message}`);
      if (fromWake) {
        wakeEngine.lastTriggerAt = Date.now() + 2000;
      }
      syncWakeWordLifecycle();
      return false;
    }
  }

  async function toggleVoiceSession() {
    if (!configState?.hasApiKey) {
      openSettingsModal();
      panels.appendChat('system', 'Başlamak için lütfen Google AI Studio GEMINI_API_KEY girin.');
      return;
    }

    if (configState.engineMode === 'classic') {
      if (!classicRecording) {
        await startVoiceSession();
      } else {
        classicRecording = false;
        btnVoiceMain.classList.remove('active');
        miniMicBtn.classList.remove('active');
        btnVoiceLabel.textContent = 'KONUŞ';
        setVisualState('thinking', 'İŞLENİYOR', 'Ses işleniyor...');
        audio.playSfx('stop');

        const rec = await audio.stopClassicRecording();
        if (rec) {
          try {
            const img = configState.screenVisionAuto
              ? await api.captureScreenFrame({ hideHud: true, annotateGrid: true })
              : null;
            const res = await api.classicSendTurn({
              audioBase64: rec.audioBase64,
              audioMimeType: rec.mimeType,
              imageBase64: img?.base64 || '',
            });
            panels.appendChat('jarvis', res.text);
            setCaption(res.text, true);
            await audio.playEdgeTtsResult(res.tts, res.text);
          } catch (err) {
            setVisualState('error', 'HATA', err.message);
            panels.appendChat('system', `Klasik motor hatası: ${err.message}`);
          }
        }
        syncWakeWordLifecycle();
      }
      return;
    }

    // LIVE MODE
    if (!liveSessionActive || !audio.isMicActive) {
      await startVoiceSession();
    } else {
      stopLiveVoice();
    }
  }

  function stopLiveVoice() {
    if (standbyTimer) {
      clearTimeout(standbyTimer);
      standbyTimer = null;
    }
    stopLiveVisionLoop();
    audio.stopLiveMic();
    audio.interruptPlayback();
    api.liveSendAudioEnd();
    api.liveDisconnect();
    liveSessionActive = false;
    btnVoiceMain.classList.remove('active');
    miniMicBtn.classList.remove('active');
    btnVoiceLabel.textContent = configState?.engineMode === 'classic' ? 'KONUŞ' : 'BAŞLAT';
    connDot.className = isMicMuted ? 'pulse-dot muted' : 'pulse-dot online';
    if (!isMicMuted) {
      setVisualState('idle', 'BEKLEMEDE', 'Başlatmak için "Hey Jarvis" veya "Jarvis" deyin');
    }
    audio.playSfx('stop');
    syncWakeWordLifecycle();
  }

  function startLiveVisionLoop() {
    stopLiveVisionLoop();
    screenVisionTimer = setInterval(async () => {
      if (!liveSessionActive || isAutonomousRunning) return;
      try {
        const frame = await api.captureScreenFrame({ hideHud: false, annotateGrid: false });
        if (frame?.base64) api.liveSendScreen(frame.base64);
      } catch {}
    }, 3000);
  }

  function stopLiveVisionLoop() {
    if (screenVisionTimer) {
      clearInterval(screenVisionTimer);
      screenVisionTimer = null;
    }
  }

  // Privacy-Locked On-Demand Single-Frame Camera Capture (triggered ONLY after explicit user approval!)
  if (api.onCameraCaptureRequest) {
    api.onCameraCaptureRequest(async ({ requestId }) => {
      let stream = null;
      let videoEl = null;
      if (cameraPrivacyBadge) {
        cameraPrivacyBadge.textContent = 'AKTİF · KARE ALINIYOR';
        cameraPrivacyBadge.classList.add('is-live-cam');
      }
      setVisualState('thinking', 'KAMERA ANALİZİ', 'Onayli tek kare yakalaniyor...');

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: 'user',
          },
          audio: false,
        });

        videoEl = document.createElement('video');
        videoEl.muted = true;
        videoEl.playsInline = true;
        videoEl.srcObject = stream;

        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Kamera goruntusu hazir olmadi.')), 6000);
          videoEl.onloadeddata = () => {
            clearTimeout(timer);
            resolve();
          };
          videoEl.onerror = () => {
            clearTimeout(timer);
            reject(new Error('Kamera akisi baslatilamadi.'));
          };
          videoEl.play().catch(() => {});
        });

        // Adaptive webcam exposure settle: start at 350ms; if sensor frame is still pitch-black, wait up to ~1.1s
        const vw = videoEl.videoWidth || 1280;
        const vh = videoEl.videoHeight || 720;
        const canvas = document.createElement('canvas');
        canvas.width = vw;
        canvas.height = vh;
        const cctx = canvas.getContext('2d');

        await new Promise((r) => setTimeout(r, 350));
        cctx.drawImage(videoEl, 0, 0, vw, vh);

        const probeCanvas = document.createElement('canvas');
        probeCanvas.width = 32;
        probeCanvas.height = 18;
        const pctx = probeCanvas.getContext('2d', { willReadFrequently: true });
        for (let retry = 0; retry < 3; retry++) {
          pctx.drawImage(canvas, 0, 0, 32, 18);
          const px = pctx.getImageData(0, 0, 32, 18).data;
          let sumLuma = 0;
          for (let i = 0; i < px.length; i += 4) {
            sumLuma += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          }
          const avgLuma = sumLuma / (32 * 18);
          if (avgLuma >= 10) break;
          await new Promise((r) => setTimeout(r, 250));
          cctx.drawImage(videoEl, 0, 0, vw, vh);
        }

        const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
        const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');

        api.sendCameraCaptureResult({
          requestId,
          base64,
          mimeType: 'image/jpeg',
          width: vw,
          height: vh,
        });
      } catch (err) {
        api.sendCameraCaptureResult({
          requestId,
          error: err?.message || 'Kamera erişimi başarısız oldu (kamera bulunamadı veya izin reddedildi).',
        });
      } finally {
        // ALWAYS terminate webcam stream immediately after single-frame snapshot!
        if (stream) {
          stream.getTracks().forEach((t) => {
            try {
              t.stop();
            } catch {}
          });
        }
        if (videoEl) {
          try {
            videoEl.pause();
            videoEl.srcObject = null;
          } catch {}
        }
        if (cameraPrivacyBadge) {
          cameraPrivacyBadge.textContent = 'KİLİTLİ · ONAY ZORUNLU';
          cameraPrivacyBadge.classList.remove('is-live-cam');
        }
        if (!isAutonomousRunning && !pendingConfirmId) {
          setVisualState(
            liveSessionActive && audio.isMicActive ? 'listening' : wakeEngine.isRunning ? 'wake-armed' : 'idle',
            liveSessionActive && audio.isMicActive ? 'DİNLİYOR' : 'BEKLEMEDE',
            'Kamera kapatıldı — analiz aktarılıyor'
          );
        }
      }
    });
  }

  // Right Edge Smart Expandable Intelligence Drawer Controls
  document.querySelectorAll('.rail-btn.tab-btn').forEach((btn) => {
    btn.onclick = () => {
      const target = btn.dataset.tab;
      if (drawerOpen && activeDrawerTab === target && !drawerPinned) {
        closeDrawer();
      } else {
        setDrawerTab(target, true);
      }
    };
  });

  if (btnPinDrawer) {
    btnPinDrawer.onclick = () => {
      drawerPinned = !drawerPinned;
      btnPinDrawer.setAttribute('aria-pressed', String(drawerPinned));
      btnPinDrawer.classList.toggle('is-active', drawerPinned);
      if (drawerPinned && !drawerOpen) {
        setDrawerTab(activeDrawerTab, true);
      }
    };
  }

  if (btnCloseDrawer) {
    btnCloseDrawer.onclick = () => closeDrawer();
  }

  // Inline routine & fact forms in Memory tab
  document.getElementById('btnToggleAddRoutine').onclick = () => {
    document.getElementById('addRoutineForm').classList.toggle('hidden');
  };
  document.getElementById('selRoutineTrigger').onchange = (e) => {
    document.getElementById('inpRoutineTime').classList.toggle('hidden', e.target.value !== 'daily_time');
  };
  document.getElementById('addRoutineForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = document.getElementById('inpRoutineTitle').value.trim();
    const message = document.getElementById('inpRoutineMsg').value.trim();
    const triggerType = document.getElementById('selRoutineTrigger').value;
    const time = document.getElementById('inpRoutineTime').value;
    if (!message) return;
    await api.addRoutine({ title, message, triggerType, time });
    document.getElementById('inpRoutineTitle').value = '';
    document.getElementById('inpRoutineMsg').value = '';
    document.getElementById('addRoutineForm').classList.add('hidden');
  });

  document.getElementById('btnToggleAddFact').onclick = () => {
    document.getElementById('addFactForm').classList.toggle('hidden');
  };
  document.getElementById('addFactForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const key = document.getElementById('inpFactKey').value.trim();
    const value = document.getElementById('inpFactValue').value.trim();
    if (!key || !value) return;
    await api.addFact(key, value);
    document.getElementById('inpFactKey').value = '';
    document.getElementById('inpFactValue').value = '';
    document.getElementById('addFactForm').classList.add('hidden');
  });

  // Text command submit
  document.getElementById('textCommandForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('textCommandInput');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';

    if (!configState?.hasApiKey) {
      openSettingsModal();
      return;
    }

    panels.appendChat('user', text);
    setVisualState('thinking', 'İŞLENİYOR', 'Komut analiz ediliyor...');

    try {
      if (configState.engineMode === 'live') {
        if (!liveSessionActive) {
          await api.liveConnect();
          liveSessionActive = true;
        }
        resetStandbyTimer();
        await api.liveSendText(text);
      } else {
        const img = configState.screenVisionAuto
          ? await api.captureScreenFrame({ hideHud: true, annotateGrid: true })
          : null;
        const res = await api.classicSendTurn({ text, imageBase64: img?.base64 || '' });
        panels.appendChat('jarvis', res.text);
        setCaption(res.text, true);
        await audio.playEdgeTtsResult(res.tts, res.text);
      }
    } catch (err) {
      setVisualState('error', 'HATA', err.message);
      panels.appendChat('system', `Hata: ${err.message}`);
    }
  });

  // Window, mute, and quick actions
  document.getElementById('btnWinMin').onclick = () => api.windowControl('minimize');
  document.getElementById('btnWinClose').onclick = () => api.windowControl('hide');
  document.getElementById('btnMiniMode').onclick = () => api.setMiniMode(true);
  document.getElementById('miniExpandBtn').onclick = () => api.setMiniMode(false);
  btnClearFeed.onclick = () => panels.clearFeeds();
  document.getElementById('btnDismissRoutineToast').onclick = () => routineToast.classList.add('hidden');
  btnVoiceMain.onclick = toggleVoiceSession;
  miniMicBtn.onclick = toggleVoiceSession;
  btnMicMute.onclick = toggleMicMute;
  btnTopMicMute.onclick = toggleMicMute;
  miniMicMuteBtn.onclick = toggleMicMute;

  document.getElementById('btnClassicTtsTest').onclick = async () => {
    try {
      const text =
        configState?.persona === 'casual_turkish'
          ? 'Selam! Mark dokuz sistemleri ve Turkce ses motoru hazir.'
          : 'Tum sistemler cevrimici, Efendim. Emirlerinizi bekliyorum.';
      setCaption(text, true);
      const tts = await api.testEdgeTts(text);
      await audio.playEdgeTtsResult(tts, text);
    } catch (err) {
      panels.appendChat('system', `Ses testi hatasi: ${err.message}`);
    }
  };

  document.getElementById('btnVisionQuick').onclick = async () => {
    const input = document.getElementById('textCommandInput');
    input.value = 'Ekranimda su an ne var, analiz et.';
    document.getElementById('textCommandForm').dispatchEvent(new Event('submit'));
  };

  // Segmented switchers (in Flight Deck tab)
  document.querySelectorAll('#engineSwitch .seg-btn').forEach((btn) => {
    btn.onclick = async () => {
      if (liveSessionActive) stopLiveVoice();
      const updated = await api.updateConfig({ engineMode: btn.dataset.engine });
      syncUiWithConfig(updated);
    };
  });

  document.querySelectorAll('#personaSwitch .seg-btn').forEach((btn) => {
    btn.onclick = async () => {
      const updated = await api.updateConfig({ persona: btn.dataset.persona });
      syncUiWithConfig(updated);
      panels.appendChat(
        'system',
        btn.dataset.persona === 'casual_turkish'
          ? 'Kisilik modu: Samimi & Gunluk Turkce'
          : 'Kisilik modu: Klasik JARVIS (Efendim)'
      );
    };
  });

  document.querySelectorAll('#controlModeSwitch .seg-btn').forEach((btn) => {
    btn.onclick = async () => {
      const updated = await api.updateConfig({ controlMode: btn.dataset.control });
      syncUiWithConfig(updated);
      panels.appendChat(
        'system',
        btn.dataset.control === 'full_autonomous'
          ? 'Kontrol Yetkisi: TAM OTONOM (Stark Modu)'
          : 'Kontrol Yetkisi: Akilli Onayli Mod'
      );
    };
  });

  document.getElementById('btnAbortAuto').onclick = () => api.abortAutonomous();
  miniAbortBtn.onclick = () => api.abortAutonomous();

  document.getElementById('chkLiveVision').onchange = async (e) => {
    const enabled = e.target.checked;
    const updated = await api.updateConfig({ screenVisionAuto: enabled });
    syncUiWithConfig(updated);
    if (liveSessionActive) {
      if (enabled) startLiveVisionLoop();
      else stopLiveVisionLoop();
    }
  };

  document.getElementById('chkWakeWord').onchange = async (e) => {
    const updated = await api.updateConfig({ wakeWordEnabled: e.target.checked });
    syncUiWithConfig(updated);
  };

  // Live Theme Selector Cards (Instant cross-fade preview without reload!)
  document.querySelectorAll('#themeSelector .theme-card').forEach((card) => {
    card.onclick = () => {
      const chosen = card.dataset.themeChoice === 'stark_gold' ? 'stark_gold' : 'titanium';
      pendingThemeSelection = chosen;
      applyUiTheme(chosen, false);
    };
  });

  // 4-tab Settings modal
  const settingsModal = document.getElementById('settingsModal');
  document.querySelectorAll('.m-tab-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.m-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      const t = btn.dataset.mtab;
      document.getElementById('mtabAi').classList.toggle('active', t === 'ai');
      document.getElementById('mtabMic').classList.toggle('active', t === 'mic');
      document.getElementById('mtabAuto').classList.toggle('active', t === 'auto');
      document.getElementById('mtabSys').classList.toggle('active', t === 'sys');
    };
  });

  const rngWakeSens = document.getElementById('rngWakeSens');
  const lblWakeSens = document.getElementById('lblWakeSens');
  rngWakeSens.oninput = () => {
    lblWakeSens.textContent = Number(rngWakeSens.value).toFixed(2);
  };

  // Interactive keybind recorder
  const inpMicMuteHotkey = document.getElementById('inpMicMuteHotkey');
  const btnRecordHotkey = document.getElementById('btnRecordHotkey');
  btnRecordHotkey.onclick = () => {
    isRecordingHotkey = !isRecordingHotkey;
    btnRecordHotkey.textContent = isRecordingHotkey ? 'TUŞA BASIN...' : 'TUŞ ATA';
    if (isRecordingHotkey) inpMicMuteHotkey.focus();
  };
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !isRecordingHotkey && !settingsModal.classList.contains('hidden')) {
      e.preventDefault();
      cancelSettingsModal();
      return;
    }
    if (!isRecordingHotkey) return;
    e.preventDefault();
    e.stopPropagation();
    const key = e.key;
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return;
    const parts = [];
    if (e.ctrlKey) parts.push('CommandOrControl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    const cleanKey = key.length === 1 ? key.toUpperCase() : key;
    parts.push(cleanKey);
    inpMicMuteHotkey.value = parts.join('+');
    isRecordingHotkey = false;
    btnRecordHotkey.textContent = 'TUŞ ATA';
  });

  function openSettingsModal() {
    if (!configState) return;
    document.getElementById('inpApiKey').value = '';
    document.getElementById('apiKeyStatusText').textContent = configState.hasApiKey
      ? `Kayitli Anahtar: ${configState.maskedApiKey} (degistirmek istemiyorsaniz bos birakin)`
      : 'Henuz API anahtari girilmedi. Google AI Studio\'dan ucretsiz alabilirsiniz.';
    document.getElementById('inpNvidiaApiKey').value = '';
    document.getElementById('nvidiaApiKeyStatusText').textContent = configState.hasNvidiaApiKey
      ? `Kayitli Anahtar: ${configState.maskedNvidiaApiKey} (degistirmek istemiyorsaniz bos birakin)`
      : 'Henuz NVIDIA NIM API anahtari girilmedi (yalnizca NVIDIA NIM saglayicisi secilirse gereklidir).';
    document.getElementById('selEngineMode').value = configState.engineMode;
    document.getElementById('selLiveModel').value = configState.liveModel;
    document.getElementById('selThinkingLevel').value = configState.liveThinkingLevel || 'minimal';
    document.getElementById('inpAutoStandby').value = configState.autoStandbySeconds ?? 90;
    document.getElementById('selPersona').value = configState.persona;
    document.getElementById('selLiveVoice').value = configState.liveVoice;
    document.getElementById('selEdgeVoice').value = configState.edgeVoice;

    document.getElementById('chkWakeWordModal').checked = Boolean(configState.wakeWordEnabled);
    rngWakeSens.value = configState.wakeWordSensitivity || 0.35;
    lblWakeSens.textContent = Number(rngWakeSens.value).toFixed(2);
    document.getElementById('chkMicMuteHotkeyEnabled').checked = Boolean(configState.micMuteHotkeyEnabled);
    inpMicMuteHotkey.value = configState.micMuteHotkey || 'CommandOrControl+Shift+M';

    document.getElementById('selControlMode').value = configState.controlMode || 'full_autonomous';
    document.getElementById('inpMaxSteps').value = configState.autonomousMaxSteps || 20;
    document.getElementById('selCuProvider').value = configState.cuProvider || 'gemini';
    document.getElementById('inpCuModel').value =
      configState.cuModel || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
    document.getElementById('inpCuFastModel').value = configState.cuFastModel || '';
    document.getElementById('inpNvidiaBaseUrl').value =
      configState.nvidiaNimBaseUrl || 'https://integrate.api.nvidia.com/v1';
    document.getElementById('inpCuRpmLimit').value = configState.cuRpmLimit ?? 36;
    document.getElementById('chkLiveNonBlocking').checked = configState.liveNonBlockingEnabled !== false;
    document.getElementById('chkProtectPower').checked = Boolean(configState.protectPowerInAutonomous);

    pendingThemeSelection = configState.uiTheme === 'stark_gold' ? 'stark_gold' : 'titanium';
    applyUiTheme(pendingThemeSelection, false);

    document.getElementById('chkLaunchAtStartup').checked = Boolean(configState.launchAtStartup);
    document.getElementById('inpCity').value = configState.city || 'Istanbul';
    document.getElementById('chkSfx').checked = configState.sfxEnabled !== false;

    settingsModal.classList.remove('hidden');
  }

  function cancelSettingsModal() {
    settingsModal.classList.add('hidden');
    if (configState) {
      applyUiTheme(configState.uiTheme || 'titanium', false);
    }
  }

  document.getElementById('btnSettings').onclick = openSettingsModal;
  document.getElementById('btnCloseSettings').onclick = cancelSettingsModal;
  document.getElementById('btnCancelSettings').onclick = cancelSettingsModal;
  document.getElementById('btnGetApiKey').onclick = () =>
    api.openExternal('https://aistudio.google.com/apikey');
  document.getElementById('btnGetNvidiaApiKey').onclick = () =>
    api.openExternal('https://build.nvidia.com');

  const btnSaveSettings = document.getElementById('btnSaveSettings');
  let isSavingSettings = false;
  btnSaveSettings.onclick = async () => {
    if (isSavingSettings) return;
    isSavingSettings = true;
    btnSaveSettings.disabled = true;
    btnSaveSettings.textContent = 'KAYDEDİLİYOR...';
    try {
      const newKey = document.getElementById('inpApiKey').value.trim();
      if (newKey) {
        await api.setApiKey(newKey);
      }
      const newNvidiaKey = document.getElementById('inpNvidiaApiKey').value.trim();
      if (newNvidiaKey && typeof api.setNvidiaApiKey === 'function') {
        await api.setNvidiaApiKey(newNvidiaKey);
      }
      const updated = await api.updateConfig({
        engineMode: document.getElementById('selEngineMode').value,
        liveModel: document.getElementById('selLiveModel').value,
        liveThinkingLevel: document.getElementById('selThinkingLevel').value,
        autoStandbySeconds: Number(document.getElementById('inpAutoStandby').value),
        persona: document.getElementById('selPersona').value,
        liveVoice: document.getElementById('selLiveVoice').value,
        edgeVoice: document.getElementById('selEdgeVoice').value,
        wakeWordEnabled: document.getElementById('chkWakeWordModal').checked,
        wakeWordSensitivity: Number(rngWakeSens.value),
        micMuteHotkeyEnabled: document.getElementById('chkMicMuteHotkeyEnabled').checked,
        micMuteHotkey: inpMicMuteHotkey.value.trim() || 'CommandOrControl+Shift+M',
        controlMode: document.getElementById('selControlMode').value,
        autonomousMaxSteps: Number(document.getElementById('inpMaxSteps').value) || 20,
        cuProvider: document.getElementById('selCuProvider').value,
        cuModel:
          document.getElementById('inpCuModel').value.trim() || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
        cuFastModel: document.getElementById('inpCuFastModel').value.trim(),
        nvidiaNimBaseUrl:
          document.getElementById('inpNvidiaBaseUrl').value.trim() || 'https://integrate.api.nvidia.com/v1',
        cuRpmLimit: Number(document.getElementById('inpCuRpmLimit').value) || 36,
        liveNonBlockingEnabled: document.getElementById('chkLiveNonBlocking').checked,
        protectPowerInAutonomous: document.getElementById('chkProtectPower').checked,
        launchAtStartup: document.getElementById('chkLaunchAtStartup').checked,
        city: document.getElementById('inpCity').value.trim() || 'Istanbul',
        sfxEnabled: document.getElementById('chkSfx').checked,
        uiTheme: pendingThemeSelection,
      });
      syncUiWithConfig(updated);
      settingsModal.classList.add('hidden');
      panels.appendChat('system', 'Ayarlar kaydedildi ve uygulandi.');
      Promise.resolve(refreshWeather(updated.city)).catch(() => {});
    } catch (err) {
      const msg = `Kaydetme hatasi: ${err?.message || err}`;
      const nvidiaStatus = document.getElementById('nvidiaApiKeyStatusText');
      if (nvidiaStatus) nvidiaStatus.textContent = msg;
      panels.appendChat('system', msg);
    } finally {
      isSavingSettings = false;
      btnSaveSettings.disabled = false;
      btnSaveSettings.textContent = 'KAYDET VE UYGULA';
    }
  };

  // Tier 2 & Always-Confirm Overlay
  const confirmCard = document.getElementById('confirmCard');
  document.getElementById('btnConfirmApprove').onclick = () => {
    if (!pendingConfirmId) return;
    api.resolveConfirmation(pendingConfirmId, true);
  };
  document.getElementById('btnConfirmCancel').onclick = () => {
    if (!pendingConfirmId) return;
    api.resolveConfirmation(pendingConfirmId, false);
  };

  // IPC Event Subscriptions
  api.onTelemetry((stats) => panels.updateTelemetry(stats));
  api.onMemoryUpdated((snapshot) => panels.renderMemory(snapshot));

  api.onRoutineFired(async ({ routine, tts }) => {
    if (!routine) return;
    routineToastTitle.textContent = `BRİFİNG // ${routine.title}`;
    routineToastBody.textContent = routine.message;
    routineToast.classList.remove('hidden');
    setCaption(routine.message, true);
    panels.appendChat('jarvis', `[Program] ${routine.message}`);
    await audio.playEdgeTtsResult(tts, routine.message);
  });

  api.onToolEvent((ev) => {
    panels.upsertToolEvent(ev);
    if (ev.status === 'running') {
      setVisualState('thinking', 'İŞLENİYOR', `${ev.name} yurutuluyor...`);
    } else if (ev.status === 'incomplete') {
      setVisualState('confirm', 'EKSİK TAMAMLANDI', ev.result?.summary || 'Lutfen ekrani kontrol edin');
      if (ev.result?.summary) panels.appendChat('system', ev.result.summary);
    }
  });

  api.onConfirmRequest((req) => {
    pendingConfirmId = req.requestId;
    document.getElementById('confirmTitle').textContent = req.title;
    document.getElementById('confirmDetail').textContent = req.detail;
    document.getElementById('confirmPreview').textContent = req.preview;
    confirmCard.classList.remove('hidden');
    setVisualState('confirm', 'ONAY BEKLENİYOR', req.title);
    audio.playSfx('alert');
  });

  api.onConfirmResolved((res) => {
    if (pendingConfirmId === res.requestId) {
      pendingConfirmId = null;
      confirmCard.classList.add('hidden');
      setVisualState(
        liveSessionActive ? 'listening' : 'idle',
        liveSessionActive ? 'DİNLİYOR' : 'BEKLEMEDE',
        res.approved ? 'Islem onaylandi' : 'Islem iptal edildi'
      );
    }
  });

  api.onTimersUpdated((list) => panels.setTimers(list));
  api.onTimerFired(async (ev) => {
    panels.appendChat('jarvis', ev.spoken);
    setCaption(ev.spoken, true);
    await audio.playEdgeTtsResult(ev.tts, ev.spoken);
  });

  api.onPersonaChanged((cfg) => syncUiWithConfig(cfg));

  api.onAutonomousStatus((st) => {
    if (st.running) {
      isAutonomousRunning = true;
      autoBanner.classList.remove('hidden');
      miniAbortBtn.classList.remove('hidden');
      autoBannerText.textContent = `Otonom gorev: ${st.goal}`;
      setVisualState('autonomous', 'OTONOM MOD', `Hedef: ${st.goal}`);
      handleAutoDrawerOpen('actions');
    } else {
      isAutonomousRunning = false;
      autoBanner.classList.add('hidden');
      miniAbortBtn.classList.add('hidden');
      if (st.aborted) {
        panels.appendChat('system', `Otonom gorev durduruldu: ${st.reason || 'Acil durdurma'}`);
      } else if (st.result && st.result.completed === false && st.result.summary) {
        panels.appendChat('system', st.result.summary);
      }
      resetStandbyTimer();
      setVisualState(
        liveSessionActive ? 'listening' : 'idle',
        liveSessionActive ? 'DİNLİYOR' : 'BEKLEMEDE',
        'Hazir'
      );
    }
  });

  api.onAutonomousStep((info) => {
    const label = `Adim ${info.step}/${info.maxSteps} [${info.action}]: ${info.thought}`;
    autoBannerText.textContent = label;
    setCaption(label, true);
    setVisualState('autonomous', `ADIM ${info.step}/${info.maxSteps}`, info.thought || info.action);
  });

  api.onLiveStatus((st) => {
    if (st.state === 'connected') {
      connDot.className = isMicMuted ? 'pulse-dot muted' : 'pulse-dot live';
      if (st.model) activeModelBadge.textContent = formatCompactModel(st.model, true);
      if (st.fallbackUsed) {
        panels.appendChat(
          'system',
          `Not: ${st.requestedModel} API yaniti vermedigi icin ${st.model} baglandi.`
        );
      }
    } else if (st.state === 'disconnected') {
      connDot.className = isMicMuted ? 'pulse-dot muted' : 'pulse-dot online';
      if (liveSessionActive) {
        liveSessionActive = false;
        audio.stopLiveMic();
        btnVoiceMain.classList.remove('active');
        miniMicBtn.classList.remove('active');
        btnVoiceLabel.textContent = configState?.engineMode === 'classic' ? 'KONUŞ' : 'BAŞLAT';
        if (!isMicMuted) {
          setVisualState('idle', 'BEKLEMEDE', 'Oturum sonlandi');
        }
        syncWakeWordLifecycle();
      }
    } else if (st.state === 'error') {
      setVisualState('error', 'HATA', st.error || 'Baglanti hatasi');
      if (st.error) panels.appendChat('system', `Live hata: ${st.error}`);
    }
  });

  api.onLiveAudioOut((chunk) => {
    resetStandbyTimer();
    audio.playPcm24k(chunk.data);
  });

  api.onLiveInterrupted(() => {
    audio.interruptPlayback();
  });

  api.onLiveInputTranscript((tr) => {
    if (tr.text) {
      resetStandbyTimer();
      setCaption(`Sen: ${tr.text}`, true);
      lastLiveInputAdded = tr.text;
    }
  });

  api.onLiveOutputTranscript((tr) => {
    if (tr.text) {
      resetStandbyTimer();
      setCaption(tr.text, true);
      lastLiveOutputAdded = tr.text;
    }
  });

  api.onLiveTurnComplete((tr) => {
    const u = tr.inputText || lastLiveInputAdded;
    const j = tr.outputText || lastLiveOutputAdded;
    if (u) panels.appendChat('user', u);
    if (j) panels.appendChat('jarvis', j);
    lastLiveInputAdded = '';
    lastLiveOutputAdded = '';
  });

  if (api.onLiveInteractionStatus) {
    api.onLiveInteractionStatus((st) => {
      if (st?.status === 'IN_PROGRESS' && !isAutonomousRunning && !isMicMuted && !pendingConfirmId) {
        setVisualState('thinking', 'İŞLENİYOR', 'Gemini 4 Live yanit hazirliyor...');
      }
    });
  }

  if (api.onLiveOfflineResult) {
    api.onLiveOfflineResult(async (ev) => {
      if (ev.spoken) {
        panels.appendChat('jarvis', ev.spoken);
        setCaption(ev.spoken, true);
        await audio.playEdgeTtsResult(ev.tts, ev.spoken);
      }
    });
  }

  api.onToggleListeningShortcut(() => toggleVoiceSession());
  api.onToggleMicMuteShortcut(() => toggleMicMute());

  api.onMiniModeChanged((mini) => {
    document.getElementById('hudShell').classList.toggle('hidden', mini);
    document.getElementById('miniWidget').classList.toggle('hidden', !mini);
    mainReactor.setPaused(Boolean(mini));
    miniReactor.setPaused(!mini);
  });

  async function refreshWeather(city) {
    try {
      const wx = await api.getWeather(city);
      panels.updateWeather(wx);
    } catch {
      document.getElementById('weatherSummary').textContent = '--°C';
    }
  }

  async function bootstrap() {
    const cfg = await api.getConfig();
    syncUiWithConfig(cfg, true);
    refreshWeather(cfg.city);

    const [stats, mem] = await Promise.all([
      api.getTelemetry().catch(() => null),
      api.getMemory().catch(() => null),
    ]);
    if (stats) panels.updateTelemetry(stats);
    if (mem) panels.renderMemory(mem);

    if (!cfg.hasApiKey) {
      setTimeout(() => openSettingsModal(), 450);
    } else {
      audio.playSfx('boot');
    }
  }

  bootstrap();
})();
