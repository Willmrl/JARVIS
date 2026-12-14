(function () {
  const VALID_STATES = new Set([
    'idle',
    'wake-armed',
    'connecting',
    'listening',
    'thinking',
    'autonomous',
    'speaking',
    'confirm',
    'error',
    'muted',
  ]);

  function parseCssColorToRgb(raw) {
    const s = String(raw || '').trim();
    if (!s) return [148, 163, 184];
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        return [
          parseInt(hex[0] + hex[0], 16),
          parseInt(hex[1] + hex[1], 16),
          parseInt(hex[2] + hex[2], 16),
        ];
      }
      if (hex.length >= 6) {
        return [
          parseInt(hex.slice(0, 2), 16),
          parseInt(hex.slice(2, 4), 16),
          parseInt(hex.slice(4, 6), 16),
        ];
      }
    }
    const m = s.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (m) {
      return [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0];
    }
    return [148, 163, 184];
  }

  /**
   * Reads the active theme's 3D Neural Core palette exclusively from semantic
   * CSS custom properties (:root[data-theme="..."]) — zero hardcoded theme colors.
   */
  function readPaletteFromCssTokens() {
    const cs = window.getComputedStyle(document.documentElement);
    const read = (varName, fallbackVar) => {
      const val = cs.getPropertyValue(varName).trim() || (fallbackVar ? cs.getPropertyValue(fallbackVar).trim() : '');
      return parseCssColorToRgb(val);
    };

    const idlePri = read('--core-idle', '--accent-secondary');
    const idleSec = read('--core-idle-sec', '--accent-primary');
    const wakeSig = read('--core-wake-signal', '--accent-primary');
    const connPri = read('--core-connecting', '--accent-secondary');
    const connSec = read('--core-connecting-sec', '--accent-primary');
    const listenPri = read('--core-listening', '--accent-primary');
    const listenSec = read('--core-listening-sec', '--accent-secondary');
    const listenSig = read('--core-listening-signal', '--accent-primary');
    const thinkPri = read('--core-thinking', '--accent-primary');
    const thinkSec = read('--core-thinking-sec', '--accent-primary');
    const thinkSig = read('--core-thinking-signal', '--signal-amber');
    const speakPri = read('--core-speaking', '--accent-primary');
    const speakSec = read('--core-speaking-sec', '--accent-secondary');
    const critPri = read('--core-critical', '--signal-crimson');
    const critSec = read('--core-critical-sec', '--accent-secondary');

    return {
      idle: { primary: idlePri, secondary: idleSec, signal: idlePri },
      'wake-armed': { primary: idlePri, secondary: idleSec, signal: wakeSig },
      connecting: { primary: connPri, secondary: connSec, signal: thinkSig },
      listening: { primary: listenPri, secondary: listenSec, signal: listenSig },
      thinking: { primary: thinkPri, secondary: thinkSec, signal: thinkSig },
      autonomous: { primary: thinkPri, secondary: thinkSec, signal: thinkSig },
      speaking: { primary: speakPri, secondary: speakSec, signal: speakPri },
      confirm: { primary: critPri, secondary: critSec, signal: critPri },
      error: { primary: critPri, secondary: critSec, signal: critPri },
      muted: { primary: critPri, secondary: idlePri, signal: critPri },
    };
  }

  function buildFibonacciSphere(count, maxChord) {
    const nodes = [];
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < count; i++) {
      const y = 1 - (i / (count - 1)) * 2;
      const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * i;
      nodes.push({
        x: Math.cos(theta) * radiusAtY,
        y,
        z: Math.sin(theta) * radiusAtY,
        phase: (i * 1.6180339) % (Math.PI * 2),
      });
    }

    const edges = [];
    const maxSq = maxChord * maxChord;
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const dx = nodes[i].x - nodes[j].x;
        const dy = nodes[i].y - nodes[j].y;
        const dz = nodes[i].z - nodes[j].z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq <= maxSq) {
          edges.push([i, j]);
        }
      }
    }
    return { nodes, edges };
  }

  function lerpRgb(cur, target, alpha) {
    cur[0] += (target[0] - cur[0]) * alpha;
    cur[1] += (target[1] - cur[1]) * alpha;
    cur[2] += (target[2] - cur[2]) * alpha;
  }

  function rgbStr(arr, alpha) {
    return `rgba(${Math.round(arr[0])}, ${Math.round(arr[1])}, ${Math.round(arr[2])}, ${alpha})`;
  }

  class ArcReactorRenderer {
    /**
     * Mark IX Precision Avionics 3D Procedural Geodesic / Fibonacci Neural Core.
     * High-DPI perspective-projected 3D mesh, dual orbital rings, 000°-360° degree ticks,
     * and real-time audio harmonic wave filaments with live theme cross-fade.
     */
    constructor(canvas, audioEngine) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.audioEngine = audioEngine;
      this.state = 'idle';
      this.theme = document.documentElement?.dataset?.theme || 'titanium';
      this._cachedThemeKey = '';
      this._cachedTokenPalette = null;
      this.paused = false;
      this.micLevel = 0;
      this.smoothLevel = 0;
      this.rotY = 0;
      this.rotX = 0.28;
      this.orbitA = 0;
      this.orbitB = 1.4;
      this.time = 0;

      const initPal = this._getTargetPalette();
      this.curPrimary = [...initPal.primary];
      this.curSecondary = [...initPal.secondary];
      this.curSignal = [...initPal.signal];

      const isCompact = (canvas.width || 300) <= 240;
      this.isCompact = isCompact;
      const sphere = buildFibonacciSphere(isCompact ? 42 : 68, isCompact ? 0.72 : 0.58);
      this.nodes = sphere.nodes;
      this.edges = sphere.edges;
      this.projected = new Array(this.nodes.length);

      this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;
      this._raf = null;
      this._cssW = canvas.width || (isCompact ? 200 : 420);
      this._cssH = canvas.height || (isCompact ? 200 : 420);
      this._lastDpr = 0;
      this._syncResolution();
    }

    _syncResolution() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = this.canvas.getBoundingClientRect();
      const targetW = rect.width > 40 ? Math.round(rect.width) : this._cssW;
      const targetH = rect.height > 40 ? Math.round(rect.height) : this._cssH;
      if (targetW !== this._cssW || targetH !== this._cssH || dpr !== this._lastDpr) {
        this._cssW = targetW;
        this._cssH = targetH;
        this._lastDpr = dpr;
        this.canvas.width = Math.round(targetW * dpr);
        this.canvas.height = Math.round(targetH * dpr);
      }
      return dpr;
    }

    _getTargetPalette() {
      const domTheme = document.documentElement?.dataset?.theme || this.theme || 'titanium';
      if (domTheme !== this._cachedThemeKey || !this._cachedTokenPalette) {
        this.theme = domTheme;
        this._cachedThemeKey = domTheme;
        this._cachedTokenPalette = readPaletteFromCssTokens();
      }
      return this._cachedTokenPalette[this.state] || this._cachedTokenPalette.idle;
    }

    setTheme(themeName, snapImmediate = false) {
      this.theme = themeName === 'stark_gold' ? 'stark_gold' : 'titanium';
      // Invalidate cache so next frame re-reads :root[data-theme="..."] tokens
      this._cachedThemeKey = '';
      this._cachedTokenPalette = null;
      if (snapImmediate) {
        const pal = this._getTargetPalette();
        this.curPrimary = [...pal.primary];
        this.curSecondary = [...pal.secondary];
        this.curSignal = [...pal.signal];
      }
    }

    setPaused(paused) {
      this.paused = Boolean(paused);
    }

    setState(nextState) {
      this.state = VALID_STATES.has(nextState) ? nextState : 'idle';
    }

    setMicLevel(lvl) {
      this.micLevel = Math.max(0, Math.min(1, Number(lvl) || 0));
    }

    start() {
      if (this._raf) return;
      const tick = () => {
        this.draw();
        this._raf = requestAnimationFrame(tick);
      };
      this._raf = requestAnimationFrame(tick);
    }

    stop() {
      if (this._raf) cancelAnimationFrame(this._raf);
      this._raf = null;
    }

    _drawDegreeRing(ctx, cx, cy, R, primary, signal) {
      const tickCount = 72;
      const outerR = R * 0.96;

      // Hairline outer compass circle
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
      ctx.strokeStyle = rgbStr(primary, 0.14);
      ctx.lineWidth = 0.85;
      ctx.stroke();

      // Precision 000°-360° degree ticks
      for (let i = 0; i < tickCount; i++) {
        const deg = i * 5;
        const rad = (deg * Math.PI) / 180 - Math.PI / 2;
        const isMajor = deg % 90 === 0;
        const isMid = !isMajor && deg % 30 === 0;
        const tickLen = isMajor ? (this.isCompact ? 6 : 10) : isMid ? (this.isCompact ? 4 : 6) : (this.isCompact ? 2 : 3);
        const r0 = outerR - tickLen;
        const r1 = outerR;

        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(rad) * r0, cy + Math.sin(rad) * r0);
        ctx.lineTo(cx + Math.cos(rad) * r1, cy + Math.sin(rad) * r1);
        ctx.strokeStyle = isMajor ? rgbStr(primary, 0.56) : isMid ? rgbStr(primary, 0.32) : rgbStr(primary, 0.14);
        ctx.lineWidth = isMajor ? 1.2 : 0.75;
        ctx.stroke();
      }

      // Rotating azimuth vernier arc & signal pip
      const vernierAngle = this.orbitA * 0.75 - Math.PI / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, outerR + 3, vernierAngle - 0.24, vernierAngle + 0.24);
      ctx.strokeStyle = rgbStr(signal, 0.82);
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Cardinal degree markings (only on main core)
      if (!this.isCompact && R >= 120) {
        ctx.save();
        ctx.font = '500 9px "JetBrains Mono", "Cascadia Code", monospace';
        ctx.fillStyle = rgbStr(primary, 0.44);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const labelR = outerR + 14;
        const labels = [
          { deg: 0, text: '000°' },
          { deg: 90, text: '090°' },
          { deg: 180, text: '180°' },
          { deg: 270, text: '270°' },
        ];
        for (const item of labels) {
          const rad = (item.deg * Math.PI) / 180 - Math.PI / 2;
          ctx.fillText(item.text, cx + Math.cos(rad) * labelR, cy + Math.sin(rad) * labelR);
        }
        ctx.restore();
      }
    }

    _draw3DOrbitalRing(ctx, cx, cy, ringR, tiltX, tiltZ, phaseAngle, color, signal, drawBackOnly) {
      const segs = 64;
      const fov = 3.4;
      const cosTX = Math.cos(tiltX);
      const sinTX = Math.sin(tiltX);
      const cosTZ = Math.cos(tiltZ);
      const sinTZ = Math.sin(tiltZ);

      let prev = null;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2 + phaseAngle;
        let x = Math.cos(a);
        let y = 0;
        let z = Math.sin(a);

        // Tilt around X
        const y1 = y * cosTX - z * sinTX;
        const z1 = y * sinTX + z * cosTX;
        // Tilt around Z
        const x2 = x * cosTZ - y1 * sinTZ;
        const y2 = x * sinTZ + y1 * cosTZ;

        const persp = fov / (fov - z1);
        const sx = cx + x2 * ringR * persp;
        const sy = cy + y2 * ringR * persp;

        if (prev) {
          const avgZ = (prev.z + z1) * 0.5;
          const isBack = avgZ < 0;
          if (isBack === drawBackOnly) {
            const depthAlpha = isBack ? 0.14 : 0.46 + Math.max(0, avgZ) * 0.28;
            ctx.beginPath();
            ctx.moveTo(prev.sx, prev.sy);
            ctx.lineTo(sx, sy);
            ctx.strokeStyle = rgbStr(color, depthAlpha);
            ctx.lineWidth = isBack ? 0.75 : 1.15;
            ctx.stroke();
          }
        }
        // Precision orbital node pip at 0° and 180°
        if (!drawBackOnly && (i === 0 || i === segs / 2) && z1 >= -0.2) {
          ctx.beginPath();
          ctx.arc(sx, sy, this.isCompact ? 1.8 : 2.5, 0, Math.PI * 2);
          ctx.fillStyle = rgbStr(i === 0 ? signal : color, 0.92);
          ctx.fill();
        }
        prev = { sx, sy, z: z1 };
      }
    }

    _drawHarmonicWaves(ctx, cx, cy, R, primary, secondary, spectrumBins, energy) {
      const pts = this.isCompact ? 48 : 84;
      const baseR = R * 0.69;
      const isActiveVoice = this.state === 'listening' || this.state === 'speaking' || energy > 0.06;
      const ampScale = this.state === 'muted' ? 0.015 : isActiveVoice ? 0.11 + energy * 0.24 : 0.028;

      for (let layer = 0; layer < 2; layer++) {
        const col = layer === 0 ? primary : secondary;
        const layerAlpha = layer === 0 ? (isActiveVoice ? 0.56 : 0.22) : (isActiveVoice ? 0.28 : 0.11);
        const freqMult = layer === 0 ? 5 : 9;
        const speed = layer === 0 ? 2.4 : -3.3;

        ctx.beginPath();
        for (let i = 0; i <= pts; i++) {
          const idx = i % pts;
          const theta = (idx / pts) * Math.PI * 2 - Math.PI / 2;
          const bin =
            this.state === 'muted'
              ? 0
              : spectrumBins
                ? spectrumBins[(idx * 2 + layer * 7) % spectrumBins.length] / 255
                : 0;
          const micWave =
            this.state === 'muted'
              ? 0
              : this.micLevel * (0.45 + 0.55 * Math.sin(theta * freqMult + this.time * 6.5));
          const harmonic =
            Math.sin(theta * freqMult + this.time * speed) * 0.5 +
            Math.cos(theta * (freqMult - 2) - this.time * speed * 0.7) * 0.5;
          const radialOffset = (bin * 0.65 + micWave * 0.6 + harmonic * 0.35) * R * ampScale;
          const r = baseR + (layer === 1 ? 5 : 0) + radialOffset;
          const px = cx + Math.cos(theta) * r;
          const py = cy + Math.sin(theta) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.strokeStyle = rgbStr(col, layerAlpha);
        ctx.lineWidth = layer === 0 ? (isActiveVoice ? 1.35 : 0.9) : 0.75;
        ctx.stroke();
      }
    }

    draw() {
      if (this.paused || !this.canvas || this.canvas.offsetParent === null) {
        return;
      }
      const { ctx } = this;
      const dpr = this._syncResolution();
      const w = this._cssW;
      const h = this._cssH;
      const cx = w / 2;
      const cy = h / 2;
      const R = Math.min(w, h) * (this.isCompact ? 0.44 : 0.41);

      // Smooth theme & state RGB cross-fade
      const target = this._getTargetPalette();
      lerpRgb(this.curPrimary, target.primary, 0.11);
      lerpRgb(this.curSecondary, target.secondary, 0.11);
      lerpRgb(this.curSignal, target.signal, 0.12);

      // Audio energy metrics
      const spectrum = this.audioEngine ? this.audioEngine.getSpectrumMetrics() : { level: 0, bins: null };
      const energy = this.state === 'muted' ? 0 : Math.max(this.micLevel, spectrum.level || 0);
      this.smoothLevel += (energy - this.smoothLevel) * 0.22;

      // Angular velocity by state
      const speedMul = this.reducedMotion
        ? 0.08
        : this.state === 'thinking' || this.state === 'autonomous'
          ? 2.2
          : this.state === 'speaking'
            ? 1.55
            : this.state === 'listening'
              ? 1.25
              : this.state === 'muted'
                ? 0.18
                : 0.65;

      this.time += 0.016 * (this.reducedMotion ? 0.25 : 1);
      this.rotY += (0.0055 * speedMul + this.smoothLevel * 0.012);
      this.rotX = 0.28 + Math.sin(this.time * 0.35) * 0.14;
      this.orbitA += 0.009 * speedMul + this.smoothLevel * 0.015;
      this.orbitB -= 0.0115 * speedMul + this.smoothLevel * 0.01;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      // 1. Precision outer degree ring (000°-360°)
      this._drawDegreeRing(ctx, cx, cy, R, this.curPrimary, this.curSignal);

      // 2. Back halves of dual 3D tilted orbital rings
      this._draw3DOrbitalRing(ctx, cx, cy, R * 0.84, 1.08, 0.38, this.orbitA, this.curPrimary, this.curSignal, true);
      this._draw3DOrbitalRing(ctx, cx, cy, R * 0.77, -0.94, -0.52, this.orbitB, this.curSecondary, this.curSignal, true);

      // 3. Real-time radial harmonic waveform filaments
      this._drawHarmonicWaves(ctx, cx, cy, R, this.curPrimary, this.curSecondary, spectrum.bins, this.smoothLevel);

      // 4. 3D Perspective-Projected Fibonacci Geodesic Neural Sphere
      const sphereR = R * (0.49 + this.smoothLevel * 0.055);
      const fov = 3.2;
      const cosY = Math.cos(this.rotY);
      const sinY = Math.sin(this.rotY);
      const cosX = Math.cos(this.rotX);
      const sinX = Math.sin(this.rotX);

      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        // Subtle harmonic surface displacement
        const pulse =
          1 +
          Math.sin(this.time * 2.8 + n.phase) * (0.018 + this.smoothLevel * 0.085);
        const nx = n.x * pulse;
        const ny = n.y * pulse;
        const nz = n.z * pulse;

        // Rotate Y then X
        const x1 = nx * cosY - nz * sinY;
        const z1 = nx * sinY + nz * cosY;
        const y2 = ny * cosX - z1 * sinX;
        const z2 = ny * sinX + z1 * cosX;

        const persp = fov / (fov - z2);
        this.projected[i] = {
          sx: cx + x1 * sphereR * persp,
          sy: cy + y2 * sphereR * persp,
          z: z2,
          persp,
          phase: n.phase,
        };
      }

      // Draw geodesic wireframe edges with depth attenuation
      for (let e = 0; e < this.edges.length; e++) {
        const a = this.projected[this.edges[e][0]];
        const b = this.projected[this.edges[e][1]];
        const avgZ = (a.z + b.z) * 0.5; // -1 (back) .. +1 (front)
        const depth = (avgZ + 1) * 0.5;
        const alpha = 0.055 + depth * depth * (0.34 + this.smoothLevel * 0.24);
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.strokeStyle = rgbStr(this.curPrimary, alpha);
        ctx.lineWidth = avgZ > 0.2 ? 0.9 : 0.55;
        ctx.stroke();
      }

      // Draw crisp neural sphere nodes (back-to-front intensity)
      const isProcessing = this.state === 'thinking' || this.state === 'autonomous' || this.state === 'connecting';
      for (let i = 0; i < this.projected.length; i++) {
        const p = this.projected[i];
        const depth = (p.z + 1) * 0.5;
        const radius = (this.isCompact ? 0.9 : 1.1) + depth * (this.isCompact ? 1.0 : 1.45);
        const fire = isProcessing && Math.sin(this.time * 7 + p.phase * 3) > 0.78;
        const col = fire ? this.curSignal : depth > 0.65 ? this.curSecondary : this.curPrimary;
        const alpha = fire ? 0.95 : 0.16 + depth * depth * 0.78;

        ctx.beginPath();
        ctx.arc(p.sx, p.sy, fire ? radius * 1.25 : radius, 0, Math.PI * 2);
        ctx.fillStyle = rgbStr(col, alpha);
        ctx.fill();
      }

      // Precision Leica/Avionics focal reticle at center (no blurry radial ball)
      const retR = this.isCompact ? 5 : 8;
      ctx.strokeStyle = rgbStr(this.curSignal, 0.52);
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(cx, cy, retR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - retR - 4, cy);
      ctx.lineTo(cx - retR + 2, cy);
      ctx.moveTo(cx + retR - 2, cy);
      ctx.lineTo(cx + retR + 4, cy);
      ctx.moveTo(cx, cy - retR - 4);
      ctx.lineTo(cx, cy - retR + 2);
      ctx.moveTo(cx, cy + retR - 2);
      ctx.lineTo(cx, cy + retR + 4);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, 1.8 + this.smoothLevel * 1.4, 0, Math.PI * 2);
      ctx.fillStyle = rgbStr(this.curSecondary, 0.92);
      ctx.fill();

      // 5. Front halves of dual 3D tilted orbital rings (true 3D occlusion!)
      this._draw3DOrbitalRing(ctx, cx, cy, R * 0.84, 1.08, 0.38, this.orbitA, this.curPrimary, this.curSignal, false);
      this._draw3DOrbitalRing(ctx, cx, cy, R * 0.77, -0.94, -0.52, this.orbitB, this.curSecondary, this.curSignal, false);

      ctx.restore();
    }
  }

  window.ArcReactorRenderer = ArcReactorRenderer;
})();
