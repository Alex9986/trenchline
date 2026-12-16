/* ==========================================================================
   TRENCHLINE — HUD controller
   Standalone module (no imports, no dependencies). `export class HUD`.
   All DOM is expected to exist when the constructor runs (script is inline at
   the end of <body>). Coordinates for enemy tags / world marker are virtual
   1920x1080 pixels; the HUD root is CSS-scaled to fit the viewport.
   ========================================================================== */

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const PHASES = ['clear', 'ridge', 'hold', 'victory'];
const MODES = ['menu', 'playing', 'paused', 'dead', 'victory'];

const TITLES = {
  clear: {
    html: 'CLEAR THE LOWER <br>VILLAGE',
    sub: 'Push through the lower village. Break the outer line.',
    stamp: 'PHASE 01 / 03',
  },
  ridge: {
    html: 'TAKE THE CHURCH <br>RIDGE',
    sub: 'Take the church ridge before nightfall.',
    stamp: 'PHASE 02 / 03',
  },
  hold: {
    html: 'HOLD UNTIL <br>RELIEF ARRIVES',
    sub: 'Dig in. Hold the crossroads until relief arrives.',
    stamp: 'PHASE 03 / 03',
  },
  victory: {
    html: 'CROSSROADS <br>SECURED',
    sub: 'The ridge is ours. The relief column is moving through.',
    stamp: 'PHASE 03 / 03',
  },
};

const MISSION_FIELDS = [
  'phase', 'killed', 'clearTotal', 'capture', 'holdTime', 'holdTotal',
  'contested', 'inZone', 'aliveHostiles', 'wave', 'elapsed',
];

const IDS = {
  hud: 'hud',
  overlay: 'overlay',
  screenMenu: 'screen-menu',
  screenPause: 'screen-pause',
  screenDead: 'screen-dead',
  screenVictory: 'screen-victory',
  btnDeploy: 'btn-deploy',
  btnResume: 'btn-resume',
  btnRestartDead: 'btn-restart-dead',
  btnRestartVictory: 'btn-restart-victory',
  statsVictory: 'stats-victory',
  statsDead: 'stats-dead',

  missionCard: 'mission-card',
  missionPhase: 'mission-phase',
  missionTitle: 'mission-title',
  missionSub: 'mission-sub',
  missionHostiles: 'mission-hostiles',
  missionKills: 'mission-kills',
  missionTotal: 'mission-total',
  objectives: 'mission-objectives',
  compassDir: 'compass-dir',
  compassDeg: 'compass-deg',
  compassTrack: 'compass-track',
  muteFlag: 'mute-flag',
  muteText: 'mute-text',
  audioMini: 'audio-mini',
  selfHpFill: 'self-hp-fill',
  selfHpNum: 'self-hp-num',
  selfRole: 'self-role',
  healthCard: 'health-card',
  healthTone: 'health-tone',
  healthEvac: 'health-evac',
  healthNum: 'health-num',
  healthMax: 'health-max',
  healthCondition: 'health-condition',
  healthTag: 'health-tag',
  healthBar: 'health-bar',
  healthLegend: 'health-legend',
  pulseNum: 'pulse-num',
  bandageCount: 'bandage-count',
  gearState: 'gear-state',
  ammoCard: 'ammo-card',
  ammoClip: 'ammo-clip',
  ammoReserve: 'ammo-reserve',
  ammoPips: 'ammo-pips',
  reloadFill: 'reload-fill',
  reloadPct: 'reload-pct',
  reticle: 'reticle',
  hitmarker: 'hitmarker',
  enemyTags: 'enemy-tags',
  worldMarker: 'world-marker',
  wmState: 'wm-state',
  wmLabel: 'wm-label',
  wmDistance: 'wm-distance',
  notify: 'notify',
  notifyKicker: 'notify-kicker',
  notifyTitle: 'notify-title',
  notifySub: 'notify-sub',
  objectiveBar: 'objective-bar',
  objectiveMode: 'objective-mode',
  objectiveEta: 'objective-eta',
  objectiveLabel: 'objective-label',
  objectiveValue: 'objective-value',
  objectiveFill: 'objective-fill',
  objectiveSub: 'objective-sub',
  report: 'report',
  reportTitle: 'report-title',
  reportMeta: 'report-meta',
  hint: 'hint',
  hintText: 'hint-text',
  damageFlash: 'damage-flash',
  fxGrain: 'fx-grain',
};

/* ---- small pure helpers ---------------------------------------------------- */

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function num(v, fallback = 0) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function pad2(n) {
  const v = Math.max(0, Math.round(num(n, 0)));
  return v < 10 ? '0' + v : String(v);
}

function normDeg(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return 0;
  return ((n % 360) + 360) % 360;
}

function formatDistance(d) {
  if (d === null || d === undefined || d === '') return '-- M';
  if (typeof d === 'number') {
    if (!Number.isFinite(d)) return '-- M';
    return Math.max(0, Math.round(d)) + ' M';
  }
  const s = String(d).trim();
  if (!s) return '-- M';
  if (/^-?\d+(\.\d+)?$/.test(s)) return Math.max(0, Math.round(parseFloat(s))) + ' M';
  return s.toUpperCase();
}

function formatCount(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v)) : '—';
  const s = String(v).trim();
  if (!s) return '—';
  if (/^-?\d+(\.\d+)?$/.test(s)) return String(Math.round(parseFloat(s)));
  return s;
}

function formatAccuracy(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '—';
    const pct = v <= 1 ? v * 100 : v;
    const rounded = Math.round(pct * 10) / 10;
    return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)) + '%';
  }
  const s = String(v).trim();
  if (!s) return '—';
  if (s.endsWith('%')) return s;
  if (/^-?\d+(\.\d+)?$/.test(s)) return formatAccuracy(parseFloat(s));
  return s;
}

function formatElapsed(v) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(String(v).trim())) {
    const secs = Math.max(0, Math.floor(num(v, 0)));
    const mm = Math.floor(secs / 60);
    const ss = secs % 60;
    return String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
  }
  return String(v).trim() || '—';
}

function scale01(v) {
  let n = num(v, 0);
  if (n > 1) n /= 100;
  return clamp(n, 0, 1);
}

/* ========================================================================== */

export class HUD {
  constructor() {
    this.el = {};
    for (const key of Object.keys(IDS)) {
      this.el[key] = document.getElementById(IDS[key]);
    }

    this._mode = null;
    this._handlers = {};
    this._timers = { report: 0, notify: 0, hint: 0, hit: 0, flash: 0 };
    this._tags = new Map();
    this._compassItems = [];
    this._compassDeg = NaN;
    this._compassReady = false;
    this._holdMax = 0;
    this._muted = false;
    this._lastTitlePhase = '';

    this._mission = {
      phase: 'clear', killed: 0, clearTotal: 4, capture: 0, holdTime: 30,
      holdTotal: 30, contested: false, inZone: false, aliveHostiles: 0,
      wave: 0, elapsed: 0,
    };
    this._vitals = { health: 100, maxHealth: 100, bandages: 2, pulse: 72 };
    this._ammo = { clip: 8, clipSize: 8, reserve: 48, reloading: false, reloadProgress: 0 };
    this._squad = { playerHealth: 100 };

    // cached child collections ------------------------------------------------
    if (!this.el.statsVictory) this.el.statsVictory = document.querySelector('[data-stats="victory"]');
    if (!this.el.statsDead) this.el.statsDead = document.querySelector('[data-stats="dead"]');
    this.el.objectives = document.getElementById('mission-objectives');
    this._rows = this.el.objectives
      ? Array.from(this.el.objectives.querySelectorAll('.objective-row')).map((row) => ({
          el: row,
          box: row.querySelector('.box'),
          label: row.querySelector('.obj-label'),
          em: row.querySelector('em'),
        }))
      : [];
    this._pips = this.el.ammoPips ? Array.from(this.el.ammoPips.children) : [];
    this._segments = this.el.healthBar ? Array.from(this.el.healthBar.children) : [];

    // layout / responsive scale ----------------------------------------------
    this._onResize = () => this._layout();
    window.addEventListener('resize', this._onResize);
    this._layout();

    // build dynamic bits ------------------------------------------------------
    this._buildCompass();
    this._makeFilmGrain();
    this._bindButtons();

    // render initial state (all methods are safe to call repeatedly) ----------
    this.updateMission({
      phase: 'clear', killed: 0, clearTotal: 4, capture: 0, holdTime: 30,
      holdTotal: 30, contested: false, inZone: false, aliveHostiles: 0, wave: 0,
    });
    this.updateVitals({ health: 100, maxHealth: 100, bandages: 2, pulse: 72 });
    this.updateAmmo({ clip: 8, clipSize: 8, reserve: 48, reloading: false, reloadProgress: 0 });
    this.updateSquad({ playerHealth: 100 });
    this.updateCompass(0);
    this.setMuted(false);

    this.setMode('menu');
  }

  /* ---------------------------------------------------------------- handlers */

  bindHandlers(handlers = {}) {
    const h = handlers && typeof handlers === 'object' ? handlers : {};
    for (const key of ['onDeploy', 'onResume', 'onRestart']) {
      if (typeof h[key] === 'function') this._handlers[key] = h[key];
    }
    return this;
  }

  _bindButtons() {
    const defs = [
      [this.el.btnDeploy, 'onDeploy'],
      [this.el.btnResume, 'onResume'],
      [this.el.btnRestartDead, 'onRestart'],
      [this.el.btnRestartVictory, 'onRestart'],
    ];
    this._buttonDefs = defs;
    const stop = (e) => { e.stopPropagation(); };
    for (const [btn, action] of defs) {
      if (!btn) continue;
      // Keep button presses from reaching canvas / document game input; never
      // touch pointer lock here — the bound main.js handler owns that.
      btn.addEventListener('pointerdown', stop);
      btn.addEventListener('mousedown', stop);
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        try { btn.blur(); } catch (err) { /* ignore */ }
        const fn = this._handlers[action];
        if (typeof fn !== 'function') return;
        try { fn.call(null); } catch (err) {
          console.error('[TRENCHLINE HUD] ' + action + ' handler failed:', err);
        }
      });
    }
  }

  /* ---------------------------------------------------------------- layout */

  _layout() {
    const w = Math.max(1, window.innerWidth || 1920);
    const h = Math.max(1, window.innerHeight || 1080);
    const fit = Math.min(w / 1920, h / 1080);
    const cover = Math.max(w / 1920, h / 1080);
    const root = document.documentElement;
    root.style.setProperty('--scale', String(fit));
    root.style.setProperty('--scale-cover', String(cover));
  }

  /* ---------------------------------------------------------------- modes */

  setMode(mode, payload = {}) {
    if (!MODES.includes(mode)) mode = 'menu';
    const prev = this._mode;
    const data = payload && typeof payload === 'object' ? payload : {};
    this._mode = mode;

    const overlay = this.el.overlay;
    const hud = this.el.hud;
    const screenKey = mode === 'paused' ? 'pause' : mode;
    const screens = {
      menu: this.el.screenMenu,
      pause: this.el.screenPause,
      dead: this.el.screenDead,
      victory: this.el.screenVictory,
    };
    for (const key of Object.keys(screens)) {
      const el = screens[key];
      if (el) el.classList.toggle('active', key === screenKey);
    }

    if (mode === 'playing') {
      overlay.className = 'overlay';
      overlay.setAttribute('aria-hidden', 'true');
      hud.className = 'hud playing';
      hud.setAttribute('aria-hidden', 'false');
    } else {
      overlay.className = 'overlay visible mode-' + mode;
      overlay.setAttribute('aria-hidden', 'false');
      if (mode === 'paused') {
        hud.className = 'hud playing dimmed';
        hud.setAttribute('aria-hidden', 'false');
      } else {
        hud.className = 'hud';
        hud.setAttribute('aria-hidden', 'true');
      }
    }

    if (mode === 'victory' || mode === 'dead') {
      const stats = data.stats && typeof data.stats === 'object' ? data.stats : data;
      this._renderStats(mode, stats);
    }

    // Every mode switch starts from a clean transient slate: stale reports /
    // announcements / hints from a previous state must not leak into a new one.
    this._clearTransient();
    if (prev !== mode) {
      const leavingRound = mode === 'menu' || mode === 'dead' || mode === 'victory';
      if (leavingRound) {
        this._clearTags();
        this._hideWorldMarker();
        this._holdMax = 0;
      }
    }
  }

  /* ---------------------------------------------------------------- mission */

  updateMission(state = {}) {
    const prevPhase = this._mission.phase;
    const m = this._mission;
    const s = state && typeof state === 'object' ? state : {};
    for (const key of MISSION_FIELDS) {
      if (s[key] !== undefined) m[key] = s[key];
    }
    if (!PHASES.includes(m.phase)) m.phase = prevPhase;
    const phase = m.phase;

    const killed = Math.max(0, Math.round(num(m.killed, 0)));
    const clearTotal = Math.max(0, Math.round(num(m.clearTotal, 4)));
    let capturePct = clamp(num(m.capture, 0), 0, 100);
    if (capturePct > 0 && capturePct < 1) capturePct *= 100; // tolerate 0..1 fractions
    capturePct = clamp(capturePct, 0, 100);
    const holdRaw = Math.max(0, num(m.holdTime, 0));
    const holdSecs = Math.max(0, Math.ceil(holdRaw));
    const contested = !!m.contested;
    const inZone = !!m.inZone;
    const wave = Math.max(0, Math.round(num(m.wave, 0)));
    const alive = m.aliveHostiles;

    // --- title block
    if (this._lastTitlePhase !== phase) {
      this._lastTitlePhase = phase;
      if (this.el.missionTitle) this.el.missionTitle.innerHTML = TITLES[phase].html;
      if (this.el.missionCard) this.el.missionCard.setAttribute('data-phase', phase);
      if (this.el.missionSub) this.el.missionSub.textContent = TITLES[phase].sub;
      if (this.el.missionPhase) this.el.missionPhase.textContent = TITLES[phase].stamp;
    }

    // --- objective rows
    const phaseIndex = phase === 'victory' ? 3 : PHASES.indexOf(phase);
    for (let i = 0; i < this._rows.length; i++) {
      const row = this._rows[i];
      const isDone = i < phaseIndex || phase === 'victory';
      const isActive = !isDone && i === phaseIndex && phase !== 'victory';
      row.el.classList.toggle('done', isDone);
      row.el.classList.toggle('active', isActive);
      if (row.box) row.box.textContent = isDone ? '✓' : isActive ? pad2(i + 1) : '';

      let status = 'PENDING';
      if (i === 0) {
        if (isDone) status = 'COMPLETE';
        else if (isActive) status = (clearTotal > 0 && killed >= clearTotal) ? 'AREA CLEAR' : 'ACTIVE · ' + killed + ' / ' + clearTotal;
      } else if (i === 1) {
        if (isDone) status = 'COMPLETE';
        else if (isActive) status = contested ? 'CONTESTED' : (!inZone ? 'RETURN TO ZONE' : 'ACTIVE · ' + Math.round(capturePct) + '%');
      } else if (i === 2) {
        if (isDone) status = 'COMPLETE';
        else if (isActive) status = contested ? 'CONTESTED' : (!inZone ? 'RETURN TO ZONE' : 'ACTIVE · ' + holdSecs + 'S');
      }
      if (row.em) row.em.textContent = status;
    }

    // --- live strip
    if (this.el.missionHostiles) {
      this.el.missionHostiles.textContent = (alive === null || alive === undefined || !Number.isFinite(Number(alive)))
        ? '--' : pad2(alive);
    }
    if (this.el.missionKills) this.el.missionKills.textContent = pad2(killed);
    if (this.el.missionTotal) this.el.missionTotal.textContent = pad2(clearTotal);

    // --- persistent capture / hold bar
    this._applyObjectiveBar({ phase, prevPhase, capturePct, holdRaw, holdSecs, contested, inZone, wave, m });
    return this;
  }

  _applyObjectiveBar({ phase, capturePct, holdRaw, holdSecs, contested, inZone, wave, m }) {
    const bar = this.el.objectiveBar;
    if (!bar) return;
    const show = phase === 'ridge' || phase === 'hold';
    bar.classList.toggle('show', show);
    if (!show) return;

    const total = num(m.holdTotal, 0);
    if (phase === 'hold') {
      // Hold progress: needs the total hold duration. Prefer state.holdTotal;
      // fall back to the largest holdTime observed this hold (so the clock
      // still reads as progress even if a caller omits holdTotal).
      if (total > 0) this._holdMax = Math.max(this._holdMax, total);
      if (holdRaw > this._holdMax) this._holdMax = holdRaw;
    }

    let label;
    let value;
    let sub;
    let eta;
    let modeText;
    let fill;
    let variant = '';
    let outzone = false;

    if (phase === 'ridge') {
      modeText = 'OBJECTIVE // CHURCH RIDGE';
      value = Math.round(capturePct) + '%';
      fill = capturePct;
      if (contested) {
        variant = 'contested';
        label = 'CONTESTED — CLEAR THE ZONE';
        eta = 'ZONE // CONTESTED';
        sub = 'HOSTILES IN ZONE — CLEAR THEM NOW';
      } else if (!inZone) {
        outzone = true;
        label = 'RETURN TO THE RIDGE';
        eta = 'ZONE // OUT';
        sub = 'CAPTURE PAUSED — RETURN TO THE ZONE';
      } else {
        label = 'TAKING THE RIDGE';
        eta = 'ZONE // HOLDING';
        sub = 'HOLD THE ZONE · CLEARING THE RIDGE';
      }
    } else {
      modeText = 'OBJECTIVE // HOLD THE RIDGE';
      const w = Math.min(2, wave);
      eta = w > 0 ? 'WAVE ' + pad2(w) + ' / 02' : 'RELIEF INBOUND';
      value = holdSecs + 's';
      const denom = total > 0 ? total : this._holdMax;
      fill = denom > 0 ? clamp(1 - holdRaw / denom, 0, 1) * 100 : 0;
      if (contested) {
        variant = 'contested';
        label = 'CONTESTED — CLEAR THE ZONE';
        sub = 'HOSTILES IN ZONE — HOLD THE LINE';
        eta = 'ZONE // CONTESTED';
      } else if (!inZone) {
        outzone = true;
        label = 'RETURN TO THE RIDGE';
        eta = 'ZONE // OUT';
        sub = 'CLOCK PAUSED — RETURN TO THE ZONE';
      } else {
        variant = 'hold';
        label = 'HOLDING THE RIDGE';
        sub = 'HOLD YOUR POSITION · RELIEF INBOUND';
      }
    }

    bar.classList.toggle('contested', variant === 'contested');
    bar.classList.toggle('outzone', outzone);
    bar.classList.toggle('hold', variant === 'hold');

    if (this.el.objectiveMode) this.el.objectiveMode.textContent = modeText;
    if (this.el.objectiveEta) this.el.objectiveEta.textContent = eta;
    if (this.el.objectiveLabel) this.el.objectiveLabel.textContent = label;
    if (this.el.objectiveValue) this.el.objectiveValue.textContent = value;
    if (this.el.objectiveSub) this.el.objectiveSub.textContent = sub;
    if (this.el.objectiveFill) this.el.objectiveFill.style.width = clamp(fill, 0, 100).toFixed(1) + '%';
  }

  /* ---------------------------------------------------------------- vitals */

  updateVitals(v = {}) {
    const s = this._vitals;
    const d = v && typeof v === 'object' ? v : {};

    if (d.maxHealth !== undefined && num(d.maxHealth, 0) > 0) s.maxHealth = num(d.maxHealth, s.maxHealth);
    if (d.health !== undefined) s.health = clamp(num(d.health, s.health), 0, s.maxHealth);
    if (d.bandages !== undefined) s.bandages = Math.max(0, Math.round(num(d.bandages, s.bandages)));
    if (d.pulse !== undefined) s.pulse = clamp(num(d.pulse, s.pulse), 0, 240);
    const { health, maxHealth, bandages, pulse } = s;

    const pct = maxHealth > 0 ? clamp((health / maxHealth) * 100, 0, 100) : 0;
    const hp = Math.round(health);
    const maxHp = Math.round(maxHealth);
    const dead = pct <= 0;
    const crit = pct > 0 && pct <= 35;
    const low = pct > 35 && pct < 75;

    let tone, condition, tag, evac, gearState;
    if (dead) {
      tone = 'KIA'; condition = 'KIA · NO PULSE'; tag = 'DOWN'; evac = 'SIGNAL LOST'; gearState = 'K.I.A.';
    } else if (crit) {
      tone = 'CRITICAL'; condition = 'WOUNDED · CRITICAL'; tag = 'URGENT'; evac = 'EVAC REQUESTED'; gearState = 'MEDIC URGENT';
    } else if (low) {
      tone = 'WOUNDED'; condition = 'WOUNDED · MOBILE'; tag = 'MOBILE'; evac = 'EVAC ON STANDBY'; gearState = 'UNDER FIRE';
    } else {
      tone = 'STABLE'; condition = 'STABLE · MOBILE'; tag = 'READY'; evac = 'EVAC NOT REQUIRED'; gearState = 'IN COMBAT';
    }

    const card = this.el.healthCard;
    if (card) {
      card.classList.toggle('low', low);
      card.classList.toggle('crit', crit);
      card.classList.toggle('dead', dead);
      const dur = pulse > 0 ? clamp((60 / pulse) * 2.6, 0.55, 3.4) : 2;
      card.style.setProperty('--pulse-dur', dur.toFixed(2) + 's');
    }
    if (this.el.healthTone) this.el.healthTone.textContent = tone;
    if (this.el.healthEvac) this.el.healthEvac.textContent = evac;
    if (this.el.healthNum) this.el.healthNum.textContent = String(hp);
    if (this.el.healthMax) this.el.healthMax.textContent = String(maxHp);
    if (this.el.healthCondition) this.el.healthCondition.textContent = condition;
    if (this.el.healthTag) this.el.healthTag.textContent = tag;
    if (this.el.healthLegend) this.el.healthLegend.textContent = hp + ' / ' + maxHp;
    if (this.el.pulseNum) this.el.pulseNum.textContent = String(Math.round(pulse));
    if (this.el.gearState) this.el.gearState.textContent = gearState;
    if (this.el.bandageCount) this.el.bandageCount.textContent = String(bandages);

    // 20-segment health bar: filled segments are ceiling(pct/5); the last
    // filled one gets the amber "edge" accent unless health is full.
    const onCount = dead ? 0 : Math.min(20, Math.ceil(pct / 5));
    for (let i = 0; i < this._segments.length; i++) {
      const seg = this._segments[i];
      const on = i < onCount;
      seg.classList.toggle('on', on);
      seg.classList.toggle('edge', on && i === onCount - 1 && pct < 100);
    }
    if (this.el.healthBar) {
      this.el.healthBar.classList.toggle('low', pct > 35 && pct < 55);
      this.el.healthBar.classList.toggle('crit', crit);
    }
    return this;
  }

  /* ---------------------------------------------------------------- ammo */

  updateAmmo(a = {}) {
    const s = this._ammo;
    const d = a && typeof a === 'object' ? a : {};

    if (d.clipSize !== undefined && num(d.clipSize, 0) > 0) s.clipSize = Math.max(1, Math.round(num(d.clipSize, s.clipSize)));
    if (d.clip !== undefined) s.clip = clamp(num(d.clip, s.clip), 0, s.clipSize);
    if (d.reserve !== undefined) s.reserve = Math.max(0, Math.round(num(d.reserve, s.reserve)));
    if (d.reloading !== undefined) s.reloading = !!d.reloading;
    if (d.reloadProgress !== undefined) s.reloadProgress = scale01(d.reloadProgress);
    if (!s.reloading) s.reloadProgress = 0;

    const { clip, clipSize, reserve, reloading } = s;
    const progress = reloading ? clamp(s.reloadProgress, 0, 1) : 0;
    const low = clip <= 2;
    const empty = clip <= 0;

    const card = this.el.ammoCard;
    if (card) {
      card.classList.toggle('low', low);
      card.classList.toggle('empty', empty);
      card.classList.toggle('reloading', reloading);
      card.classList.toggle('needs-reload', low && !reloading);
    }
    if (this.el.ammoClip) this.el.ammoClip.textContent = pad2(clip);
    if (this.el.ammoReserve) this.el.ammoReserve.textContent = String(reserve);

    const pipCount = clipSize === 8 ? Math.round(clip) : (clip > 0 ? Math.max(1, Math.round((clip / clipSize) * 8)) : 0);
    for (let i = 0; i < this._pips.length; i++) this._pips[i].classList.toggle('on', i < pipCount);

    const pct = Math.round(progress * 100);
    if (this.el.reloadFill) this.el.reloadFill.style.width = pct + '%';
    if (this.el.reloadPct) this.el.reloadPct.textContent = pct + '%';
    return this;
  }

  /* ---------------------------------------------------------------- compass */

  _buildCompass() {
    const track = this.el.compassTrack;
    if (!track) return;
    track.textContent = '';
    const frag = document.createDocumentFragment();
    const items = [];
    // ticks every 5 degrees: long cardinal marks at 45, medium at 15
    for (let deg = 0; deg < 360; deg += 5) {
      const tick = document.createElement('i');
      tick.className = 'ctick' + (deg % 45 === 0 ? ' card' : deg % 15 === 0 ? ' mid' : '');
      tick.setAttribute('aria-hidden', 'true');
      frag.appendChild(tick);
      items.push({ el: tick, angle: deg, kind: 'tick', card: false });
    }
    // labels every 15 degrees: cardinal letters on 45s, 3-digit bearings between
    for (let deg = 0; deg < 360; deg += 15) {
      const label = document.createElement('span');
      const card = deg % 45 === 0;
      if (card) {
        label.className = 'clabel card';
        label.textContent = CARDINALS[Math.round(deg / 45) % 8];
      } else {
        label.className = 'clabel num';
        label.textContent = String(deg).padStart(3, '0');
      }
      label.setAttribute('aria-hidden', 'true');
      frag.appendChild(label);
      items.push({ el: label, angle: deg, kind: 'label', card });
    }
    track.appendChild(frag);
    this._compassItems = items;
    this._compassReady = true;
  }

  updateCompass(degrees) {
    const deg = normDeg(degrees);
    this._compassDeg = deg;
    if (this._compassReady) {
      // window / field of view chosen to match .compass-window (704px wide).
      const W = 704;
      const FOV = 152;
      const HALF = FOV / 2;
      const PPD = W / FOV;
      const nearestCard = (Math.round(deg / 45) * 45) % 360;
      const items = this._compassItems;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        // shortest signed delta, so 359 -> 0 wraps seamlessly
        const delta = ((it.angle - deg + 540) % 360) - 180;
        const ad = Math.abs(delta);
        const edge = it.kind === 'tick' ? HALF + 3 : HALF + 9;
        if (ad > edge) {
          // Items outside the window are clipped by its overflow; fading only
          // via opacity keeps the hidden-HUD visibility inheritance intact.
          if (it.el.style.opacity !== '0') it.el.style.opacity = '0';
          continue;
        }
        it.el.style.left = (50 + (delta * PPD * 100) / W).toFixed(3) + '%';
        const fade = it.kind === 'tick' ? 6 : 12;
        it.el.style.opacity = clamp((HALF - ad) / fade, 0, 1).toFixed(2);
        if (it.kind === 'label' && it.card) {
          it.el.classList.toggle('is-center', it.angle === nearestCard);
        }
      }
    }
    if (this.el.compassDir) this.el.compassDir.textContent = CARDINALS[Math.round(deg / 45) % 8];
    if (this.el.compassDeg) this.el.compassDeg.textContent = String(Math.round(deg) % 360).padStart(3, '0') + '°';
    return this;
  }

  /* ---------------------------------------------------------------- squad */

  updateSquad(sq = {}) {
    const d = sq && typeof sq === 'object' ? sq : {};
    if (d.playerHealth !== undefined) this._squad.playerHealth = clamp(num(d.playerHealth, this._squad.playerHealth), 0, 100);
    const hp = this._squad.playerHealth;
    const rounded = Math.round(hp);
    const down = rounded <= 0;
    const hurt = !down && rounded <= 40;

    if (this.el.selfHpFill) this.el.selfHpFill.style.width = clamp(hp, 0, 100).toFixed(1) + '%';
    if (this.el.selfHpNum) this.el.selfHpNum.textContent = String(rounded);
    if (this.el.selfRole) this.el.selfRole.textContent = down ? 'YOU · K.I.A.' : hurt ? 'YOU · WOUNDED' : 'YOU · ASSAULT';

    const row = this.el.selfHpFill ? this.el.selfHpFill.closest('.soldier') : null;
    if (row) {
      row.classList.toggle('hurt', hurt);
      row.classList.toggle('down', down);
    }
    return this;
  }

  /* ---------------------------------------------------------------- enemy tags */

  updateTags(tags) {
    const list = Array.isArray(tags) ? tags : [];
    const container = this.el.enemyTags;
    if (!container) return this;
    const seen = new Set();

    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t || typeof t !== 'object') continue;
      const id = String(t.id !== undefined && t.id !== null ? t.id : 'enemy-' + i);
      if (seen.has(id)) continue;
      seen.add(id);

      let rec = this._tags.get(id);
      if (!rec) {
        rec = this._createTag(id);
        this._tags.set(id, rec);
        container.appendChild(rec.el);
      }

      const x = Number.isFinite(+t.x) ? +t.x : 0;
      const y = Number.isFinite(+t.y) ? +t.y : 0;
      rec.el.style.left = x.toFixed(1) + 'px';
      rec.el.style.top = y.toFixed(1) + 'px';
      rec.el.style.zIndex = String(Math.max(1, 40 - Math.min(i, 35)));
      // keep opacity reasonable for very distant rank ordering; DOM order is
      // irrelevant because z-index is driven by distance rank (nearest on top)
      rec.name.textContent = t.name ? String(t.name).toUpperCase() : 'ENEMY INFANTRY';
      rec.dist.textContent = formatDistance(t.distance);

      const maxHp = num(t.maxHp, 100) > 0 ? num(t.maxHp, 100) : 100;
      const hp = clamp(num(t.hp, maxHp), 0, maxHp);
      const ratio = hp / maxHp;
      rec.fill.style.width = (ratio * 100).toFixed(1) + '%';
      const stateText = t.state ? String(t.state).toUpperCase() : '';
      rec.state.textContent = stateText;
      const firing = /(FIRE|FIRING|SHOOT|ATTACK|ENGAG|AIM|SUPPRESS)/.test(stateText);
      rec.el.classList.toggle('is-low', ratio <= 0.34 && ratio > 0);
      rec.el.classList.toggle('is-wounded', ratio <= 0.6 && ratio > 0.34);
      rec.el.classList.toggle('is-firing', firing && hp > 0);
      rec.el.classList.toggle('is-dead', hp <= 0);
    }

    // remove tags no longer present
    for (const [id, rec] of this._tags) {
      if (!seen.has(id)) {
        if (rec.el.parentNode === container) container.removeChild(rec.el);
        else if (rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
        this._tags.delete(id);
      }
    }
    return this;
  }

  _createTag(id) {
    const el = document.createElement('div');
    el.className = 'enemy-tag';
    el.dataset.id = id;

    const head = document.createElement('div');
    head.className = 'enemy-tag-head';
    const dia = document.createElement('i');
    dia.className = 'et-dia';
    const name = document.createElement('span');
    name.className = 'et-name';
    name.textContent = 'ENEMY INFANTRY';
    const dist = document.createElement('span');
    dist.className = 'et-dist';
    dist.textContent = '-- M';
    head.appendChild(dia);
    head.appendChild(name);
    head.appendChild(dist);

    const hp = document.createElement('div');
    hp.className = 'enemy-hp';
    const fill = document.createElement('i');
    hp.appendChild(fill);

    const state = document.createElement('div');
    state.className = 'enemy-state';

    el.appendChild(head);
    el.appendChild(hp);
    el.appendChild(state);
    return { el, name, dist, fill, state };
  }

  _clearTags() {
    for (const rec of this._tags.values()) {
      if (rec.el && rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
    }
    this._tags.clear();
  }

  /* ---------------------------------------------------------------- world marker */

  _hideWorldMarker() {
    const el = this.el.worldMarker;
    if (el) el.classList.remove('show', 'contested');
  }

  updateWorldMarker(marker) {
    const el = this.el.worldMarker;
    if (!el) return this;
    if (!marker || typeof marker !== 'object') {
      this._hideWorldMarker();
      return this;
    }
    const x = Number.isFinite(+marker.x) ? +marker.x : 0;
    const y = Number.isFinite(+marker.y) ? +marker.y : 0;
    const contested = marker.state === 'contested';
    el.style.left = x.toFixed(1) + 'px';
    el.style.top = y.toFixed(1) + 'px';
    el.classList.add('show');
    el.classList.toggle('contested', contested);
    if (this.el.wmState) this.el.wmState.textContent = contested ? 'CONTESTED' : 'OBJECTIVE';
    if (this.el.wmLabel) this.el.wmLabel.textContent = marker.label ? String(marker.label).toUpperCase() : (contested ? 'CONTESTED' : 'OBJECTIVE');
    if (this.el.wmDistance) this.el.wmDistance.textContent = formatDistance(marker.distance);
    return this;
  }

  /* ---------------------------------------------------------------- transient feedback */

  _setTimer(name, fn, ms) {
    if (this._timers[name]) clearTimeout(this._timers[name]);
    this._timers[name] = setTimeout(() => {
      this._timers[name] = 0;
      fn();
    }, ms);
  }

  _clearTimers() {
    for (const key of Object.keys(this._timers)) {
      if (this._timers[key]) clearTimeout(this._timers[key]);
      this._timers[key] = 0;
    }
  }

  _clearTransient() {
    this._clearTimers();
    const report = this.el.report;
    if (report) report.classList.remove('show');
    const notify = this.el.notify;
    if (notify) notify.classList.remove('show');
    const hint = this.el.hint;
    if (hint) hint.classList.remove('show');
    const hm = this.el.hitmarker;
    if (hm) hm.classList.remove('show', 'kill', 'headshot');
    const flash = this.el.damageFlash;
    if (flash) {
      flash.classList.remove('show');
      flash.style.opacity = '0';
    }
  }

  hitmarker(kill = false, headshot = false) {
    const el = this.el.hitmarker;
    if (!el) return this;
    if (this._timers.hit) clearTimeout(this._timers.hit);
    el.classList.remove('show', 'kill', 'headshot');
    void el.offsetWidth; // restart the CSS animation reliably
    if (kill) el.classList.add('kill');
    if (headshot) el.classList.add('headshot');
    el.classList.add('show');
    this._timers.hit = setTimeout(() => {
      el.classList.remove('show', 'kill', 'headshot');
      this._timers.hit = 0;
    }, 480);
    return this;
  }

  damageFlash(intensity = 1) {
    const el = this.el.damageFlash;
    if (!el) return this;
    let k = Number(intensity);
    if (!Number.isFinite(k)) k = 1;
    k = clamp(k, 0, 1);
    if (this._timers.flash) clearTimeout(this._timers.flash);
    el.classList.remove('show');
    void el.offsetWidth;
    if (k <= 0) {
      el.style.opacity = '0';
      this._timers.flash = 0;
      return this;
    }
    el.style.setProperty('--flash', (0.16 + k * 0.84).toFixed(3));
    el.classList.add('show');
    this._timers.flash = setTimeout(() => {
      el.classList.remove('show');
      this._timers.flash = 0;
    }, 680);
    return this;
  }

  report(title, meta, tone = 'kill') {
    const el = this.el.report;
    if (!el) return this;
    const titleText = title === null || title === undefined ? '' : String(title);
    let metaText = '';
    if (Array.isArray(meta)) {
      metaText = meta.filter((v) => v !== null && v !== undefined && v !== '').map(String).join(' · ');
    } else if (meta !== null && meta !== undefined) {
      metaText = String(meta);
    }
    let toneKey = typeof tone === 'string' ? tone.trim().toLowerCase() : 'kill';
    toneKey = toneKey.replace(/[^a-z0-9_-]/g, '') || 'kill';
    if (this._timers.report) clearTimeout(this._timers.report);
    if (this.el.reportTitle) this.el.reportTitle.textContent = titleText;
    if (this.el.reportMeta) this.el.reportMeta.textContent = metaText;
    el.classList.remove('show', 'tone-kill', 'tone-danger', 'tone-info', 'tone-headshot', 'tone-objective');
    void el.offsetWidth;
    el.classList.add('tone-' + toneKey);
    el.classList.add('show');
    this._timers.report = setTimeout(() => {
      el.classList.remove('show');
      this._timers.report = 0;
    }, 2400);
    return this;
  }

  notify(title, subtitle, tone = 'info', duration = 2600) {
    const el = this.el.notify;
    if (!el) return this;
    const titleText = title === null || title === undefined ? '' : String(title);
    const subText = subtitle === null || subtitle === undefined ? '' : String(subtitle);
    let dur = Number(duration);
    if (!Number.isFinite(dur) || dur <= 0) dur = 2600;
    dur = clamp(dur, 400, 15000);

    const rawTone = typeof tone === 'string' ? tone.trim().toLowerCase() : 'info';
    const toneKey = rawTone === 'success' ? 'success' : (rawTone === 'danger' || rawTone === 'warning') ? 'danger' : 'info';
    const kicker = toneKey === 'success' ? 'OBJECTIVE SECURED' : toneKey === 'danger' ? 'WARNING // IMMEDIATE' : 'FIELD DISPATCH';

    if (this._timers.notify) clearTimeout(this._timers.notify);
    if (this.el.notifyKicker) this.el.notifyKicker.textContent = kicker;
    if (this.el.notifyTitle) this.el.notifyTitle.textContent = titleText;
    if (this.el.notifySub) this.el.notifySub.textContent = subText;
    el.classList.remove('show', 'tone-info', 'tone-success', 'tone-danger');
    void el.offsetWidth;
    el.classList.add('tone-' + toneKey);
    el.classList.add('show');
    this._timers.notify = setTimeout(() => {
      el.classList.remove('show');
      this._timers.notify = 0;
    }, dur);
    return this;
  }

  hint(text, duration = 1800) {
    const el = this.el.hint;
    if (!el) return this;
    const textValue = text === null || text === undefined ? '' : String(text);
    let dur = Number(duration);
    if (!Number.isFinite(dur) || dur <= 0) dur = 1800;
    dur = clamp(dur, 300, 10000);
    if (this._timers.hint) clearTimeout(this._timers.hint);
    if (this.el.hintText) this.el.hintText.textContent = textValue;
    el.classList.remove('show');
    void el.offsetWidth;
    if (!textValue) { this._timers.hint = 0; return this; }
    el.classList.add('show');
    this._timers.hint = setTimeout(() => {
      el.classList.remove('show');
      this._timers.hint = 0;
    }, dur);
    return this;
  }

  setMuted(muted) {
    this._muted = !!muted;
    if (this.el.muteFlag) this.el.muteFlag.classList.toggle('muted', this._muted);
    if (this.el.muteText) this.el.muteText.textContent = this._muted ? 'MUTED · 静音' : 'AUDIO ON';
    if (this.el.audioMini) this.el.audioMini.textContent = this._muted ? 'OFF' : 'ON';
    return this;
  }

  /* ---------------------------------------------------------------- victory / KIA stats */

  _renderStats(mode, stats) {
    const grid = mode === 'victory' ? this.el.statsVictory : this.el.statsDead;
    if (!grid) return;
    const src = stats && typeof stats === 'object' ? stats : {};
    const cells = grid.querySelectorAll('[data-stat]');
    for (const cell of cells) {
      const key = cell.getAttribute('data-stat');
      let value;
      switch (key) {
        case 'kills': value = formatCount(src.kills); break;
        case 'score': value = formatCount(src.score); break;
        case 'accuracy': value = formatAccuracy(src.accuracy); break;
        case 'elapsed': value = formatElapsed(src.elapsed); break;
        case 'headshots': value = formatCount(src.headshots); break;
        default: value = src[key] === null || src[key] === undefined || src[key] === '' ? '—' : String(src[key]);
      }
      cell.textContent = value;
      cell.classList.toggle('is-empty', value === '—');
    }
  }

  /* ---------------------------------------------------------------- film grain */

  _makeFilmGrain() {
    try {
      const size = 160;
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const ctx = c.getContext && c.getContext('2d');
      if (!ctx) return;
      const img = ctx.createImageData(size, size);
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        const white = Math.random() < 0.5;
        const v = white ? 255 : 0;
        d[i] = v; d[i + 1] = v; d[i + 2] = v;
        d[i + 3] = Math.floor(Math.random() * 58);
      }
      ctx.putImageData(img, 0, 0);
      const url = c.toDataURL('image/png');
      if (this.el.fxGrain) {
        this.el.fxGrain.style.backgroundImage = 'url("' + url + '")';
        this.el.fxGrain.style.backgroundSize = size + 'px ' + size + 'px';
      }
      document.documentElement.style.setProperty('--grain-url', 'url("' + url + '")');
    } catch (err) {
      // CSS fallback grain stays in place when canvas noise is unavailable.
    }
  }
}
