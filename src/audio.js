// TRENCHLINE — fully procedural WebAudio soundscape. No audio files.
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.muted = false;
    this.started = false;
    this.volume = 0.62;
    this.ambientGain = null;
  }

  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    const ctx = this.ctx;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(comp);
    comp.connect(ctx.destination);

    // Two seconds of white noise, reused everywhere.
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = white;
    }
    this.noiseBuffer = buf;

    this._startAmbience();
    this.started = true;
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.ctx && this.master) {
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.linearRampToValueAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime + 0.12);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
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
    g.gain.value = 0.09;
    this.ambientGain = g;
    src.connect(lp);
    lp.connect(g);
    g.connect(this.master);
    src.start();

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.08;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.038;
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
    dg.gain.value = 0.018;
    drone.connect(df);
    df.connect(dg);
    dg.connect(this.master);
    drone.start();

    // A high, very quiet hiss for the feeling of cold air in a valley.
    const hiss = ctx.createBufferSource();
    hiss.buffer = this.noiseBuffer;
    hiss.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 1700;
    hp.Q.value = 0.35;
    const hg = ctx.createGain();
    hg.gain.value = 0.008;
    hiss.connect(hp);
    hp.connect(hg);
    hg.connect(this.master);
    hiss.start();

    this._ambientNodes = [src, hiss, drone, lfo];
  }

  _noise({ dur = 0.2, gain = 0.3, type = 'bandpass', freq = 900, q = 0.8, when = 0, pan = 0, sweepTo = null, attack = 0.002 }) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t0 = ctx.currentTime + when;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.value = 0.85 + Math.random() * 0.3;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t0);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(Math.max(30, sweepTo), t0 + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let node = src;
    node.connect(f);
    node = f;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), t0);
      node.connect(p);
      node = p;
    }
    node.connect(g);
    g.connect(this.master);
    src.start(t0, Math.random() * 1.2, dur + 0.05);
  }

  _tone({ freq = 440, endFreq = null, dur = 0.15, gain = 0.2, type = 'sine', when = 0, pan = 0, attack = 0.003 }) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t0 = ctx.currentTime + when;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let node = o;
    if (pan && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), t0);
      node.connect(p);
      node = p;
    }
    node.connect(g);
    g.connect(this.master);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  }

  shot() {
    if (!this.ctx) return;
    // Crack, body and low thump.
    this._noise({ dur: 0.16, gain: 0.85, type: 'highpass', freq: 750, q: 0.5, attack: 0.001 });
    this._noise({ dur: 0.34, gain: 0.7, type: 'bandpass', freq: 1150, q: 0.45, sweepTo: 260, attack: 0.001 });
    this._tone({ freq: 135, endFreq: 42, dur: 0.25, gain: 0.7, type: 'triangle', attack: 0.001 });
    // Rolling valley echo.
    this._noise({ dur: 0.42, gain: 0.17, type: 'lowpass', freq: 680, q: 0.4, when: 0.085, attack: 0.03 });
    this._noise({ dur: 0.6, gain: 0.075, type: 'lowpass', freq: 420, q: 0.35, when: 0.22, attack: 0.08 });
  }

  dryFire() {
    this._tone({ freq: 1800, endFreq: 900, dur: 0.035, gain: 0.12, type: 'square', attack: 0.001 });
    this._noise({ dur: 0.035, gain: 0.12, type: 'highpass', freq: 2600, q: 0.5 });
  }

  reload(duration = 1.9) {
    if (!this.ctx) return;
    // Feed clip, close bolt, dry metallic clacks.
    const marks = [0.14, 0.46, 0.9, Math.max(0.95, duration - 0.24)];
    marks.forEach((m, i) => {
      this._noise({ dur: 0.055, gain: 0.2, type: 'bandpass', freq: 1500 + i * 240, q: 2.5, when: m });
      this._tone({ freq: 420 + i * 70, endFreq: 180 + i * 20, dur: 0.07, gain: 0.07, type: 'square', when: m });
    });
    this._noise({ dur: 0.22, gain: 0.045, type: 'bandpass', freq: 900, q: 0.5, when: 0.18 });
  }

  hitMarker(kill = false, headshot = false) {
    if (!this.ctx) return;
    const base = headshot ? 1720 : 1280;
    this._tone({ freq: base, endFreq: base * 0.82, dur: 0.055, gain: 0.18, type: 'triangle', attack: 0.001 });
    if (kill) {
      this._tone({ freq: base * 0.72, dur: 0.1, gain: 0.14, type: 'sine', when: 0.07 });
      this._noise({ dur: 0.08, gain: 0.1, type: 'highpass', freq: 2200, q: 0.6 });
    }
  }

  playerHit() {
    this._tone({ freq: 96, endFreq: 46, dur: 0.26, gain: 0.55, type: 'sine', attack: 0.002 });
    this._noise({ dur: 0.14, gain: 0.3, type: 'lowpass', freq: 550, q: 0.5 });
    this._noise({ dur: 0.06, gain: 0.12, type: 'highpass', freq: 3000, q: 0.5 });
  }

  enemyShot(distance = 20, pan = 0) {
    const v = Math.max(0.13, Math.min(0.55, 16 / Math.max(8, distance)));
    this._noise({ dur: 0.13, gain: v, type: 'bandpass', freq: 1050, q: 0.7, sweepTo: 430, pan });
    this._noise({ dur: 0.24, gain: v * 0.46, type: 'lowpass', freq: 430, q: 0.4, pan });
    this._tone({ freq: 104, endFreq: 48, dur: 0.2, gain: v * 0.62, type: 'triangle', pan });
  }

  impact(kind = 'dirt') {
    if (kind === 'flesh') {
      this._noise({ dur: 0.09, gain: 0.22, type: 'lowpass', freq: 380, q: 0.8 });
      this._tone({ freq: 145, endFreq: 70, dur: 0.08, gain: 0.12, type: 'sine' });
    } else if (kind === 'metal') {
      this._tone({ freq: 920, endFreq: 560, dur: 0.11, gain: 0.12, type: 'triangle' });
      this._noise({ dur: 0.06, gain: 0.14, type: 'bandpass', freq: 2300, q: 1.6 });
    } else {
      this._noise({ dur: 0.12, gain: 0.17, type: 'lowpass', freq: 740, q: 0.6, sweepTo: 240 });
    }
  }

  footstep(surface = 'stone', sprinting = false) {
    const g = sprinting ? 0.15 : 0.1;
    const f = surface === 'wood' ? 330 : 250;
    this._noise({ dur: 0.09, gain: g, type: 'lowpass', freq: f + Math.random() * 110, q: 0.6, sweepTo: 90 });
    if (sprinting || Math.random() < 0.5) this._noise({ dur: 0.035, gain: g * 0.45, type: 'bandpass', freq: 1600, q: 1.2 });
  }

  bandage() {
    this._noise({ dur: 0.45, gain: 0.11, type: 'bandpass', freq: 900, q: 0.45, sweepTo: 1600, attack: 0.05 });
    this._noise({ dur: 0.13, gain: 0.15, type: 'bandpass', freq: 1900, q: 1.5, when: 0.42 });
    this._tone({ freq: 520, endFreq: 420, dur: 0.2, gain: 0.05, type: 'sine', when: 0.12 });
  }

  ui(kind = 'click') {
    if (!this.ctx) return;
    if (kind === 'hover') this._tone({ freq: 760, endFreq: 820, dur: 0.03, gain: 0.035, type: 'sine' });
    else if (kind === 'deploy') {
      this._tone({ freq: 75, endFreq: 48, dur: 0.32, gain: 0.32, type: 'triangle' });
      this._noise({ dur: 0.2, gain: 0.2, type: 'lowpass', freq: 720, sweepTo: 260 });
      this._tone({ freq: 392, endFreq: 523, dur: 0.4, gain: 0.06, type: 'triangle', when: 0.08 });
    } else this._tone({ freq: 520, endFreq: 430, dur: 0.07, gain: 0.09, type: 'triangle' });
  }

  radio() {
    if (!this.ctx) return;
    this._noise({ dur: 0.42, gain: 0.14, type: 'bandpass', freq: 1900, q: 0.9, attack: 0.01 });
    this._tone({ freq: 1180, dur: 0.08, gain: 0.08, type: 'sine', when: 0.18 });
    this._tone({ freq: 1570, dur: 0.08, gain: 0.07, type: 'sine', when: 0.29 });
    this._noise({ dur: 0.16, gain: 0.08, type: 'bandpass', freq: 1600, q: 0.8, when: 0.46, attack: 0.02 });
  }

  victory() {
    if (!this.ctx) return;
    this._tone({ freq: 146.8, dur: 2.1, gain: 0.16, type: 'triangle', attack: 0.06 });
    this._tone({ freq: 220, dur: 1.8, gain: 0.11, type: 'triangle', when: 0.35, attack: 0.08 });
    this._tone({ freq: 293.7, dur: 2.2, gain: 0.1, type: 'sine', when: 0.7, attack: 0.12 });
    this._tone({ freq: 440, dur: 2.4, gain: 0.06, type: 'sine', when: 1.0, attack: 0.2 });
    this._tone({ freq: 62, endFreq: 40, dur: 0.7, gain: 0.35, type: 'triangle' });
  }

  death() {
    if (!this.ctx) return;
    this._tone({ freq: 96, endFreq: 30, dur: 1.3, gain: 0.5, type: 'sine', attack: 0.01 });
    this._noise({ dur: 1.0, gain: 0.28, type: 'lowpass', freq: 600, sweepTo: 90, q: 0.5, attack: 0.02 });
  }

  setAmbienceVolume(v) {
    if (this.ambientGain) this.ambientGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.4);
  }
}
