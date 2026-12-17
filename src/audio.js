// TRENCHLINE v0.2 — fully procedural WebAudio soundscape + adaptive score. No audio files.
//
// Signal flow (built once in init()):
//
//   one-shot SFX ──► per-shot saturation (WaveShaper) ─┬─► sfx bus ─┐
//                                                      ├─► valley IR (1.6 s) ──► sfx bus
//                                                      └─► short IR (0.42 s) ──► sfx bus
//   ambient bed (wind / drone / hiss) ─────────────────────────────► sfx bus
//
//   score layers ──► music dry sum ───────────────────────────────┐
//                 └─► hall IR send (2.9 s) ──► wet return ────────┤
//                                                                 ▼
//        musicComp ─► musicLP (duck filter) ─► musicOut (0.24) ─► master (0.62, mute)
//                                                                 ▼
//        masterComp ─► soft limiter (max ≈ 0.90) ─► destination
//
// Score: D minor, 80 BPM, 16 bars (48 s) loop, 10 cross-fading layers. A look-ahead
// setInterval scheduler (80 ms tick / 1.6 s horizon) keeps time when rAF is paused or
// the tab is throttled; layers are AudioParams, so intensity / duck changes are heard
// immediately even for notes that were already scheduled.
//
// v0.1 API kept: init, resume, toggleMute, setMuted, shot, dryFire, reload, hitMarker,
//   playerHit, enemyShot, impact, footstep, bandage, ui, radio, victory, death,
//   setAmbienceVolume.
// v0.2 added: pistolShot, meleeSwing, meleeHit, weaponSwitch, jump, land, resupply,
//   bossAlert, setMusicIntensity, setMusicDucked, setMusicEnabled, updateMusic, dispose.

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const rand = (a, b) => a + Math.random() * (b - a);

// ─────────────────────────────────────────────────────────────────────────────
// Score data — D minor, 80 BPM, 16-bar loop
// ─────────────────────────────────────────────────────────────────────────────
const MUSIC_BPM = 80;
const MUSIC_BEAT = 60 / MUSIC_BPM;        // 0.75 s
const MUSIC_BAR = MUSIC_BEAT * 4;         // 3.0 s
const MUSIC_STEP = MUSIC_BEAT / 4;        // 0.1875 s (16th)
const MUSIC_BARS = 16;
const MUSIC_STEPS = MUSIC_BARS * 16;      // 256 sixteenths → 48 s loop
const MUSIC_VOLUME = 0.23;                // dedicated music bus level (contract: 0.18–0.28)
const MUSIC_DUCK = 0.35;                  // pause duck factor
const MUSIC_LOOKAHEAD = 1.6;              // seconds scheduled ahead (survives 1 s throttling)

// Voicings use MIDI note numbers. bass = lowest string root, pad = low string chord,
// high = tremolo violins, ost = ostinato root, third = semitones for the ostinato fill,
// brass = boss-layer power chord.
const CHORDS = {
  Dm: { bass: 38, pad: [38, 45, 50, 53, 57], high: [62, 69], ost: 50, third: 3, brass: [50, 57, 62] },
  Bb: { bass: 34, pad: [34, 46, 50, 53, 58], high: [62, 65], ost: 46, third: 4, brass: [46, 53, 58, 62] },
  F: { bass: 41, pad: [41, 48, 53, 57, 60], high: [60, 65, 69], ost: 53, third: 4, brass: [53, 60, 65] },
  A: { bass: 33, pad: [33, 45, 52, 57, 61], high: [61, 64, 69], ost: 45, third: 4, brass: [45, 52, 57, 61] },
  C: { bass: 36, pad: [36, 43, 48, 52, 55], high: [60, 64, 67], ost: 48, third: 4, brass: [48, 55, 60, 64] },
  Gm: { bass: 43, pad: [43, 50, 55, 58, 62], high: [62, 67, 70], ost: 55, third: 3, brass: [43, 50, 55, 58] },
};

// Dm – Bb – F – A | Dm – Bb – F – C | Dm – Bb – Gm – A | Bb – F – Gm – A
const PROGRESSION = ['Dm', 'Bb', 'F', 'A', 'Dm', 'Bb', 'F', 'C', 'Dm', 'Bb', 'Gm', 'A', 'Bb', 'F', 'Gm', 'A'];

// Full horn theme: [beatInBar, midi, durBeats]
const THEME = [
  [[0, 57, 1.5], [1.5, 62, 0.5], [2, 65, 1.0], [3, 64, 1.0]],
  [[0, 62, 2.0], [2, 60, 1.0], [3, 58, 1.0]],
  [[0, 60, 1.0], [1, 65, 1.0], [2, 64, 0.5], [2.5, 62, 0.5], [3, 60, 1.0]],
  [[0, 57, 1.0], [1, 61, 1.0], [2, 64, 2.0]],
  [[0, 62, 1.5], [1.5, 65, 0.5], [2, 69, 2.0]],
  [[0, 67, 1.0], [1, 65, 1.0], [2, 62, 2.0]],
  [[0, 60, 1.0], [1, 65, 1.0], [2, 64, 1.0], [3, 60, 1.0]],
  [[0, 62, 1.0], [1, 64, 1.0], [2, 60, 2.0]],
  [[0, 57, 1.5], [1.5, 62, 0.5], [2, 65, 1.0], [3, 64, 1.0]],
  [[0, 62, 2.0], [2, 60, 1.0], [3, 58, 1.0]],
  [[0, 58, 1.0], [1, 62, 1.0], [2, 67, 1.0], [3, 65, 1.0]],
  [[0, 64, 1.5], [1.5, 61, 0.5], [2, 57, 2.0]],
  [[0, 65, 1.5], [1.5, 62, 0.5], [2, 58, 2.0]],
  [[0, 60, 1.0], [1, 65, 1.0], [2, 69, 1.5], [3.5, 67, 0.5]],
  [[0, 67, 1.0], [1, 65, 1.0], [2, 62, 1.0], [3, 58, 1.0]],
  [[0, 57, 1.5], [1.5, 61, 0.5], [2, 64, 2.0]],
];

// Sparse, darker solo-horn line for intensity 0 (exploration).
const SOLO = [
  [[0, 62, 2.2], [2.25, 65, 1.5]],
  [[0, 62, 2.4], [2.5, 60, 1.4]],
  [[0, 60, 2.2], [2.25, 57, 1.6]],
  [[0, 57, 2.0], [2.1, 61, 1.7]],
  [[0, 62, 2.4], [2.5, 69, 1.4]],
  [[0, 65, 2.4], [2.5, 62, 1.4]],
  [[0, 60, 2.2], [2.25, 65, 1.6]],
  [[0, 64, 2.4], [2.5, 60, 1.4]],
  [[0, 57, 2.2], [2.25, 62, 0.7], [3.05, 65, 0.9]],
  [[0, 62, 2.4], [2.5, 60, 0.7], [3.25, 58, 0.7]],
  [[0, 62, 1.9], [2.0, 67, 1.9]],
  [[0, 64, 2.0], [2.05, 61, 0.9], [3.0, 57, 0.9]],
  [[0, 65, 2.4], [2.5, 62, 1.4]],
  [[0, 60, 2.0], [2.05, 65, 0.9], [3.0, 69, 0.9]],
  [[0, 67, 2.4], [2.5, 62, 1.4]],
  [[0, 64, 2.0], [2.05, 61, 0.9], [3.0, 57, 1.0]],
];

// Marching snare, 16th grid, 4-bar phrase. Weights: 0 = rest, 1 = accent, 0.2–0.4 = ghost.
const SNARE_PATTERNS = [
  [0, 0, 0, 0, 1.0, 0, 0.32, 0, 0, 0, 0, 0, 0.9, 0, 0.36, 0.22],
  [0, 0, 0, 0, 0.9, 0, 0.32, 0, 0, 0, 0, 0, 0.95, 0, 0.36, 0.24],
  [0, 0, 0, 0, 1.0, 0, 0.3, 0.18, 0, 0, 0, 0, 0.9, 0, 0.34, 0.22],
  [0, 0, 0, 0, 1.0, 0, 0.32, 0, 0, 0, 0.22, 0.28, 0.9, 0.26, 0.36, 0.44],
];

// Field drum / low drum, 16th grid.
const KICK_PATTERNS = [
  [1.0, 0, 0, 0, 0, 0, 0.5, 0, 0.8, 0, 0, 0, 0, 0, 0.42, 0],
  [1.0, 0, 0, 0, 0, 0, 0.45, 0, 0.82, 0, 0, 0, 0, 0, 0.4, 0],
  [1.0, 0, 0, 0, 0, 0, 0.5, 0, 0.78, 0, 0, 0, 0, 0.32, 0, 0],
  [1.0, 0, 0, 0, 0, 0, 0.5, 0, 0.82, 0, 0, 0, 0, 0.36, 0.46, 0.36],
];

// Boss-layer double-time snare (16th grid).
const BATTLE_SNARE = [0.55, 0.22, 0.36, 0.2, 0.85, 0.22, 0.36, 0.2, 0.55, 0.22, 0.36, 0.2, 0.9, 0.22, 0.4, 0.3];

// layer: [explore, combat, boss] gain, reverb send.
const LAYER_SPEC = {
  pad: { gain: [0.36, 0.42, 0.55], send: 0.5 },
  solo: { gain: [0.6, 0.0, 0.0], send: 0.8 },
  theme: { gain: [0.0, 1.0, 1.0], send: 0.68 },
  ost: { gain: [0.0, 0.85, 0.95], send: 0.26 },
  high: { gain: [0.0, 0.5, 0.9], send: 0.65 },
  brass: { gain: [0.0, 0.0, 1.3], send: 0.55 },
  snare: { gain: [0.0, 1.02, 1.08], send: 0.36 },
  kick: { gain: [0.28, 0.88, 1.0], send: 0.16 },
  battle: { gain: [0.0, 0.0, 1.5], send: 0.32 },
  amb: { gain: [0.36, 0.36, 0.46], send: 0.2 },
};

// ─────────────────────────────────────────────────────────────────────────────
// AudioEngine
// ─────────────────────────────────────────────────────────────────────────────
export class AudioEngine {
  constructor(options = {}) {
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.brownBuffer = null;
    this.muted = false;
    this.started = false;
    this.volume = 0.62;
    this.ambientGain = null;
    this._ambienceVolume = 0.085;
    this._externalCtx = (options && options.context) || null; // optional: injected AudioContext / OfflineAudioContext
    this._offline = false;
    this._disposed = false;

    // Music state (kept even before init so setters can be called early).
    this.musicEnabled = true;
    this.musicDucked = false;
    this.musicIntensity = 0;
    this._musicSuppressed = false;
    this._musicSuppressedAt = -1e9;
    this._musicReady = false;
    this._musicTimer = null;
    this._musicNextTime = 0;
    this._musicNextStep = 0;
    this._musicStart = 0;
    this.musicScheduledSteps = 0;
    this.musicLoopCount = 0;
    this.music = null;
    this.musicOut = null;

    // Shared buffers / curves (created once).
    this.valleyIR = null;
    this.shortIR = null;
    this.hallIR = null;
    this.satCurve = null;
    this.limitCurve = null;

    this._lastError = null;
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────

  init(externalContext) {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.resume();
      return;
    }
    const HostWin = typeof window !== 'undefined' ? window : null;
    const AC = HostWin ? (HostWin.AudioContext || HostWin.webkitAudioContext) : null;
    const ctx = externalContext || this._externalCtx || (AC ? new AC() : null);
    if (!ctx) return;
    this.ctx = ctx;
    this._disposed = false;
    this._offline = typeof ctx.startRendering === 'function';
    this._musicSuppressed = false;
    this._musicSuppressedAt = -1e9;

    this._buildBuffers();
    this._buildGraph();
    this._startAmbience();
    this._initMusic();
    this.started = true;

    if (this._offline) {
      const endT = (ctx.length ? ctx.length / ctx.sampleRate : 8) - 0.03;
      this._scheduleMusicUntil(endT);
    } else {
      this._musicTick();
      if (!this._musicTimer) this._musicTimer = setInterval(() => this._musicTick(), 80);
    }
    if (!this._offline && ctx.state === 'suspended') this.resume();
  }

  resume() {
    if (!this.ctx) return;
    try {
      if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
        const p = this.ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) { /* ignore */ }
    if (!this._offline && this._musicReady && !this._musicTimer && !this._disposed) {
      this._musicTimer = setInterval(() => this._musicTick(), 80);
    }
  }

  dispose() {
    this._disposed = true;
    if (this._musicTimer) {
      clearInterval(this._musicTimer);
      this._musicTimer = null;
    }
    this._musicReady = false;
    try { if (this.master) this.master.disconnect(); } catch (e) { /* ignore */ }
    try {
      if (this.ctx && this.ctx.state !== 'closed' && typeof this.ctx.close === 'function' && !this._offline) {
        const p = this.ctx.close();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) { /* ignore */ }
  }

  // ── graph & shared assets ──────────────────────────────────────────────────

  _makeSoftCurve(threshold, maxOut, n = 4097) {
    // Transparent below `threshold`, smooth tanh knee above, hard ceiling at f(1) < maxOut.
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      const a = Math.abs(x);
      let y;
      if (a <= threshold) y = a;
      else y = threshold + (maxOut - threshold) * Math.tanh((a - threshold) / (maxOut - threshold));
      c[i] = x < 0 ? -y : y;
    }
    return c;
  }

  _buildBuffers() {
    const ctx = this.ctx;
    const sr = ctx.sampleRate;

    // 3 s of white noise — reused by every noise voice (guns, foley, drums, ambience).
    const wn = Math.floor(sr * 3);
    const white = ctx.createBuffer(1, wn, sr);
    const wd = white.getChannelData(0);
    for (let i = 0; i < wn; i++) wd[i] = Math.random() * 2 - 1;
    this.noiseBuffer = white;

    // 4 s of brown-ish noise for rumble beds and low thumps.
    const bn = Math.floor(sr * 4);
    const brown = ctx.createBuffer(1, bn, sr);
    const bd = brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < bn; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      bd[i] = clamp(last * 3.6, -1, 1);
    }
    this.brownBuffer = brown;

    // Convolution IRs are generated ONCE and shared by every voice.
    this.valleyIR = this._makeIR('valley');
    this.shortIR = this._makeIR('short');
    this.hallIR = this._makeIR('hall');

    // Warm asymmetric-ish saturation for gunshot stacks; transparent soft limiter at output.
    this.satCurve = this._makeSoftCurve(0.5, 1.0);
    // Transparent up to 0.6, soft knee above; endpoint f(1)=0.842 so even with 2x
    // oversampling ringing the signal stays well below full scale.
    this.limitCurve = this._makeSoftCurve(0.6, 0.9);
  }

  _makeIR(kind) {
    const ctx = this.ctx;
    const sr = ctx.sampleRate;
    let dur, pre, decay, lpCoef, build, echoes;
    if (kind === 'valley') {
      // Open valley: slow diffuse tail + 5 discrete hill slaps (0.07–0.68 s).
      dur = 1.6; pre = 0.022; decay = 0.38; lpCoef = 0.26; build = 0.012;
      echoes = [
        [0.068, 0.85, 0.055, 380],
        [0.155, 0.55, 0.07, 270],
        [0.285, 0.36, 0.085, 210],
        [0.46, 0.22, 0.11, 160],
        [0.68, 0.12, 0.14, 120],
      ];
    } else if (kind === 'short') {
      // Tight pistol/report space: ~0.42 s with two early slaps.
      dur = 0.42; pre = 0.008; decay = 0.1; lpCoef = 0.35; build = 0.004;
      echoes = [
        [0.026, 0.7, 0.03, 520],
        [0.068, 0.4, 0.04, 330],
        [0.125, 0.2, 0.05, 250],
      ];
    } else {
      // Score hall: long dark wash, few early reflections.
      dur = 2.9; pre = 0.04; decay = 0.8; lpCoef = 0.14; build = 0.06;
      echoes = [
        [0.052, 0.25, 0.05, 260],
        [0.105, 0.18, 0.06, 200],
        [0.17, 0.12, 0.07, 150],
      ];
    }
    const n = Math.ceil(sr * dur);
    const buf = ctx.createBuffer(2, n, sr);
    const preN = Math.floor(pre * sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = preN; i < n; i++) {
        const tt = (i - preN) / sr;
        const env = (1 - Math.exp(-tt / build)) * Math.exp(-tt / decay);
        const w = Math.random() * 2 - 1;
        lp += lpCoef * (w - lp);
        d[i] = lp * env;
      }
      for (const e of echoes) {
        const delay = e[0] + (ch ? 0.0045 : 0);
        const amp = e[1];
        const len = e[2];
        const cutoff = e[3];
        const st = preN + Math.floor(delay * sr);
        const en = Math.floor(len * sr);
        let l = 0;
        const k = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
        for (let i = 0; i < en && st + i < n; i++) {
          const u = i / en;
          l += k * ((Math.random() * 2 - 1) - l);
          d[st + i] += l * Math.pow(1 - u, 2.0) * amp;
        }
      }
      // Normalise each channel to unit energy so the send gain maps directly to wet level.
      let energy = 0;
      for (let i = 0; i < n; i++) energy += d[i] * d[i];
      const sc = energy > 0 ? 1 / Math.sqrt(energy) : 0;
      for (let i = 0; i < n; i++) d[i] *= sc;
    }
    return buf;
  }

  _buildGraph() {
    const ctx = this.ctx;

    // Master: volume/mute gain → gentle bus compressor → transparent soft limiter.
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;

    this.masterComp = ctx.createDynamicsCompressor();
    this.masterComp.threshold.value = -8;
    this.masterComp.knee.value = 8;
    this.masterComp.ratio.value = 4;
    this.masterComp.attack.value = 0.004;
    this.masterComp.release.value = 0.2;

    this.limiter = ctx.createWaveShaper();
    this.limiter.curve = this.limitCurve;
    // No oversampling on the safety limiter: its output can then never exceed the curve
    // endpoint (0.861), whereas 2x up/down-sampling ringing can overshoot clamped peaks.
    this.limiter.oversample = 'none';

    this.master.connect(this.masterComp);
    this.masterComp.connect(this.limiter);
    this.limiter.connect(ctx.destination);

    // SFX bus (foley, guns' dry + reverb returns, ambient wind).
    this.sfx = ctx.createGain();
    this.sfx.gain.value = 0.95;
    this.sfx.connect(this.master);

    // Shared convolvers for gun tails / foley / score (created once).
    this.valleyConvolver = ctx.createConvolver();
    this.valleyConvolver.normalize = false;
    this.valleyConvolver.buffer = this.valleyIR;
    this.valleyReturn = ctx.createGain();
    this.valleyReturn.gain.value = 0.9;
    this.valleyConvolver.connect(this.valleyReturn);
    this.valleyReturn.connect(this.sfx);

    this.shortConvolver = ctx.createConvolver();
    this.shortConvolver.normalize = false;
    this.shortConvolver.buffer = this.shortIR;
    this.shortReturn = ctx.createGain();
    this.shortReturn.gain.value = 0.9;
    this.shortConvolver.connect(this.shortReturn);
    this.shortReturn.connect(this.sfx);
  }

  _startAmbience() {
    const ctx = this.ctx;
    // Low dusty wind bed.
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 280;
    lp.Q.value = 0.45;
    const g = ctx.createGain();
    g.gain.value = this._ambienceVolume;
    this.ambientGain = g;
    src.connect(lp);
    lp.connect(g);
    g.connect(this.sfx);
    src.start();

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.08;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.028;
    lfo.connect(lfoGain);
    lfoGain.connect(g.gain);
    lfo.start();

    // Distant low drone with slow beating.
    const drone = ctx.createOscillator();
    drone.type = 'sawtooth';
    drone.frequency.value = 42;
    const df = ctx.createBiquadFilter();
    df.type = 'lowpass';
    df.frequency.value = 96;
    const dg = ctx.createGain();
    dg.gain.value = 0.016;
    drone.connect(df);
    df.connect(dg);
    dg.connect(this.sfx);
    drone.start();

    // Quiet cold-air hiss.
    const hiss = ctx.createBufferSource();
    hiss.buffer = this.noiseBuffer;
    hiss.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 1700;
    hp.Q.value = 0.35;
    const hg = ctx.createGain();
    hg.gain.value = 0.007;
    hiss.connect(hp);
    hp.connect(hg);
    hg.connect(this.sfx);
    hiss.start();

    this._ambientNodes = [src, hiss, drone, lfo];
  }

  // ── primitives (shared by SFX and score) ───────────────────────────────────

  _setAdsr(p, t, peak, a, d, s, holdEnd, r) {
    const pk = Math.max(0.0002, peak);
    const attack = Math.max(0.004, a);
    p.setValueAtTime(0.0001, t);
    p.linearRampToValueAtTime(pk, t + attack);
    let c = t + attack;
    if (d > 0) {
      p.linearRampToValueAtTime(Math.max(0.0002, pk * s), c + d);
      c += d;
    }
    const he = Math.max(c + 0.008, holdEnd);
    p.setValueAtTime(Math.max(0.0002, pk * s), he);
    p.linearRampToValueAtTime(0.0001, he + Math.max(0.02, r));
  }

  _setDecay(p, t, peak, attack, end) {
    const pk = Math.max(0.0002, peak);
    const a = Math.max(0.0004, Math.min(attack, Math.max(0.0005, end - t - 0.01)));
    p.setValueAtTime(0.0001, t);
    p.exponentialRampToValueAtTime(pk, t + a);
    p.exponentialRampToValueAtTime(0.0001, Math.max(t + a + 0.008, end));
  }

  // Filtered noise burst. Absolute start time t. `dest` defaults to the SFX bus.
  _nz(t, o = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const dest = o.dest || this.sfx;
    const dur = Math.max(0.008, o.dur ?? 0.1);
    const gain = Math.max(0.0002, o.gain ?? 0.2);
    const attack = Math.min(dur * 0.9, Math.max(0.0003, o.attack ?? 0.002));
    const hold = Math.min(Math.max(0, o.hold || 0), Math.max(0, dur - attack - 0.004));
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.playbackRate.value = (o.rate ?? 1) * (0.94 + Math.random() * 0.12);
    const f = ctx.createBiquadFilter();
    f.type = o.type || 'bandpass';
    f.frequency.setValueAtTime(Math.max(25, o.freq ?? 1000), t);
    if (o.freqEnd) {
      const sw = Math.min(dur, o.sweepTime ?? dur * 0.8);
      f.frequency.exponentialRampToValueAtTime(Math.max(25, o.freqEnd), t + Math.max(0.01, sw));
    }
    f.Q.value = o.q ?? 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    if ((o.attackCurve || 'exp') === 'linear') {
      g.gain.linearRampToValueAtTime(gain, t + attack);
    } else {
      g.gain.exponentialRampToValueAtTime(gain, t + attack);
    }
    if (hold > 0) g.gain.setValueAtTime(gain, t + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = src;
    node.connect(f);
    node = f;
    if (o.pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(clamp(o.pan, -1, 1), t);
      node.connect(p);
      node = p;
    }
    node.connect(g);
    g.connect(dest);
    src.start(t, Math.random() * 2.2, dur + 0.06);
  }

  // Pitch-swept oscillator with percussive (or linear-attack) envelope.
  _osc(t, o = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const dest = o.dest || this.sfx;
    const dur = Math.max(0.012, o.dur ?? 0.2);
    const gain = Math.max(0.0002, o.gain ?? 0.2);
    const attack = Math.min(dur * 0.8, Math.max(0.0003, o.attack ?? 0.002));
    const hold = Math.min(Math.max(0, o.hold || 0), Math.max(0, dur - attack - 0.004));
    const osc = ctx.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(15, o.freq ?? 440), t);
    if (o.detune) osc.detune.value = o.detune;
    if (o.freqEnd) {
      const sw = o.sweepTime ?? dur * 0.75;
      osc.frequency.exponentialRampToValueAtTime(Math.max(15, o.freqEnd), t + Math.max(0.01, Math.min(dur, sw)));
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    if ((o.attackCurve || 'exp') === 'linear') {
      g.gain.linearRampToValueAtTime(gain, t + attack);
    } else {
      g.gain.exponentialRampToValueAtTime(gain, t + attack);
    }
    if (hold > 0) g.gain.setValueAtTime(gain, t + attack + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = osc;
    if (o.pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(clamp(o.pan, -1, 1), t);
      node.connect(p);
      node = p;
    }
    node.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + dur + 0.06);
  }

  // Output node for foley that should feed both the dry SFX bus and a convolution send.
  _wetOut(amount = 0.12, which = 'short') {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 1;
    out.connect(this.sfx);
    if (amount > 0) {
      const s = ctx.createGain();
      s.gain.value = amount;
      out.connect(s);
      s.connect(which === 'valley' ? this.valleyConvolver : this.shortConvolver);
    }
    return out;
  }

  // ── gunshots ───────────────────────────────────────────────────────────────

  // Per-shot chain: mix → drive → soft saturation → gain → [distance lowpass] → pan →
  // dry to SFX + wet send to valley (rifle) or short (pistol) convolution. Returns mix.
  _shotChain(short, wet, gain, pan, cutoff) {
    const ctx = this.ctx;
    const mix = ctx.createGain();
    mix.gain.value = 1;
    const drive = ctx.createGain();
    drive.gain.value = 2.0;
    const shaper = ctx.createWaveShaper();
    shaper.curve = this.satCurve;
    shaper.oversample = '2x';
    const post = ctx.createGain();
    post.gain.value = gain;
    mix.connect(drive);
    drive.connect(shaper);
    shaper.connect(post);
    let node = post;
    if (cutoff > 0 && cutoff < 18000) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = cutoff;
      lp.Q.value = 0.55;
      node.connect(lp);
      node = lp;
    }
    if (ctx.createStereoPanner && Math.abs(pan) > 0.003) {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(pan, -1, 1);
      node.connect(p);
      node = p;
    }
    node.connect(this.sfx);
    const send = ctx.createGain();
    send.gain.value = wet;
    node.connect(send);
    send.connect(short ? this.shortConvolver : this.valleyConvolver);
    return mix;
  }

  // M1 Garand: transient crack → barrel/chamber blast → chest thump → wood knock →
  // mechanical op-rod → 1.4 s valley convolution tail. No pure sine "beep" in the top end.
  _fireRifle(o = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + 0.004;
    const gain = o.gain ?? 1;
    const pan = clamp(o.pan || 0, -1, 1);
    const wet = o.wet ?? 0.3;
    const crack = o.crack ?? 1;
    const body = o.body ?? 1;
    const low = o.low ?? 1;
    const mech = o.mech ?? 1;
    const mix = this._shotChain(false, wet, 1.25 * gain, pan, o.cutoff || 0);
    const r = () => 1 + (Math.random() * 2 - 1) * 0.07;

    // 1) muzzle transient — ultra-short broadband crack + presence snap.
    this._nz(t, { dest: mix, dur: 0.028, gain: 0.9 * crack, type: 'highpass', freq: 1500 * r(), q: 0.5, attack: 0.0006 });
    this._nz(t + 0.001, { dest: mix, dur: 0.013, gain: 0.55 * crack, type: 'bandpass', freq: 3600 * r(), q: 0.9, attack: 0.0005 });

    // 2) barrel / chamber blast body — a mid-band noise sweep, not a tone.
    this._nz(t + 0.002, { dest: mix, dur: 0.15, gain: 0.78 * body, type: 'bandpass', freq: 640 * r(), freqEnd: 190 * r(), q: 0.55, attack: 0.003, sweepTime: 0.12 });
    this._nz(t + 0.004, { dest: mix, dur: 0.24, gain: 0.46 * body, type: 'bandpass', freq: 310 * r(), q: 0.8, attack: 0.005 });

    // 3) chest thump — 110→43 Hz sine sweep + low triangle + low rumble noise.
    this._osc(t + 0.003, { dest: mix, type: 'sine', freq: 112 * r(), freqEnd: 43, dur: 0.25, gain: 0.95 * low, attack: 0.004, sweepTime: 0.16 });
    this._osc(t + 0.005, { dest: mix, type: 'triangle', freq: 74 * r(), freqEnd: 36, dur: 0.31, gain: 0.38 * low, attack: 0.006, sweepTime: 0.22 });
    this._nz(t + 0.004, { dest: mix, dur: 0.21, gain: 0.52 * low, type: 'lowpass', freq: 190 * r(), freqEnd: 65, q: 0.7, attack: 0.004, sweepTime: 0.16 });

    // 4) wooden knock of the stock / chamber.
    this._osc(t + 0.004, { dest: mix, type: 'triangle', freq: 195 * r(), freqEnd: 86, dur: 0.065, gain: 0.32 * body, attack: 0.002, sweepTime: 0.05 });

    // 5) mechanical action — op-rod / bolt / clip ping, quiet but gives "real gun" texture.
    this._nz(t + 0.053, { dest: mix, dur: 0.032, gain: 0.16 * mech, type: 'bandpass', freq: 2500 * r(), q: 2.2, attack: 0.001 });
    this._osc(t + 0.054, { dest: mix, type: 'triangle', freq: 1380 * r(), freqEnd: 900, dur: 0.03, gain: 0.05 * mech, attack: 0.001, sweepTime: 0.025 });
    this._nz(t + 0.112, { dest: mix, dur: 0.04, gain: 0.12 * mech, type: 'bandpass', freq: 1900 * r(), q: 2.8, attack: 0.001 });
    this._osc(t + 0.32, { dest: mix, type: 'sine', freq: 2380 * r(), dur: 0.12, gain: 0.022 * mech, attack: 0.004 });
  }

  // M1911: short, crisp, mid-forward, little low end, 0.42 s short convolver.
  _firePistol(o = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + 0.004;
    const gain = o.gain ?? 1;
    const pan = clamp(o.pan || 0, -1, 1);
    const wet = o.wet ?? 0.22;
    const mix = this._shotChain(true, wet, 1.35 * gain, pan, o.cutoff || 0);
    const r = () => 1 + (Math.random() * 2 - 1) * 0.07;

    // Crack + snap.
    this._nz(t, { dest: mix, dur: 0.02, gain: 0.95, type: 'highpass', freq: 2400 * r(), q: 0.5, attack: 0.0005 });
    this._nz(t + 0.0005, { dest: mix, dur: 0.01, gain: 0.62, type: 'bandpass', freq: 4300 * r(), q: 1.1, attack: 0.0004 });
    // Short mid body.
    this._nz(t + 0.0015, { dest: mix, dur: 0.075, gain: 0.72, type: 'bandpass', freq: 1050 * r(), freqEnd: 380 * r(), q: 0.6, attack: 0.002, sweepTime: 0.055 });
    this._nz(t + 0.003, { dest: mix, dur: 0.12, gain: 0.38, type: 'bandpass', freq: 470 * r(), q: 0.9, attack: 0.004 });
    // Lighter thump than the rifle (165→68 Hz, 0.11 s).
    this._osc(t + 0.002, { dest: mix, type: 'sine', freq: 165 * r(), freqEnd: 68, dur: 0.115, gain: 0.68, attack: 0.003, sweepTime: 0.07 });
    this._nz(t + 0.003, { dest: mix, dur: 0.1, gain: 0.3, type: 'lowpass', freq: 240 * r(), freqEnd: 80, q: 0.7, attack: 0.003, sweepTime: 0.07 });
    // Slide cycling.
    this._nz(t + 0.033, { dest: mix, dur: 0.028, gain: 0.2, type: 'bandpass', freq: 2550 * r(), q: 2.4, attack: 0.001 });
    this._osc(t + 0.034, { dest: mix, type: 'triangle', freq: 1480 * r(), freqEnd: 800, dur: 0.028, gain: 0.06, attack: 0.001, sweepTime: 0.02 });
    this._nz(t + 0.074, { dest: mix, dur: 0.024, gain: 0.16, type: 'bandpass', freq: 3300 * r(), q: 3.0, attack: 0.001 });
  }

  // Player rifle. Kept name for v0.1 callers.
  shot() {
    if (!this.ctx) return;
    this._fireRifle({ gain: 1, wet: 0.3 });
  }

  pistolShot() {
    if (!this.ctx) return;
    this._firePistol({ gain: 1, wet: 0.22 });
  }

  // Enemy rifle: same layers, attenuated + low-passed with distance, more reverb and a
  // softer crack when far away, panned to the shooter.
  enemyShot(distance = 20, pan = 0) {
    if (!this.ctx) return;
    const d = Math.max(1, Number(distance) || 20);
    const gain = clamp(22 / (d + 15), 0.1, 0.82);
    const cutoff = clamp(9200 * Math.exp(-d / 42) + 1100, 1100, 8500);
    const wet = 0.26 + Math.min(0.38, d / 140);
    const crack = clamp(1.15 - d / 55, 0.22, 1);
    this._fireRifle({ gain, pan, cutoff, wet, crack, low: 1.05, body: 1.0, mech: 0.55 });
  }

  dryFire() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.003;
    this._nz(t, { dur: 0.022, gain: 0.72, type: 'bandpass', freq: 2300, q: 3.2, attack: 0.0008 });
    this._osc(t, { type: 'triangle', freq: 980, freqEnd: 520, dur: 0.035, gain: 0.4, attack: 0.0008 });
    this._nz(t + 0.012, { dur: 0.045, gain: 0.18, type: 'bandpass', freq: 4200, q: 2.2, attack: 0.002 });
  }

  reload(duration = 1.9) {
    if (!this.ctx) return;
    const d = Math.max(0.6, Number(duration) || 1.9);
    const t = this.ctx.currentTime + 0.005;
    const out = this._wetOut(0.08, 'short');
    const marks = [0.14, Math.min(0.52, d * 0.27), Math.min(0.95, d * 0.5), Math.max(0.62, d - 0.28)];
    marks.forEach((m, i) => {
      const tt = t + m;
      const f = [1450, 1700, 1250, 1950][i];
      this._nz(tt, { dest: out, dur: 0.055, gain: 0.28 + (i === 3 ? 0.1 : 0), type: 'bandpass', freq: f, q: 2.6, attack: 0.0015 });
      this._osc(tt, { dest: out, type: 'triangle', freq: 420 + i * 65, freqEnd: 190 + i * 18, dur: 0.07, gain: 0.1, attack: 0.001 });
    });
    // Clip / spring slide and final bolt slam.
    this._nz(t + 0.2, { dest: out, dur: 0.3, gain: 0.06, type: 'bandpass', freq: 900, q: 0.5, attack: 0.06, attackCurve: 'linear' });
    this._osc(t + marks[3] + 0.04, { dest: out, type: 'triangle', freq: 150, freqEnd: 70, dur: 0.09, gain: 0.16, attack: 0.002 });
  }

  hitMarker(kill = false, headshot = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.002;
    const base = headshot ? 1760 : 1300;
    this._osc(t, { type: 'triangle', freq: base, freqEnd: base * 0.86, dur: 0.06, gain: 0.17, attack: 0.001 });
    this._nz(t, { dur: 0.012, gain: 0.07, type: 'highpass', freq: 3500, q: 0.5, attack: 0.0005 });
    if (kill) {
      this._osc(t + 0.06, { type: 'sine', freq: base * 0.66, dur: 0.14, gain: 0.14, attack: 0.002 });
      this._osc(t + 0.06, { type: 'triangle', freq: base * 0.99, dur: 0.1, gain: 0.06, attack: 0.002 });
    }
  }

  playerHit() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.003;
    const out = this._wetOut(0.14, 'short');
    this._osc(t, { dest: out, type: 'sine', freq: 108, freqEnd: 42, dur: 0.28, gain: 0.9, attack: 0.002, sweepTime: 0.16 });
    this._nz(t, { dest: out, dur: 0.15, gain: 0.5, type: 'lowpass', freq: 620, freqEnd: 140, q: 0.6, attack: 0.002 });
    this._nz(t + 0.002, { dest: out, dur: 0.07, gain: 0.2, type: 'highpass', freq: 3000, q: 0.5, attack: 0.001 });
    this._osc(t + 0.004, { dest: out, type: 'triangle', freq: 190, freqEnd: 95, dur: 0.08, gain: 0.25, attack: 0.002 });
  }

  impact(kind = 'dirt') {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.003;
    const out = this._wetOut(0.13, 'short');
    if (kind === 'flesh') {
      this._nz(t, { dest: out, dur: 0.1, gain: 0.75, type: 'lowpass', freq: 560, freqEnd: 160, q: 0.7, attack: 0.002 });
      this._osc(t, { dest: out, type: 'sine', freq: 150, freqEnd: 65, dur: 0.09, gain: 0.5, attack: 0.002 });
      this._nz(t + 0.006, { dest: out, dur: 0.07, gain: 0.24, type: 'bandpass', freq: 920, freqEnd: 480, q: 1.3, attack: 0.004 });
    } else if (kind === 'metal') {
      this._nz(t, { dest: out, dur: 0.026, gain: 0.78, type: 'bandpass', freq: 3600, q: 1.5, attack: 0.0008 });
      this._osc(t, { dest: out, type: 'sine', freq: 1180, dur: 0.2, gain: 0.25, attack: 0.001 });
      this._osc(t + 0.002, { dest: out, type: 'sine', freq: 1830, dur: 0.16, gain: 0.18, attack: 0.001 });
      this._osc(t + 0.004, { dest: out, type: 'sine', freq: 2650, dur: 0.11, gain: 0.1, attack: 0.001 });
      this._osc(t, { dest: out, type: 'triangle', freq: 260, freqEnd: 140, dur: 0.045, gain: 0.3, attack: 0.001 });
    } else if (kind === 'wood') {
      this._nz(t, { dest: out, dur: 0.06, gain: 0.78, type: 'bandpass', freq: 480, q: 2.0, attack: 0.0015 });
      this._osc(t, { dest: out, type: 'triangle', freq: 240, freqEnd: 110, dur: 0.07, gain: 0.42, attack: 0.0015 });
      this._nz(t, { dest: out, dur: 0.05, gain: 0.3, type: 'lowpass', freq: 820, q: 0.6, attack: 0.0015 });
    } else {
      this._nz(t, { dest: out, dur: 0.12, gain: 0.6, type: 'lowpass', freq: 780, freqEnd: 230, q: 0.6, attack: 0.002 });
      this._nz(t + 0.002, { dest: out, dur: 0.05, gain: 0.25, type: 'bandpass', freq: 1400, q: 0.8, attack: 0.002 });
      this._osc(t, { dest: out, type: 'sine', freq: 110, freqEnd: 60, dur: 0.06, gain: 0.3, attack: 0.002 });
    }
  }

  footstep(surface = 'stone', sprinting = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.002;
    const g = sprinting ? 0.8 : 0.55;
    const base = surface === 'wood' ? 340 : surface === 'metal' ? 900 : surface === 'dirt' || surface === 'mud' ? 200 : 260;
    // Low body thud + short mid scuff + tiny grit tick.
    this._nz(t, { dur: 0.08, gain: g * 3.2, type: 'lowpass', freq: base + 80 + Math.random() * 80, freqEnd: 115, q: 0.7, attack: 0.003, sweepTime: 0.05 });
    this._nz(t, { dur: 0.045, gain: g * 1.15, type: 'bandpass', freq: base * 2.4 + 300 + Math.random() * 200, freqEnd: base * 1.3, q: 0.9, attack: 0.002, sweepTime: 0.035 });
    this._nz(t, { dur: 0.03, gain: g * 0.5, type: 'bandpass', freq: (surface === 'metal' ? 1400 : 2300) + Math.random() * 700, q: 1.1, attack: 0.0015 });
    if (surface === 'metal') {
      this._osc(t, { type: 'triangle', freq: 520 + Math.random() * 90, dur: 0.09, gain: g * 0.5, attack: 0.002 });
    }
    if (sprinting) {
      this._nz(t + 0.02, { dur: 0.08, gain: g * 0.7, type: 'bandpass', freq: 800, q: 0.5, attack: 0.012, attackCurve: 'linear' });
    }
  }

  bandage() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.004;
    this._nz(t, { dur: 0.45, gain: 0.15, type: 'bandpass', freq: 900, freqEnd: 1600, q: 0.45, attack: 0.05, attackCurve: 'linear', sweepTime: 0.3 });
    this._nz(t + 0.06, { dur: 0.3, gain: 0.06, type: 'bandpass', freq: 2400, q: 0.8, attack: 0.06, attackCurve: 'linear' });
    this._nz(t + 0.42, { dur: 0.13, gain: 0.2, type: 'bandpass', freq: 1900, q: 1.5, attack: 0.003 });
    this._nz(t + 0.64, { dur: 0.12, gain: 0.15, type: 'bandpass', freq: 1650, q: 1.4, attack: 0.003 });
    this._osc(t + 0.12, { type: 'sine', freq: 520, freqEnd: 420, dur: 0.2, gain: 0.065, attack: 0.02, attackCurve: 'linear' });
  }

  ui(kind = 'click') {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.002;
    if (kind === 'hover') {
      this._osc(t, { type: 'sine', freq: 760, freqEnd: 820, dur: 0.035, gain: 0.035, attack: 0.004 });
    } else if (kind === 'deploy') {
      this._maybeUnsuppress();
      this._osc(t, { type: 'triangle', freq: 78, freqEnd: 46, dur: 0.36, gain: 0.5, attack: 0.004, sweepTime: 0.22 });
      this._nz(t, { type: 'lowpass', freq: 740, freqEnd: 240, dur: 0.22, gain: 0.28, q: 0.5, attack: 0.004, sweepTime: 0.16 });
      this._osc(t + 0.08, { type: 'triangle', freq: 392, freqEnd: 523, dur: 0.42, gain: 0.08, attack: 0.02, attackCurve: 'linear', sweepTime: 0.2 });
      this._osc(t + 0.14, { type: 'sine', freq: 587, freqEnd: 784, dur: 0.5, gain: 0.05, attack: 0.04, attackCurve: 'linear', sweepTime: 0.22 });
    } else if (kind === 'back') {
      this._osc(t, { type: 'triangle', freq: 430, freqEnd: 330, dur: 0.075, gain: 0.08, attack: 0.002 });
    } else {
      this._osc(t, { type: 'triangle', freq: 540, freqEnd: 430, dur: 0.065, gain: 0.085, attack: 0.002 });
      this._nz(t, { type: 'bandpass', freq: 2600, q: 2, dur: 0.015, gain: 0.03, attack: 0.001 });
    }
  }

  radio() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.004;
    this._nz(t, { dur: 0.42, gain: 0.18, type: 'bandpass', freq: 1900, q: 0.9, attack: 0.01 });
    this._nz(t + 0.02, { dur: 0.36, gain: 0.045, type: 'highpass', freq: 3400, q: 0.5, attack: 0.02, attackCurve: 'linear' });
    this._osc(t + 0.18, { type: 'sine', freq: 1180, dur: 0.08, gain: 0.1, attack: 0.004 });
    this._osc(t + 0.29, { type: 'sine', freq: 1570, dur: 0.08, gain: 0.09, attack: 0.004 });
    this._nz(t + 0.46, { dur: 0.16, gain: 0.1, type: 'bandpass', freq: 1600, q: 0.8, attack: 0.02, attackCurve: 'linear' });
  }

  // ── v0.2 melee / movement / resupply / boss stings ─────────────────────────

  meleeSwing() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.002;
    // Blade cutting air: rising band-pass whoosh that opens then closes.
    this._nz(t, { dur: 0.26, gain: 0.78, type: 'bandpass', freq: 420, freqEnd: 1900, q: 1.1, attack: 0.055, attackCurve: 'linear', sweepTime: 0.15 });
    this._nz(t + 0.02, { dur: 0.2, gain: 0.44, type: 'bandpass', freq: 1500, freqEnd: 520, q: 0.8, attack: 0.04, attackCurve: 'linear', sweepTime: 0.15 });
    this._nz(t + 0.01, { dur: 0.24, gain: 0.17, type: 'lowpass', freq: 900, q: 0.4, attack: 0.05, attackCurve: 'linear' });
    // Cloth / webbing rustle + faint steel ring.
    this._nz(t + 0.03, { dur: 0.16, gain: 0.14, type: 'bandpass', freq: 650, q: 0.5, attack: 0.03, attackCurve: 'linear' });
    this._osc(t + 0.05, { type: 'sine', freq: 3100, dur: 0.16, gain: 0.032, attack: 0.03, attackCurve: 'linear' });
  }

  meleeHit(kind = 'flesh') {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.002;
    const out = this._wetOut(kind === 'metal' ? 0.24 : 0.14, 'short');
    if (kind === 'metal') {
      // Hard clank + inharmonic ringing partials.
      this._nz(t, { dest: out, dur: 0.03, gain: 0.72, type: 'bandpass', freq: 3600, q: 1.4, attack: 0.0008 });
      this._nz(t, { dest: out, dur: 0.085, gain: 0.3, type: 'bandpass', freq: 520, q: 1.2, attack: 0.001 });
      this._osc(t, { dest: out, type: 'triangle', freq: 188, freqEnd: 118, dur: 0.07, gain: 0.38, attack: 0.001 });
      const ring = [[742, 0.32, 0.3], [1174, 0.24, 0.36], [1661, 0.16, 0.28], [2380, 0.1, 0.22], [3310, 0.06, 0.16]];
      for (const [f, g, d] of ring) {
        this._osc(t + 0.001, { dest: out, type: 'sine', freq: f * rand(0.985, 1.015), dur: d, gain: g, attack: 0.0015 });
      }
      this._nz(t + 0.01, { dest: out, dur: 0.2, gain: 0.07, type: 'highpass', freq: 4200, q: 0.5, attack: 0.005 });
    } else {
      // Wet, heavy thwack: low-passed body + meaty band + squelch + blade scrape.
      this._nz(t, { dest: out, dur: 0.13, gain: 0.95, type: 'lowpass', freq: 900, freqEnd: 220, q: 0.7, attack: 0.002, sweepTime: 0.08 });
      this._nz(t + 0.002, { dest: out, dur: 0.16, gain: 0.8, type: 'bandpass', freq: 480, freqEnd: 180, q: 0.9, attack: 0.003, sweepTime: 0.11 });
      this._osc(t, { dest: out, type: 'sine', freq: 128, freqEnd: 52, dur: 0.16, gain: 0.95, attack: 0.003, sweepTime: 0.1 });
      this._nz(t + 0.012, { dest: out, dur: 0.2, gain: 0.3, type: 'bandpass', freq: 1150, freqEnd: 420, q: 1.4, attack: 0.008, attackCurve: 'linear', sweepTime: 0.14 });
      this._nz(t + 0.004, { dest: out, dur: 0.05, gain: 0.13, type: 'highpass', freq: 3200, q: 0.5, attack: 0.001 });
    }
  }

  weaponSwitch() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.004;
    const out = this._wetOut(0.1, 'short');
    // Sling / cloth shuffle.
    this._nz(t, { dest: out, dur: 0.2, gain: 0.12, type: 'bandpass', freq: 720, q: 0.5, attack: 0.04, attackCurve: 'linear' });
    this._nz(t + 0.02, { dest: out, dur: 0.16, gain: 0.06, type: 'bandpass', freq: 1800, q: 0.7, attack: 0.05, attackCurve: 'linear' });
    // Handguard / buckle rattle.
    this._nz(t + 0.07, { dest: out, dur: 0.03, gain: 0.17, type: 'bandpass', freq: 2400, q: 2.6, attack: 0.001 });
    this._osc(t + 0.07, { dest: out, type: 'triangle', freq: 1700, freqEnd: 900, dur: 0.035, gain: 0.08, attack: 0.001 });
    // Latch click.
    this._nz(t + 0.135, { dest: out, dur: 0.035, gain: 0.2, type: 'bandpass', freq: 1900, q: 3.2, attack: 0.001 });
    this._osc(t + 0.135, { dest: out, type: 'triangle', freq: 900, freqEnd: 420, dur: 0.05, gain: 0.12, attack: 0.001 });
    this._osc(t + 0.14, { dest: out, type: 'sine', freq: 120, freqEnd: 70, dur: 0.08, gain: 0.14, attack: 0.003 });
  }

  jump() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.002;
    // Boot push-off.
    this._nz(t, { dur: 0.11, gain: 0.72, type: 'lowpass', freq: 620, freqEnd: 180, q: 0.6, attack: 0.006, sweepTime: 0.07 });
    // Cloth and gear.
    this._nz(t + 0.01, { dur: 0.14, gain: 0.26, type: 'bandpass', freq: 850, q: 0.5, attack: 0.03, attackCurve: 'linear' });
    this._nz(t + 0.03, { dur: 0.05, gain: 0.2, type: 'bandpass', freq: 2600, q: 2.0, attack: 0.002 });
    this._osc(t + 0.03, { type: 'triangle', freq: 900, freqEnd: 500, dur: 0.045, gain: 0.11, attack: 0.001 });
  }

  land(strength = 1) {
    if (!this.ctx) return;
    const s = clamp(strength == null ? 1 : Number(strength) || 1, 0.25, 1.5);
    const t = this.ctx.currentTime + 0.003;
    const out = this._wetOut(0.13, 'short');
    this._osc(t, { dest: out, type: 'sine', freq: 96, freqEnd: 40, dur: 0.2 + 0.1 * s, gain: 0.44 + 0.42 * s, attack: 0.004, sweepTime: 0.12 });
    this._nz(t, { dest: out, dur: 0.14 + 0.05 * s, gain: 0.31 + 0.27 * s, type: 'lowpass', freq: 520, freqEnd: 110, q: 0.6, attack: 0.004, sweepTime: 0.09 });
    this._nz(t + 0.005, { dest: out, dur: 0.08, gain: 0.11 * s, type: 'bandpass', freq: 1200, q: 0.7, attack: 0.004 });
    this._nz(t + 0.05 + 0.04 * s, { dest: out, dur: 0.035, gain: 0.1 * s, type: 'bandpass', freq: 2300, q: 2.0, attack: 0.002 });
    if (s > 0.8) this._osc(t + 0.06, { dest: out, type: 'sine', freq: 74, freqEnd: 36, dur: 0.16, gain: 0.38 * s, attack: 0.006 });
  }

  resupply() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.005;
    const out = this._wetOut(0.15, 'short');
    // Wooden crate thump + lid.
    this._osc(t, { dest: out, type: 'sine', freq: 150, freqEnd: 70, dur: 0.11, gain: 0.36, attack: 0.003 });
    this._nz(t, { dest: out, dur: 0.1, gain: 0.3, type: 'lowpass', freq: 700, freqEnd: 200, q: 0.6, attack: 0.003, sweepTime: 0.06 });
    this._nz(t + 0.005, { dest: out, dur: 0.06, gain: 0.24, type: 'bandpass', freq: 520, q: 2.2, attack: 0.002 });
    // Lid creak.
    this._nz(t + 0.07, { dest: out, dur: 0.16, gain: 0.085, type: 'bandpass', freq: 380, freqEnd: 620, q: 5, attack: 0.05, attackCurve: 'linear', sweepTime: 0.12 });
    // Metal latch.
    this._nz(t + 0.12, { dest: out, dur: 0.035, gain: 0.24, type: 'bandpass', freq: 2850, q: 4, attack: 0.001 });
    this._osc(t + 0.12, { dest: out, type: 'triangle', freq: 1500, freqEnd: 900, dur: 0.05, gain: 0.09, attack: 0.001 });
    // Loose rounds rattling.
    const rounds = [[0.19, 3200, 0.12], [0.235, 3800, 0.1], [0.285, 2900, 0.11], [0.33, 4200, 0.085]];
    for (const [dt, f, g] of rounds) {
      this._nz(t + dt, { dest: out, dur: 0.028, gain: g, type: 'bandpass', freq: f, q: 3.2, attack: 0.001 });
      this._osc(t + dt, { dest: out, type: 'triangle', freq: f * 0.5, freqEnd: f * 0.32, dur: 0.03, gain: g * 0.35, attack: 0.001 });
    }
    // Magazine / clip seated.
    this._osc(t + 0.42, { dest: out, type: 'sine', freq: 140, freqEnd: 70, dur: 0.09, gain: 0.3, attack: 0.003 });
    this._nz(t + 0.42, { dest: out, dur: 0.04, gain: 0.2, type: 'bandpass', freq: 1700, q: 3, attack: 0.001 });
  }

  // Low brass swell + three escalating war drums + cymbal wash: boss reveal / alert.
  bossAlert() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.01;
    const out = this._wetOut(0.5, 'valley');

    // Low brass cluster: D2 A2 D3 F3 with a moving low-pass.
    for (const midi of [38, 45, 50, 53]) {
      const f = mtof(midi);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 0.9;
      lp.frequency.setValueAtTime(220, t);
      lp.frequency.exponentialRampToValueAtTime(1150, t + 0.22);
      lp.frequency.exponentialRampToValueAtTime(520, t + 1.9);
      const env = ctx.createGain();
      this._setAdsr(env.gain, t, 0.14, 0.09, 0.22, 0.82, t + 1.35, 1.0);
      lp.connect(env);
      env.connect(out);
      for (const [ratio, det, g] of [[1, -7, 0.5], [1, 7, 0.5], [0.5, 0, 0.45], [1, 0, 0.35]]) {
        const o = ctx.createOscillator();
        o.type = ratio === 0.5 ? 'sawtooth' : 'sawtooth';
        o.frequency.value = f * ratio;
        o.detune.value = det;
        const og = ctx.createGain();
        og.gain.value = g;
        o.connect(og);
        og.connect(lp);
        o.start(t);
        o.stop(t + 2.6);
      }
    }

    // Brass "alarm" call: A3 → D4.
    const call = [57, 62];
    for (let i = 0; i < call.length; i++) {
      const tt = t + 0.12 + i * 0.42;
      const dur = i === 0 ? 0.34 : 0.95;
      const f = mtof(call[i]);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 0.9;
      lp.frequency.setValueAtTime(320, tt);
      lp.frequency.exponentialRampToValueAtTime(1500, tt + 0.1);
      lp.frequency.exponentialRampToValueAtTime(700, tt + dur + 0.32);
      const env = ctx.createGain();
      this._setAdsr(env.gain, tt, 0.2, 0.055, 0.12, 0.84, tt + dur, 0.34);
      lp.connect(env);
      env.connect(out);
      for (const [det, gv] of [[-6, 0.5], [6, 0.5]]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = det;
        const og = ctx.createGain();
        og.gain.value = gv;
        o.connect(og);
        og.connect(lp);
        o.start(tt);
        o.stop(tt + dur + 0.45);
      }
    }

    // Three war drums, crescendo.
    const hits = [[0.0, 0.42, 0.55], [0.23, 0.5, 0.7], [0.46, 0.6, 0.86]];
    for (const [dt, g, f] of hits) {
      const tt = t + dt;
      this._osc(tt, { dest: out, type: 'sine', freq: f * 1.5, freqEnd: f * 0.62, dur: 0.55, gain: 0.62 * g, attack: 0.005, sweepTime: 0.16 });
      this._nz(tt, { dest: out, dur: 0.18, gain: 0.34 * g, type: 'lowpass', freq: 300, freqEnd: 65, q: 0.6, attack: 0.004, sweepTime: 0.12 });
      this._nz(tt, { dest: out, dur: 0.02, gain: 0.12 * g, type: 'bandpass', freq: 1400, q: 1.1, attack: 0.001 });
    }

    // Cymbal wash / riser.
    this._nz(t + 0.05, { dest: out, dur: 1.7, gain: 0.07, type: 'highpass', freq: 4200, q: 0.5, attack: 0.55, attackCurve: 'linear' });
    this._nz(t + 0.05, { dest: out, dur: 1.3, gain: 0.035, type: 'bandpass', freq: 6800, q: 0.7, attack: 0.4, attackCurve: 'linear' });
  }

  victory() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.01;
    this._suppressMusic(1.2);
    const out = this._wetOut(0.38, 'valley');
    const notes = [
      [50, 0.0, 2.7, 0.2, 'triangle'],
      [57, 0.3, 2.4, 0.12, 'triangle'],
      [62, 0.62, 2.6, 0.105, 'sine'],
      [66, 0.95, 2.9, 0.08, 'triangle'],
      [69, 1.2, 2.8, 0.065, 'sine'],
      [74, 1.5, 2.6, 0.045, 'sine'],
      [78, 1.8, 2.4, 0.03, 'sine'],
    ];
    for (const [midi, when, dur, gain, type] of notes) {
      this._osc(t + when, { dest: out, type, freq: mtof(midi), dur, gain, attack: when === 0 ? 0.05 : 0.18, attackCurve: 'linear' });
    }
    // Warm low hit + air.
    this._osc(t, { dest: out, type: 'sine', freq: 62, freqEnd: 38, dur: 0.9, gain: 0.4, attack: 0.008, sweepTime: 0.4 });
    this._nz(t, { dest: out, dur: 1.5, gain: 0.1, type: 'lowpass', freq: 300, q: 0.5, attack: 0.18, attackCurve: 'linear' });
    this._nz(t + 0.04, { dest: out, dur: 1.6, gain: 0.035, type: 'highpass', freq: 5200, q: 0.5, attack: 0.25, attackCurve: 'linear' });
  }

  death() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.01;
    this._suppressMusic(0.7);
    const out = this._wetOut(0.32, 'valley');
    this._osc(t, { dest: out, type: 'sine', freq: 98, freqEnd: 30, dur: 1.55, gain: 0.5, attack: 0.012, sweepTime: 1.05 });
    this._nz(t, { dest: out, dur: 1.25, gain: 0.28, type: 'lowpass', freq: 640, freqEnd: 80, q: 0.5, attack: 0.02, sweepTime: 0.9 });
    this._osc(t + 0.1, { dest: out, type: 'triangle', freq: 110, freqEnd: 55, dur: 1.7, gain: 0.12, attack: 0.12, attackCurve: 'linear', sweepTime: 1.2 });
    this._osc(t + 0.25, { dest: out, type: 'sine', freq: 220, freqEnd: 110, dur: 1.6, gain: 0.05, attack: 0.16, attackCurve: 'linear', sweepTime: 1.2 });
    this._nz(t + 0.02, { dest: out, dur: 1.2, gain: 0.04, type: 'bandpass', freq: 1400, q: 0.8, attack: 0.2, attackCurve: 'linear' });
  }

  setAmbienceVolume(v) {
    const vol = clamp(Number(v) || 0, 0, 0.3);
    this._ambienceVolume = vol;
    if (this.ctx && this.ambientGain) {
      this.ambientGain.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.35);
    }
  }

  // ── mute / volume ──────────────────────────────────────────────────────────

  setMuted(muted) {
    this.muted = !!muted;
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    const p = this.master.gain;
    if (typeof p.cancelAndHoldAtTime === 'function') p.cancelAndHoldAtTime(now);
    else { p.cancelScheduledValues(now); p.setValueAtTime(p.value, now); }
    p.linearRampToValueAtTime(this.muted ? 0 : this.volume, now + 0.12);
    // Deliberately does NOT touch musicEnabled / musicIntensity / musicDucked.
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Music: D minor cinematic score, 16 bars at 80 BPM, adaptive layer crossfade
  // ─────────────────────────────────────────────────────────────────────────

  _initMusic() {
    const ctx = this.ctx;
    const layers = {};
    this.musicDry = ctx.createGain();
    this.musicDry.gain.value = 1;
    this.musicSendSum = ctx.createGain();
    this.musicSendSum.gain.value = 1;

    this.musicConvolver = ctx.createConvolver();
    this.musicConvolver.normalize = false;
    this.musicConvolver.buffer = this.hallIR;
    this.musicWetReturn = ctx.createGain();
    this.musicWetReturn.gain.value = 0.85;

    this.musicComp = ctx.createDynamicsCompressor();
    this.musicComp.threshold.value = -8;
    this.musicComp.knee.value = 10;
    this.musicComp.ratio.value = 1.8;
    this.musicComp.attack.value = 0.03;
    this.musicComp.release.value = 0.35;

    this.musicLP = ctx.createBiquadFilter();
    this.musicLP.type = 'lowpass';
    this.musicLP.frequency.value = this.musicDucked ? 780 : 18000;
    this.musicLP.Q.value = 0.3;

    this.musicOut = ctx.createGain();
    this.musicOut.gain.value = 0;

    for (const name of Object.keys(LAYER_SPEC)) {
      const spec = LAYER_SPEC[name];
      const g = ctx.createGain();
      g.gain.value = spec.gain[this.musicIntensity];
      g.connect(this.musicDry);
      if (spec.send > 0) {
        const s = ctx.createGain();
        s.gain.value = spec.send;
        g.connect(s);
        s.connect(this.musicSendSum);
      }
      layers[name] = g;
    }
    this.music = { layers };

    this.musicDry.connect(this.musicComp);
    this.musicSendSum.connect(this.musicConvolver);
    this.musicConvolver.connect(this.musicWetReturn);
    this.musicWetReturn.connect(this.musicComp);
    this.musicComp.connect(this.musicLP);
    this.musicLP.connect(this.musicOut);
    this.musicOut.connect(this.master);

    this._startAmbientBed();

    this._musicReady = true;
    this._musicStart = ctx.currentTime + 0.18;
    this._musicNextTime = this._musicStart;
    this._musicNextStep = 0;
    this.musicScheduledSteps = 0;
    this.musicLoopCount = 0;

    const now = ctx.currentTime;
    this.musicOut.gain.cancelScheduledValues(now);
    this.musicOut.gain.setValueAtTime(this._musicTargetGain(), now);
  }

  // Continuous dark ambience inside the music bus (drone + rumble + air).
  _startAmbientBed() {
    const ctx = this.ctx;
    const out = this.music.layers.amb;
    const nodes = [];

    // D1 / A1 / D2 drone, slowly breathing.
    const dg = ctx.createGain();
    dg.gain.value = 0.135;
    dg.connect(out);
    const d1 = ctx.createOscillator();
    d1.type = 'sine';
    d1.frequency.value = 36.71;
    const d1g = ctx.createGain();
    d1g.gain.value = 0.9;
    d1.connect(d1g);
    d1g.connect(dg);
    d1.start();
    const d2 = ctx.createOscillator();
    d2.type = 'sine';
    d2.frequency.value = 55.0;
    const d2g = ctx.createGain();
    d2g.gain.value = 0.32;
    d2.connect(d2g);
    d2g.connect(dg);
    d2.start();
    const d3 = ctx.createOscillator();
    d3.type = 'sawtooth';
    d3.frequency.value = 73.42;
    const d3f = ctx.createBiquadFilter();
    d3f.type = 'lowpass';
    d3f.frequency.value = 140;
    d3f.Q.value = 0.6;
    const d3g = ctx.createGain();
    d3g.gain.value = 0.16;
    d3.connect(d3f);
    d3f.connect(d3g);
    d3g.connect(dg);
    d3.start();
    const dlfo = ctx.createOscillator();
    dlfo.frequency.value = 0.055;
    const dlfoG = ctx.createGain();
    dlfoG.gain.value = 0.05;
    dlfo.connect(dlfoG);
    dlfoG.connect(dg.gain);
    dlfo.start();

    // Brown rumble bed.
    const rum = ctx.createBufferSource();
    rum.buffer = this.brownBuffer;
    rum.loop = true;
    const rumF = ctx.createBiquadFilter();
    rumF.type = 'bandpass';
    rumF.frequency.value = 170;
    rumF.Q.value = 0.55;
    const rumG = ctx.createGain();
    rumG.gain.value = 0.3;
    rum.connect(rumF);
    rumF.connect(rumG);
    rumG.connect(out);
    rum.start();
    const rlfo = ctx.createOscillator();
    rlfo.frequency.value = 0.07;
    const rlfoG = ctx.createGain();
    rlfoG.gain.value = 0.1;
    rlfo.connect(rlfoG);
    rlfoG.connect(rumG.gain);
    rlfo.start();

    // Cold air wash.
    const air = ctx.createBufferSource();
    air.buffer = this.noiseBuffer;
    air.loop = true;
    const airF = ctx.createBiquadFilter();
    airF.type = 'bandpass';
    airF.frequency.value = 1100;
    airF.Q.value = 0.4;
    const airG = ctx.createGain();
    airG.gain.value = 0.02;
    air.connect(airF);
    airF.connect(airG);
    airG.connect(out);
    air.start();
    const alfo = ctx.createOscillator();
    alfo.frequency.value = 0.045;
    const alfoG = ctx.createGain();
    alfoG.gain.value = 0.008;
    alfo.connect(alfoG);
    alfoG.connect(airG.gain);
    alfo.start();

    nodes.push(d1, d2, d3, dlfo, rum, rlfo, air, alfo);
    this._musicAmbNodes = nodes;
  }

  _musicTargetGain() {
    if (!this.musicEnabled || this._musicSuppressed) return 0;
    return MUSIC_VOLUME * (this.musicDucked ? MUSIC_DUCK : 1);
  }

  _applyMusicGain(ramp = 0.35) {
    if (!this.ctx || !this.musicOut) return;
    const now = this.ctx.currentTime;
    const p = this.musicOut.gain;
    const target = this._musicTargetGain();
    if (typeof p.cancelAndHoldAtTime === 'function') p.cancelAndHoldAtTime(now);
    else { p.cancelScheduledValues(now); p.setValueAtTime(p.value, now); }
    p.linearRampToValueAtTime(target, now + Math.max(0.02, ramp));
  }

  _applyDuckFilter(ramp = 0.35) {
    if (!this.ctx || !this.musicLP) return;
    const now = this.ctx.currentTime;
    const p = this.musicLP.frequency;
    const target = this.musicDucked ? 780 : 18000;
    if (typeof p.cancelAndHoldAtTime === 'function') p.cancelAndHoldAtTime(now);
    else { p.cancelScheduledValues(now); p.setValueAtTime(p.value, now); }
    p.exponentialRampToValueAtTime(target, now + Math.max(0.03, ramp));
  }

  _applyLayerGains(ramp = 0.6) {
    if (!this.ctx || !this.music) return;
    const now = this.ctx.currentTime;
    for (const name of Object.keys(LAYER_SPEC)) {
      const g = this.music.layers[name];
      if (!g) continue;
      const target = LAYER_SPEC[name].gain[this.musicIntensity];
      const p = g.gain;
      if (typeof p.cancelAndHoldAtTime === 'function') p.cancelAndHoldAtTime(now);
      else { p.cancelScheduledValues(now); p.setValueAtTime(p.value, now); }
      if (ramp <= 0.01) p.setValueAtTime(target, now);
      else p.linearRampToValueAtTime(target, now + ramp);
    }
  }

  _suppressMusic(fade = 0.8) {
    this._musicSuppressed = true;
    this._musicSuppressedAt = this.ctx ? this.ctx.currentTime : 0;
    if (this.ctx && this.musicOut) this._applyMusicGain(fade);
  }

  // Explicit re-arm: any music control called after the sting has started clears the
  // suppression (calls made within the same 0.45 s as victory()/death() do not, so
  // "victory(); setMusicIntensity(0);" keeps the score out).
  _maybeUnsuppress() {
    if (!this._musicSuppressed) return false;
    const now = this.ctx ? this.ctx.currentTime : 0;
    if (now - this._musicSuppressedAt <= 0.45) return false;
    this._musicSuppressed = false;
    this._applyMusicGain(0.7);
    return true;
  }

  _musicTick() {
    if (!this.ctx || this._offline || !this._musicReady || this._disposed) return;
    const now = this.ctx.currentTime;
    // Timer was throttled / context was suspended: skip ahead to stay in phase.
    if (this._musicNextTime < now - 0.12) {
      const missed = Math.ceil((now - this._musicNextTime) / MUSIC_STEP);
      this._musicNextTime += missed * MUSIC_STEP;
      this._musicNextStep = (this._musicNextStep + missed) % MUSIC_STEPS;
    }
    let guard = 0;
    while (this._musicNextTime < now + MUSIC_LOOKAHEAD && guard++ < 48) {
      this._scheduleMusicStep(this._musicNextStep, this._musicNextTime);
      this._musicNextStep = (this._musicNextStep + 1) % MUSIC_STEPS;
      this._musicNextTime += MUSIC_STEP;
    }
  }

  _scheduleMusicUntil(endT) {
    let guard = 0;
    while (this._musicNextTime < endT && guard++ < 4000) {
      this._scheduleMusicStep(this._musicNextStep, this._musicNextTime);
      this._musicNextStep = (this._musicNextStep + 1) % MUSIC_STEPS;
      this._musicNextTime += MUSIC_STEP;
    }
  }

  _scheduleMusicStep(step, t) {
    const bar = Math.floor(step / 16) % MUSIC_BARS;
    const s = step % 16;
    const c = CHORDS[PROGRESSION[bar]];
    const beat = MUSIC_BEAT;
    const barStart = t - s * MUSIC_STEP;

    // ── bar-level voices (start on the downbeat) ──
    if (s === 0) {
      for (const midi of c.pad) this._padNote(barStart, midi, MUSIC_BAR, midi < 46 ? 0.125 : 0.092);
      this._bassNote(barStart, c.bass, MUSIC_BAR, 0.23);
      for (const n of THEME[bar]) this._horn(barStart + n[0] * beat, n[1], n[2] * beat, 0.3, { bright: 0.95 });
      for (const n of SOLO[bar]) this._horn(barStart + n[0] * beat, n[1], n[2] * beat, 0.2, { bright: 0.32, solo: true, attack: 0.12 });
      for (const midi of c.high) this._tremolo(barStart, midi, MUSIC_BAR - 0.2, 0.08);
      // Boss-layer low brass stabs (silent until intensity 2).
      const brassDur = (bar % 4 === 0 ? 1.7 : 1.25) * beat;
      for (const midi of c.brass) this._brass(barStart, midi, brassDur, 0.15);
      if (bar % 4 === 0) {
        for (const midi of c.brass) this._brass(barStart + 2 * beat, midi, 1.25 * beat, 0.12);
      }
      if (bar === 15) {
        for (const midi of c.brass) this._brass(barStart + 2.4 * beat, midi, 1.5 * beat, 0.14);
      }
    }

    // ── per-16th rhythm section ──
    if (s % 2 === 0) {
      const i = s >> 1;
      const off = [0, 0, 7, 0, 12, 0, 7, c.third][i];
      const acc = [1.0, 0.6, 0.78, 0.58, 0.95, 0.6, 0.78, 0.68][i];
      this._pluck(t, c.ost + off, 0.42 * acc, s === 0 || s === 8);
    }

    // Marching snare (combat + boss).
    const sn = SNARE_PATTERNS[bar % 4][s];
    if (sn > 0) this._snare(t, 1.4 * sn);
    if (bar === 7 && s >= 8) this._snare(t, 0.46 + 0.85 * ((s - 8) / 7), { roll: true });
    if (bar === 15 && s >= 4 && s < 8) this._snare(t, 0.28 + 0.16 * (s - 4), { roll: true });
    if (bar === 15 && s >= 8) this._snare(t, 0.5 + 1.05 * ((s - 8) / 7), { roll: true });

    // Low field drum: soft pulse in exploration, full march in combat, heavy in boss.
    const kk = KICK_PATTERNS[bar % 4][s];
    if (kk > 0) this._kick(t, 1.3 * kk, { freq: 74, decay: 0.42 });

    // ── boss-only battle layer (gain 0 below intensity 2) ──
    const bs = BATTLE_SNARE[s];
    if (bs > 0) this._snare(t, 0.42 * bs, { layer: 'battle' });
    if (s === 4 || s === 12) this._kick(t, 0.45, { freq: 72, decay: 0.28, layer: 'battle' });
    if (bar % 4 === 3 && s >= 12) this._kick(t, 0.42 + 0.09 * (s - 12), { freq: [98, 87, 78, 69][s - 12], decay: 0.24, layer: 'battle' });
    if (s === 0 && (bar === 0 || bar === 8)) {
      this._kick(t, 0.9, { freq: 64, decay: 1.1, layer: 'battle' });
      this._crash(t, 0.17, 2.8, 'battle');
    }
    if (s === 0 && bar === 12) {
      this._kick(t, 0.65, { freq: 66, decay: 0.8, layer: 'battle' });
      this._crash(t, 0.1, 2.0, 'battle');
    }
    if (s === 0 && bar === 15) this._crash(t, 0.11, 1.4, 'battle');

    this.musicScheduledSteps++;
    if (step === MUSIC_STEPS - 1) this.musicLoopCount++;
  }

  // ── score instruments ──────────────────────────────────────────────────────

  _padNote(t, midi, dur, gain) {
    const ctx = this.ctx;
    const bus = this.music.layers.pad;
    const f = mtof(midi);
    const low = midi < 46;
    const attack = low ? 0.55 : 0.85;
    const release = 0.95;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.4;
    lp.frequency.setValueAtTime(low ? 360 : 520, t);
    lp.frequency.linearRampToValueAtTime(low ? 540 : 820, t + dur);
    const env = ctx.createGain();
    this._setAdsr(env.gain, t, gain, attack, 0, 1, t + dur - 0.22, release);
    lp.connect(env);
    env.connect(bus);
    const end = t + dur + release + 0.1;
    for (const pair of [[-6, -0.4], [5, 0.4]]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = pair[0];
      const og = ctx.createGain();
      og.gain.value = 0.5;
      o.connect(og);
      let node = og;
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pair[1];
        og.connect(p);
        node = p;
      }
      node.connect(lp);
      o.start(t);
      o.stop(end);
    }
    if (low) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = 0.6;
      o.connect(og);
      og.connect(lp);
      o.start(t);
      o.stop(end);
    }
  }

  _bassNote(t, midi, dur, gain) {
    const ctx = this.ctx;
    const bus = this.music.layers.pad;
    const f = mtof(midi);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 240;
    lp.Q.value = 0.7;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 28;
    hp.Q.value = 0.5;
    const env = ctx.createGain();
    this._setAdsr(env.gain, t, gain, 0.1, 0.25, 0.86, t + dur - 0.12, 0.32);
    lp.connect(hp);
    hp.connect(env);
    env.connect(bus);
    const end = t + dur + 0.5;
    for (const spec of [['sawtooth', 0.5], ['triangle', 0.75], ['sine', 0.55]]) {
      const o = ctx.createOscillator();
      o.type = spec[0];
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = spec[1];
      o.connect(og);
      og.connect(lp);
      o.start(t);
      o.stop(end);
    }
  }

  _horn(t, midi, dur, gain, opt = {}) {
    const ctx = this.ctx;
    const bus = this.music.layers[opt.layer || (opt.solo ? 'solo' : 'theme')];
    const f = mtof(midi);
    const bright = opt.bright ?? 0.9;
    const attack = Math.min(opt.attack ?? 0.075, Math.max(0.03, dur * 0.35));
    const release = opt.release ?? 0.2;
    const end = t + dur + release + 0.08;
    const cut = 560 + 760 * bright;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.85;
    lp.frequency.setValueAtTime(250, t);
    lp.frequency.exponentialRampToValueAtTime(cut, t + Math.max(0.04, attack * 1.5));
    lp.frequency.exponentialRampToValueAtTime(Math.max(300, cut * 0.56), t + dur + release);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 65;
    hp.Q.value = 0.5;
    const env = ctx.createGain();
    this._setAdsr(env.gain, t, gain, attack, 0.13, 0.82, Math.max(t + attack + 0.17, t + dur), release);
    lp.connect(hp);
    hp.connect(env);
    env.connect(bus);
    const oscs = [];
    for (const pair of [[-5, 0.5], [5, 0.5]]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = pair[0];
      const og = ctx.createGain();
      og.gain.value = pair[1];
      o.connect(og);
      og.connect(lp);
      o.start(t);
      o.stop(end);
      oscs.push(o);
    }
    const tri = ctx.createOscillator();
    tri.type = 'triangle';
    tri.frequency.value = f;
    const tg = ctx.createGain();
    tg.gain.value = opt.solo ? 0.55 : 0.35;
    tri.connect(tg);
    tg.connect(lp);
    tri.start(t);
    tri.stop(end);
    // Gentle delayed vibrato.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 4.6 + Math.random() * 0.5;
    const lg = ctx.createGain();
    lg.gain.setValueAtTime(0.0001, t);
    lg.gain.linearRampToValueAtTime(opt.solo ? 5.5 : 3.5, t + Math.min(0.5, Math.max(0.12, dur * 0.7)));
    lfo.connect(lg);
    for (const o of oscs) lg.connect(o.detune);
    lfo.start(t);
    lfo.stop(end);
  }

  _brass(t, midi, dur, gain) {
    const ctx = this.ctx;
    const bus = this.music.layers.brass;
    const f = mtof(midi);
    const attack = 0.045;
    const release = 0.3;
    const end = t + dur + release + 0.08;
    const cut = Math.max(760, 980 + ((midi - 45) / 20) * 500);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.9;
    lp.frequency.setValueAtTime(260, t);
    lp.frequency.exponentialRampToValueAtTime(cut, t + 0.11);
    lp.frequency.exponentialRampToValueAtTime(Math.max(320, cut * 0.5), t + dur + release);
    const env = ctx.createGain();
    this._setAdsr(env.gain, t, gain, attack, 0.12, 0.72, Math.max(t + attack + 0.17, t + dur), release);
    lp.connect(env);
    env.connect(bus);
    const specs = [[f, -7, 0.5, 'sawtooth'], [f, 7, 0.5, 'sawtooth'], [f * 0.5, 0, 0.45, 'sawtooth'], [f, 0, 0.4, 'triangle']];
    for (const sp of specs) {
      const o = ctx.createOscillator();
      o.type = sp[3];
      o.frequency.value = sp[0];
      o.detune.value = sp[1];
      const og = ctx.createGain();
      og.gain.value = sp[2];
      o.connect(og);
      og.connect(lp);
      o.start(t);
      o.stop(end);
    }
  }

  _tremolo(t, midi, dur, gain) {
    const ctx = this.ctx;
    const bus = this.music.layers.high;
    const f = mtof(midi);
    const release = 0.75;
    const end = t + dur + release + 0.1;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1900;
    lp.Q.value = 0.5;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 220;
    hp.Q.value = 0.5;
    const env = ctx.createGain();
    this._setAdsr(env.gain, t, gain, 0.7, 0, 1, t + dur, release);
    const trem = ctx.createGain();
    trem.gain.value = 0.7;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 6.8 + Math.random() * 0.7;
    const lg = ctx.createGain();
    lg.gain.value = 0.3;
    lfo.connect(lg);
    lg.connect(trem.gain);
    lfo.start(t);
    lfo.stop(end);
    lp.connect(hp);
    hp.connect(env);
    env.connect(trem);
    trem.connect(bus);
    for (const pair of [[-7, -0.45], [7, 0.45]]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = pair[0];
      const og = ctx.createGain();
      og.gain.value = 0.5;
      o.connect(og);
      let node = og;
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pair[1];
        og.connect(p);
        node = p;
      }
      node.connect(lp);
      o.start(t);
      o.stop(end);
    }
  }

  _pluck(t, midi, gain, accent = false) {
    const ctx = this.ctx;
    const bus = this.music.layers.ost;
    const f = mtof(midi);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1500;
    lp.Q.value = 1.0;
    const env = ctx.createGain();
    this._setDecay(env.gain, t, gain, 0.007, t + (accent ? 0.28 : 0.22));
    lp.connect(env);
    env.connect(bus);
    const end = t + 0.32;
    for (const pair of [[-6, -0.35], [6, 0.35]]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = pair[0];
      const og = ctx.createGain();
      og.gain.value = 0.5;
      o.connect(og);
      let node = og;
      if (ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pair[1];
        og.connect(p);
        node = p;
      }
      node.connect(lp);
      o.start(t);
      o.stop(end);
    }
    const tri = ctx.createOscillator();
    tri.type = 'triangle';
    tri.frequency.value = f;
    const tg = ctx.createGain();
    tg.gain.value = 0.5;
    tri.connect(tg);
    tg.connect(lp);
    tri.start(t);
    tri.stop(end);
  }

  _snare(t, gain, opt = {}) {
    const ctx = this.ctx;
    const bus = this.music.layers[opt.layer || 'snare'];
    const out = ctx.createGain();
    out.gain.value = gain;
    out.connect(bus);
    const a = opt.roll ? 0.0008 : 0.0012;
    this._nz(t, { dest: out, dur: 0.13 + Math.random() * 0.04, gain: 1.0, type: 'bandpass', freq: 1750 + Math.random() * 350, q: 0.8, attack: a });
    this._nz(t, { dest: out, dur: 0.055, gain: 0.42, type: 'highpass', freq: 4800, q: 0.5, attack: a });
    this._osc(t, { dest: out, type: 'triangle', freq: 205, freqEnd: 158, dur: 0.07, gain: 0.45, attack: 0.001, sweepTime: 0.05 });
  }

  _kick(t, gain, opt = {}) {
    const ctx = this.ctx;
    const bus = this.music.layers[opt.layer || 'kick'];
    const out = ctx.createGain();
    out.gain.value = gain;
    out.connect(bus);
    const f = opt.freq ?? 74;
    const decay = opt.decay ?? 0.44;
    this._osc(t, { dest: out, type: 'sine', freq: f * 1.55, freqEnd: f * 0.66, dur: decay, gain: 1.0, attack: 0.004, sweepTime: Math.min(0.16, decay * 0.45) });
    this._osc(t, { dest: out, type: 'triangle', freq: f * 0.9, freqEnd: f * 0.55, dur: decay * 0.8, gain: 0.35, attack: 0.006, sweepTime: 0.14 });
    this._nz(t, { dest: out, dur: 0.13, gain: 0.5, type: 'lowpass', freq: 320, freqEnd: 75, q: 0.6, attack: 0.004, sweepTime: 0.1 });
    this._nz(t, { dest: out, dur: 0.018, gain: 0.2, type: 'bandpass', freq: 1300, q: 1.0, attack: 0.001 });
  }

  _crash(t, gain, dur, layer = 'battle') {
    const ctx = this.ctx;
    const bus = this.music.layers[layer || 'battle'];
    const out = ctx.createGain();
    out.gain.value = gain;
    out.connect(bus);
    this._nz(t, { dest: out, dur, gain: 1.0, type: 'highpass', freq: 4200, q: 0.5, attack: 0.012 });
    this._nz(t, { dest: out, dur: dur * 0.7, gain: 0.5, type: 'bandpass', freq: 7200, q: 0.7, attack: 0.008 });
  }

  // ── public music controls ──────────────────────────────────────────────────

  setMusicIntensity(level) {
    const lv = clamp(Math.round(Number(level) || 0), 0, 2);
    this.musicIntensity = lv;
    if (!this.ctx) return;
    this._maybeUnsuppress();
    this._applyLayerGains(0.55);
    this._applyMusicGain(0.4);
  }

  setMusicDucked(ducked) {
    this.musicDucked = !!ducked;
    if (!this.ctx) return;
    if (!this.musicDucked) this._maybeUnsuppress();
    this._applyMusicGain(0.32);
    this._applyDuckFilter(0.32);
  }

  setMusicEnabled(enabled) {
    this.musicEnabled = !!enabled;
    if (!this.ctx) return;
    if (this.musicEnabled) {
      if (this._musicSuppressed) {
        this._musicSuppressed = false;
        this._applyMusicGain(0.7);
      } else {
        this._applyMusicGain(0.55);
      }
      this._applyLayerGains(0.35);
    } else {
      this._applyMusicGain(0.35);
    }
    // Muted (M) is a separate master-gain state and never changes this switch.
  }

  // Kept for main-loop callers; scheduling is done by the internal look-ahead timer so
  // the score keeps running without rAF (hidden tab / paused rendering).
  updateMusic() {
    if (!this.ctx || this._offline || !this._musicReady || this._disposed) return;
    if (!this._musicTimer) this._musicTimer = setInterval(() => this._musicTick(), 80);
  }
}
