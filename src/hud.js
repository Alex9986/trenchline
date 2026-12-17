/* ==========================================================================
   TRENCHLINE — HUD controller
   Standalone module (no imports, no dependencies). `export class HUD`.
   All DOM is expected to exist when the constructor runs (script is inline at
   the end of <body>). Coordinates for enemy tags / world marker are virtual
   1920x1080 pixels; the HUD root is CSS-scaled to fit the viewport.
   ========================================================================== */

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const MODES = ['menu', 'playing', 'paused', 'dead', 'victory'];
const BAR_CLASSES = ['contested', 'outzone', 'hold', 'boss'];

const VICTORY_COPY = {
  title: 'TOWER SECURED',
  cn: '钟楼已攻克',
  sub: 'WARDEN 倒下，钟楼归于寂静。五段血路走完——干得漂亮，MILLER 中士。',
};

const DEFAULT_MISSION = {
  stamp: 'PHASE 01 / 05',
  title: 'CLEAR THE LOWER VILLAGE',
  subtitle: 'Push through the village. Break the outer picket.',
  objectives: [
    { text: 'Clear the lower village', state: 'active', status: '0 / 6 HOSTILES' },
    { text: 'Take Market Square', state: 'pending', status: 'PENDING' },
    { text: 'Break the outer line', state: 'pending', status: 'PENDING' },
    { text: 'Take the church ridge', state: 'pending', status: 'PENDING' },
    { text: 'Storm the clock tower', state: 'pending', status: 'PENDING' },
  ],
  hostiles: null,
  kills: 0,
  quota: 6,
  bar: null,
};

const DEFAULT_LOADOUT = {
  active: 1,
  slots: [
    { index: 1, shortName: 'M1', name: 'M1 GARAND', active: true },
    { index: 2, shortName: 'M1911', name: 'M1911', active: false },
    { index: 3, shortName: 'KUKRI', name: 'KUKRI', active: false },
  ],
};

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
  victoryTitle: 'victory-title',
  victoryCn: 'victory-cn',
  victorySub: 'victory-sub',

  missionCard: 'mission-card',
  missionPhase: 'mission-phase',
  missionTitle: 'mission-title',
  missionSub: 'mission-sub',
  missionHostiles: 'mission-hostiles',
  missionKills: 'mission-kills',
  missionQuota: 'mission-quota',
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
  bandageMax: 'bandage-max',
  gearState: 'gear-state',
  ammoCard: 'ammo-card',
  ammoName: 'ammo-name',
  ammoMode: 'ammo-mode',
  ammoClip: 'ammo-clip',
  ammoReserve: 'ammo-reserve',
  ammoReserveWrap: 'ammo-reserve-wrap',
  ammoPips: 'ammo-pips',
  reloadFill: 'reload-fill',
  reloadPct: 'reload-pct',
  ammoCal: 'ammo-cal',
  ammoSwitchHint: 'ammo-switch-hint',
  loadout: 'loadout',
  loadoutSlots: 'loadout-slots',
  prompt: 'prompt',
  promptKey: 'prompt-key',
  promptTitle: 'prompt-title',
  promptSubtitle: 'prompt-subtitle',
  promptState: 'prompt-state',
  promptFill: 'prompt-fill',
  bossBar: 'boss-bar',
  bossName: 'boss-name',
  bossTitle: 'boss-title',
  bossPhase: 'boss-phase',
  bossPct: 'boss-pct',
  bossFill: 'boss-fill',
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
    this._muted = false;
    this._loadoutNodes = [];

    this._mission = {
      stamp: DEFAULT_MISSION.stamp,
      title: DEFAULT_MISSION.title,
      subtitle: DEFAULT_MISSION.subtitle,
      objectives: DEFAULT_MISSION.objectives.map((o) => ({ ...o })),
      hostiles: null,
      kills: 0,
      quota: DEFAULT_MISSION.quota,
      bar: null,
    };
    this._vitals = { health: 100, maxHealth: 100, bandages: 3, maxBandages: 3, pulse: 72 };
    this._ammo = {
      slot: 1, name: 'M1 GARAND', shortName: 'M1', type: 'gun',
      clip: 8, clipSize: 8, reserve: 48, reloading: false, reloadProgress: 0,
    };
    this._squad = { playerHealth: 100 };
    this._loadout = { active: 1, slots: DEFAULT_LOADOUT.slots.map((s) => ({ ...s })) };
    this._prompt = null;
    this._boss = null;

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
    this._loadoutNodes = this.el.loadoutSlots
      ? Array.from(this.el.loadoutSlots.children)
          .filter((child) => child.classList && child.classList.contains('loadout-slot'))
          .map((el) => ({
            el,
            key: el.querySelector('kbd'),
            name: el.querySelector('.ls-name'),
            melee: el.querySelector('.ls-melee'),
          }))
      : [];

    // layout / responsive scale ----------------------------------------------
    this._onResize = () => this._layout();
    window.addEventListener('resize', this._onResize);
    this._layout();

    // build dynamic bits ------------------------------------------------------
    this._buildCompass();
    this._makeFilmGrain();
    this._bindButtons();

    // render initial state (all methods are safe to call repeatedly) ----------
    this.updateMission(DEFAULT_MISSION);
    this.updateVitals({ health: 100, maxHealth: 100, bandages: 3, maxBandages: 3, pulse: 72 });
    this.updateAmmo({
      slot: 1, name: 'M1 GARAND', shortName: 'M1', type: 'gun',
      clip: 8, clipSize: 8, reserve: 48, reloading: false, reloadProgress: 0,
    });
    this.updateLoadout(DEFAULT_LOADOUT);
    this.updatePrompt(null);
    this.updateBoss(null);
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
    if (mode === 'victory') {
      // Optional copy overrides; defaults match the 5-chapter tower finale.
      const t = data.title !== undefined && data.title !== null ? String(data.title) : VICTORY_COPY.title;
      const cn = data.cn !== undefined && data.cn !== null ? String(data.cn) : VICTORY_COPY.cn;
      const sub = data.subtitle !== undefined && data.subtitle !== null ? data.subtitle
        : data.sub !== undefined && data.sub !== null ? data.sub : VICTORY_COPY.sub;
      if (this.el.victoryTitle) this.el.victoryTitle.textContent = t;
      if (this.el.victoryCn) this.el.victoryCn.textContent = cn;
      if (this.el.victorySub) this.el.victorySub.textContent = String(sub);
    }

    // Every mode switch starts from a clean transient slate: stale reports /
    // announcements / hints from a previous state must not leak into a new one.
    this._clearTransient();
    if (prev !== mode) {
      const leavingRound = mode === 'menu' || mode === 'dead' || mode === 'victory';
      if (leavingRound) {
        this._clearTags();
        this._hideWorldMarker();
        this._hidePrompt();
        this._hideBoss();
      }
    }
  }

  /* ---------------------------------------------------------------- mission */

  /**
   * v0.2 generic mission state.
   * state = {
   *   stamp, title, subtitle,
   *   objectives: [{ text, state:'done'|'active'|'pending', status }] (3–5 rows),
   *   hostiles: number|null, kills, quota,
   *   bar: null | { kicker,label,state,stateText,valueText,sub,progress,mode }
   * }
   * Fields left undefined keep their previous value; `bar: null` hides the bar;
   * an objectives array replaces the rows. No legacy `phase` dependency.
   */
  updateMission(state = {}) {
    const m = this._mission;
    const s = state && typeof state === 'object' ? state : {};

    if (s.stamp !== undefined) m.stamp = s.stamp === null ? '' : String(s.stamp);
    if (s.title !== undefined) m.title = s.title === null ? '' : String(s.title);
    if (s.subtitle !== undefined) m.subtitle = s.subtitle === null ? '' : String(s.subtitle);
    if (s.hostiles !== undefined) m.hostiles = s.hostiles;
    if (s.kills !== undefined) m.kills = num(s.kills, m.kills);
    if (s.quota !== undefined) m.quota = num(s.quota, m.quota);
    if (s.objectives !== undefined) {
      m.objectives = Array.isArray(s.objectives)
        ? s.objectives.filter((o) => o && typeof o === 'object').map((o) => ({ ...o }))
        : [];
    }
    if (s.bar !== undefined) m.bar = s.bar && typeof s.bar === 'object' ? { ...s.bar } : null;

    // title / phase stamp / subtitle
    if (this.el.missionPhase) this.el.missionPhase.textContent = m.stamp || '';
    if (this.el.missionTitle) this.el.missionTitle.textContent = m.title || '';
    if (this.el.missionSub) this.el.missionSub.textContent = m.subtitle || '';

    // dynamic objectives (3–5 rows; any count is tolerated)
    this._renderObjectives(m.objectives);

    // live strip: hostiles + chapter kills / quota
    if (this.el.missionHostiles) {
      const h = m.hostiles;
      this.el.missionHostiles.textContent = (h === null || h === undefined || h === '' || !Number.isFinite(Number(h)))
        ? '--' : pad2(h);
    }
    if (this.el.missionKills) this.el.missionKills.textContent = pad2(m.kills);
    if (this.el.missionQuota) this.el.missionQuota.textContent = pad2(m.quota);

    // generic capture / hold / hunt / boss bar
    this._applyBar(m.bar);
    return this;
  }

  _ensureObjectiveRow(i) {
    const row = document.createElement('div');
    row.className = 'objective-row';
    row.dataset.obj = String(i);
    const box = document.createElement('span');
    box.className = 'box';
    const label = document.createElement('span');
    label.className = 'obj-label';
    const em = document.createElement('em');
    row.appendChild(box);
    row.appendChild(label);
    row.appendChild(em);
    if (this.el.objectives) this.el.objectives.appendChild(row);
    return { el: row, box, label, em };
  }

  _renderObjectives(objectives) {
    const list = Array.isArray(objectives) ? objectives : [];
    const container = this.el.objectives;
    if (!container) return;

    // reuse the template's rows (and previously created nodes), grow/shrink as needed
    while (this._rows.length < list.length) this._rows.push(this._ensureObjectiveRow(this._rows.length));
    while (this._rows.length > list.length) {
      const rec = this._rows.pop();
      if (rec.el && rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
    }

    for (let i = 0; i < list.length; i++) {
      const obj = list[i] && typeof list[i] === 'object' ? list[i] : {};
      const row = this._rows[i];
      let st = typeof obj.state === 'string' ? obj.state.trim().toLowerCase() : '';
      if (st === 'complete' || st === 'completed' || st === 'done') st = 'done';
      else if (st === 'active' || st === 'current') st = 'active';
      else st = 'pending';
      const isDone = st === 'done';
      const isActive = st === 'active';

      row.el.classList.toggle('done', isDone);
      row.el.classList.toggle('active', isActive);
      row.el.setAttribute('data-state', st);
      row.el.setAttribute('data-obj', String(i));
      if (row.box) row.box.textContent = isDone ? '✓' : isActive ? pad2(i + 1) : '';
      if (row.label) row.label.textContent = obj.text === null || obj.text === undefined ? '' : String(obj.text);
      if (row.em) {
        let status = obj.status;
        if (status === null || status === undefined || status === '') {
          status = isDone ? 'COMPLETE' : isActive ? 'ACTIVE' : 'PENDING';
        }
        row.em.textContent = String(status);
      }
    }
  }

  _applyBar(bar) {
    const el = this.el.objectiveBar;
    if (!el) return;
    if (!bar || typeof bar !== 'object') {
      el.classList.remove('show', ...BAR_CLASSES);
      el.removeAttribute('data-mode');
      el.removeAttribute('data-state');
      return;
    }

    const state = BAR_CLASSES.includes(bar.state) || bar.state === 'active' ? bar.state : 'active';
    el.classList.add('show');
    for (const c of BAR_CLASSES) el.classList.toggle(c, c === state);
    const mode = typeof bar.mode === 'string' && bar.mode ? bar.mode.toLowerCase() : '';
    el.setAttribute('data-mode', mode || 'objective');
    el.setAttribute('data-state', state);

    const kicker = bar.kicker === null || bar.kicker === undefined ? '' : String(bar.kicker);
    const label = bar.label === null || bar.label === undefined ? '' : String(bar.label);
    const stateText = bar.stateText === null || bar.stateText === undefined ? '' : String(bar.stateText);
    const valueText = bar.valueText === null || bar.valueText === undefined ? '' : String(bar.valueText);
    const sub = bar.sub === null || bar.sub === undefined ? '' : String(bar.sub);
    let progress = num(bar.progress, 0);
    if (progress > 1) progress /= 100; // tolerate 0–100 callers
    progress = clamp(progress, 0, 1);

    if (this.el.objectiveMode) this.el.objectiveMode.textContent = kicker;
    if (this.el.objectiveEta) this.el.objectiveEta.textContent = stateText;
    if (this.el.objectiveLabel) this.el.objectiveLabel.textContent = label;
    if (this.el.objectiveValue) {
      this.el.objectiveValue.textContent = valueText;
      // "WARDEN" / "OPEN" read as a status chip; "42%" / "17S" / "3 / 5" stay big.
      this.el.objectiveValue.classList.toggle('is-word', valueText !== '' && !/\d/.test(valueText));
    }
    if (this.el.objectiveSub) this.el.objectiveSub.textContent = sub;
    if (this.el.objectiveFill) this.el.objectiveFill.style.width = (progress * 100).toFixed(1) + '%';
  }

  /* ---------------------------------------------------------------- vitals */

  updateVitals(v = {}) {
    const s = this._vitals;
    const d = v && typeof v === 'object' ? v : {};

    if (d.maxHealth !== undefined && num(d.maxHealth, 0) > 0) s.maxHealth = num(d.maxHealth, s.maxHealth);
    if (d.health !== undefined) s.health = clamp(num(d.health, s.health), 0, s.maxHealth);
    if (d.maxBandages !== undefined && num(d.maxBandages, 0) > 0) s.maxBandages = Math.max(1, Math.round(num(d.maxBandages, s.maxBandages)));
    if (d.bandages !== undefined) s.bandages = clamp(Math.round(num(d.bandages, s.bandages)), 0, s.maxBandages);
    if (d.pulse !== undefined) s.pulse = clamp(num(d.pulse, s.pulse), 0, 240);
    const { health, maxHealth, bandages, maxBandages, pulse } = s;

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
    if (this.el.bandageMax) this.el.bandageMax.textContent = String(maxBandages);
    if (this.el.bandageCount) {
      const bandItem = this.el.bandageCount.closest('.gear > span');
      if (bandItem) bandItem.classList.toggle('band-empty', bandages <= 0);
    }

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

  /* ---------------------------------------------------------------- ammo / active weapon */

  /**
   * updateAmmo({ slot, name, shortName, type:'gun'|'melee', clip, clipSize, reserve, reloading, reloadProgress })
   * - gun: big clip / reserve, SEMI pill, 7 or 8 pips generated from clipSize.
   * - melee: big "∞", MELEE pill, reserve + pips hidden, "MELEE · 近战" + [1][2][3] switch hint.
   * Missing fields keep their previous values; clip:null / clipSize:null never zeroes a gun.
   */
  updateAmmo(a = {}) {
    const s = this._ammo;
    const d = a && typeof a === 'object' ? a : {};

    if (d.slot !== undefined && d.slot !== null && Number.isFinite(Number(d.slot))) s.slot = Math.round(Number(d.slot));
    if (d.name !== undefined && d.name !== null && d.name !== '') s.name = String(d.name);
    if (d.shortName !== undefined && d.shortName !== null && d.shortName !== '') s.shortName = String(d.shortName);

    let type = s.type;
    if (d.type === 'melee' || d.type === 'gun') type = d.type;
    else if (d.clip === null && d.clipSize === null) type = 'melee';
    else if (d.clip !== undefined && d.clip !== null) type = 'gun';
    s.type = type;
    const melee = type === 'melee';

    if (!melee) {
      if (d.clipSize !== undefined && d.clipSize !== null && num(d.clipSize, 0) > 0) {
        s.clipSize = Math.max(1, Math.round(num(d.clipSize, s.clipSize)));
      }
      if (d.clip !== undefined && d.clip !== null) s.clip = clamp(num(d.clip, s.clip), 0, s.clipSize);
      if (d.reserve !== undefined && d.reserve !== null) s.reserve = Math.max(0, Math.round(num(d.reserve, s.reserve)));
      if (d.reloading !== undefined) s.reloading = !!d.reloading;
      if (d.reloadProgress !== undefined) s.reloadProgress = scale01(d.reloadProgress);
      if (!s.reloading) s.reloadProgress = 0;
    } else {
      // keep the last gun counters intact so switching back never flashes 00
      s.reloading = false;
      s.reloadProgress = 0;
    }

    const { clip, clipSize, reserve, reloading } = s;
    const progress = !melee && reloading ? clamp(s.reloadProgress, 0, 1) : 0;
    const low = !melee && clip <= 2;
    const empty = !melee && clip <= 0;

    const card = this.el.ammoCard;
    if (card) {
      card.classList.toggle('melee', melee);
      card.classList.toggle('low', low);
      card.classList.toggle('empty', empty);
      card.classList.toggle('reloading', !melee && reloading);
      card.classList.toggle('needs-reload', !melee && low && !reloading);
    }
    if (this.el.ammoName) this.el.ammoName.textContent = s.name || (melee ? 'KUKRI' : 'M1 GARAND');
    if (this.el.ammoMode) this.el.ammoMode.textContent = melee ? 'MELEE' : 'SEMI';

    if (melee) {
      if (this.el.ammoClip) this.el.ammoClip.textContent = '∞';
      if (this.el.ammoReserve) this.el.ammoReserve.textContent = '';
    } else {
      if (this.el.ammoClip) this.el.ammoClip.textContent = pad2(clip);
      if (this.el.ammoReserve) this.el.ammoReserve.textContent = String(reserve);
      this._ensurePips(clipSize);
      const pipCount = clamp(Math.round(clip), 0, this._pips.length);
      for (let i = 0; i < this._pips.length; i++) this._pips[i].classList.toggle('on', i < pipCount);
    }

    // calibre / flavour footer (static literals only — never user input)
    if (this.el.ammoCal) {
      if (melee) this.el.ammoCal.innerHTML = 'GHURKA ISSUE <b>· KUKRI</b>';
      else if (/1911|PISTOL|COLT/i.test(s.name)) this.el.ammoCal.innerHTML = '.45 ACP <b>· M1911</b>';
      else this.el.ammoCal.innerHTML = '.30-06 SPRINGFIELD <b>· M1</b>';
    }

    const pct = Math.round(progress * 100);
    if (this.el.reloadFill) this.el.reloadFill.style.width = pct + '%';
    if (this.el.reloadPct) this.el.reloadPct.textContent = pct + '%';
    return this;
  }

  _ensurePips(n) {
    const count = clamp(Math.round(num(n, 8)), 1, 12);
    if (this._pips.length === count) return;
    const container = this.el.ammoPips;
    if (!container) { this._pips = []; return; }
    container.textContent = '';
    this._pips = [];
    for (let i = 0; i < count; i++) {
      const pip = document.createElement('i');
      container.appendChild(pip);
      this._pips.push(pip);
    }
  }

  /* ---------------------------------------------------------------- loadout (1 / 2 / 3) */

  _ensureLoadoutChip(i) {
    const el = document.createElement('span');
    el.className = 'loadout-slot';
    el.dataset.slot = String(i + 1);
    const key = document.createElement('kbd');
    key.textContent = String(i + 1);
    const name = document.createElement('span');
    name.className = 'ls-name';
    const melee = document.createElement('span');
    melee.className = 'ls-melee';
    melee.textContent = '近战';
    melee.hidden = true;
    el.appendChild(key);
    el.appendChild(name);
    el.appendChild(melee);
    if (this.el.loadoutSlots) this.el.loadoutSlots.appendChild(el);
    return { el, key, name, melee };
  }

  updateLoadout(lo = {}) {
    const d = lo && typeof lo === 'object' ? lo : {};
    const s = this._loadout;
    if (Array.isArray(d.slots)) {
      s.slots = d.slots.filter((x) => x && typeof x === 'object').map((x) => ({ ...x }));
    }
    if (d.active !== undefined && d.active !== null && Number.isFinite(Number(d.active))) s.active = Math.round(Number(d.active));

    while (this._loadoutNodes.length < s.slots.length) {
      this._loadoutNodes.push(this._ensureLoadoutChip(this._loadoutNodes.length));
    }
    while (this._loadoutNodes.length > s.slots.length) {
      const rec = this._loadoutNodes.pop();
      if (rec.el && rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
    }

    for (let i = 0; i < s.slots.length; i++) {
      const slot = s.slots[i] || {};
      const rec = this._loadoutNodes[i];
      if (!rec) continue;
      const index = Number.isFinite(Number(slot.index)) ? Math.round(Number(slot.index)) : i + 1;
      const isMelee = /KUKRI|MELEE|KNIFE|刀|近战/i.test(String(slot.shortName || '') + ' ' + String(slot.name || '')) || index === 3;
      let short = '';
      if (slot.shortName !== undefined && slot.shortName !== null && slot.shortName !== '') short = String(slot.shortName);
      else if (slot.name !== undefined && slot.name !== null && slot.name !== '') short = String(slot.name);
      else short = isMelee ? '近战' : 'SLOT ' + index;
      const active = slot.active !== undefined ? !!slot.active : s.active === index;

      rec.el.classList.toggle('active', active);
      rec.el.setAttribute('data-slot', String(index));
      rec.el.setAttribute('title', (slot.name ? String(slot.name) : short) + (isMelee ? ' · 近战' : ''));
      if (rec.key) rec.key.textContent = String(index);
      if (rec.name) rec.name.textContent = short;
      if (!rec.melee) {
        rec.melee = document.createElement('span');
        rec.melee.className = 'ls-melee';
        rec.melee.hidden = true;
        rec.el.appendChild(rec.melee);
      }
      if (rec.melee) {
        rec.melee.textContent = '近战';
        rec.melee.hidden = !isMelee;
      }
    }
    return this;
  }

  /* ---------------------------------------------------------------- interaction prompt */

  updatePrompt(prompt) {
    const el = this.el.prompt;
    if (!el) return this;
    if (!prompt || typeof prompt !== 'object' || prompt.visible === false) {
      this._hidePrompt();
      return this;
    }

    const ready = prompt.ready !== false;
    const progress = scale01(prompt.progress);
    const key = prompt.key === null || prompt.key === undefined || prompt.key === '' ? 'E' : String(prompt.key);
    const title = prompt.title === null || prompt.title === undefined ? '' : String(prompt.title);
    const subtitle = prompt.subtitle === null || prompt.subtitle === undefined ? '' : String(prompt.subtitle);
    const state = ready ? 'READY · 就绪' : '补给中… ' + Math.round(progress * 100) + '%';

    if (this.el.promptKey) this.el.promptKey.textContent = key;
    if (this.el.promptTitle) this.el.promptTitle.textContent = title;
    if (this.el.promptSubtitle) this.el.promptSubtitle.textContent = subtitle;
    if (this.el.promptState) this.el.promptState.textContent = state;
    if (this.el.promptFill) this.el.promptFill.style.width = (ready ? 100 : progress * 100).toFixed(1) + '%';

    el.classList.toggle('ready', ready);
    el.classList.toggle('cooldown', !ready);
    el.classList.add('show');
    this._prompt = { ...prompt, ready, progress };
    return this;
  }

  _hidePrompt() {
    const el = this.el.prompt;
    if (el) el.classList.remove('show', 'ready', 'cooldown');
    this._prompt = null;
  }

  /* ---------------------------------------------------------------- boss health */

  updateBoss(boss) {
    const el = this.el.bossBar;
    if (!el) return this;
    if (!boss || typeof boss !== 'object') {
      this._hideBoss();
      return this;
    }

    const prev = this._boss || { name: 'WARDEN', title: '', hp: 0, maxHp: 100, phase: 1 };
    const next = { ...prev };
    if (boss.name !== undefined && boss.name !== null) next.name = String(boss.name);
    if (boss.title !== undefined && boss.title !== null) next.title = String(boss.title);
    if (boss.maxHp !== undefined && num(boss.maxHp, 0) > 0) next.maxHp = num(boss.maxHp, next.maxHp);
    if (boss.hp !== undefined) next.hp = num(boss.hp, next.hp);
    if (boss.phase !== undefined) next.phase = Math.max(1, Math.round(num(boss.phase, next.phase)));
    next.hp = clamp(next.hp, 0, next.maxHp);
    this._boss = next;

    const pct = next.maxHp > 0 ? clamp((next.hp / next.maxHp) * 100, 0, 100) : 0;
    if (this.el.bossName) this.el.bossName.textContent = next.name || 'WARDEN';
    if (this.el.bossTitle) this.el.bossTitle.textContent = next.title || '';
    if (this.el.bossPhase) this.el.bossPhase.textContent = 'PHASE ' + pad2(next.phase);
    if (this.el.bossPct) this.el.bossPct.textContent = Math.round(pct) + '%';
    if (this.el.bossFill) this.el.bossFill.style.width = pct.toFixed(1) + '%';

    el.classList.add('show');
    el.classList.toggle('is-low', pct > 0 && pct <= 30);
    el.classList.toggle('is-dead', pct <= 0);
    return this;
  }

  _hideBoss() {
    const el = this.el.bossBar;
    if (el) el.classList.remove('show', 'is-low', 'is-dead');
    this._boss = null;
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
    if (hm) hm.classList.remove('show', 'kill', 'headshot', 'melee');
    const flash = this.el.damageFlash;
    if (flash) {
      flash.classList.remove('show');
      flash.style.opacity = '0';
    }
  }

  hitmarker(kill = false, headshot = false, kind = 'gun') {
    const el = this.el.hitmarker;
    if (!el) return this;
    const melee = kind === 'melee' || kind === 'knife' || kind === 'kukri';
    if (this._timers.hit) clearTimeout(this._timers.hit);
    el.classList.remove('show', 'kill', 'headshot', 'melee');
    void el.offsetWidth; // restart the CSS animation reliably
    if (kill) el.classList.add('kill');
    if (headshot) el.classList.add('headshot');
    if (melee) el.classList.add('melee');
    el.classList.add('show');
    this._timers.hit = setTimeout(() => {
      el.classList.remove('show', 'kill', 'headshot', 'melee');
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
