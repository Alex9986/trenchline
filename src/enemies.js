// TRENCHLINE v0.2 — src/enemies.js
// -----------------------------------------------------------------------------
// Owner: enemies.
// Procedural low-poly WWII infantry (rifleman / scout / grenadier) + the WARDEN
// boss (dark officer greatcoat, peaked cap, gold epaulettes, compact SMG),
// hit tests, A* navigation + collision, line-of-sight fire AI, 3-round boss
// bursts, death falls and muzzle FX.
//
// Only imports `three`. No DOM / HUD / external assets.
//
// Integration notes (see docs/CONTRACTS_V2.md §3 / §7):
//   • raycast(origin, dir, maxDist) is read-only. It NEVER changes hp.
//     main: const hit = manager.raycast(...); if (hit) manager.applyDamage(...).
//   • applyDamage(enemy, damage, part, point, opts?) -> { killed, hp, damage, part }
//     `enemy` may be the internal object (returned by spawn / raycast) OR a
//     snapshot entry from `manager.list` (resolved by id) — main's debug
//     killAll() passes list snapshots.
//     opts.direction (THREE.Vector3, the shot direction) biases the fall.
//   • onEnemyKilled(enemy, { part, damage }) fires exactly once, when hp reaches 0.
//   • state: 'IDLE' | 'ALERT' (telegraph/aiming) | 'ADVANCE' | 'ENGAGE' | 'DEAD'.
//   • extra helper: alert(position, radius) -> number newly aggroed (main calls
//     it on player gunfire). advanceTo moves from spawn (not gated on aggro).
//   • aliveInZone(zone?) is a METHOD in v0.2 (zone defaults to the constructor
//     zone; radius + 0.8m). The bound function also coerces to the default count,
//     so the legacy `aliveInZone > 0` getter read keeps working.
//   • spawn roles: village/market/street/ridge/elite/hold/boss (+ legacy clear).
//     role 'boss' or a name containing WARDEN => WARDEN boss: hp 420 (opts.hp
//     overrides), root scale 1.12 (hitboxes scale with it), isBoss=true, role
//     normalised to 'boss', default name 'WARDEN'. list snapshots include
//     { isBoss, role }.
//   • remove(enemyOrSnapshot) withdraws ONE enemy silently (no hp change, no
//     callbacks, no stale timers) — used by main at chapter transitions.
//   • advanceTo uses an A* walk grid (0.35m cells, 0.46m clearance) + string
//     pulling; unreachable targets fall back to straight steering + detours.
// -----------------------------------------------------------------------------

import * as THREE from 'three';

// ===========================================================================
// 1. Public tuning constants
// ===========================================================================

export const HITBOX = Object.freeze({
  head: Object.freeze({ y: 1.68, radius: 0.24 }),
  torso: Object.freeze({ minY: 0.70, maxY: 1.55, halfX: 0.36, halfZ: 0.32 }),
  legs: Object.freeze({ minY: 0.08, maxY: 0.70, halfX: 0.30, halfZ: 0.28 }),
});

export const DAMAGE = Object.freeze({ head: 140, body: 58, legs: 34, maxHp: 100 });

// v0.2 WARDEN boss tuning. `hp` can still be overridden per spawn via opts.hp.
export const BOSS = Object.freeze({
  HP: 420,
  SCALE: 1.12,              // visual + hitbox scale (root.scale); boss is ~2.1m tall
  BURST_SIZE: 3,            // rounds per burst
  BURST_INTERVAL: 0.11,     // seconds between rounds inside a burst
  BURST_COOLDOWN_MIN: 2.2,  // cooldown after the last round of a burst (before the next 0.45s telegraph)
  BURST_COOLDOWN_MAX: 3.0,
  BREAK_COOLDOWN: 0.7,      // re-engage delay after an aborted burst (LOS lost / player died)
  AIM_TELEGRAPH: 0.45,
  BASE_HIT_CHANCE: 0.42,    // slightly more accurate than the regular 0.34
  MOVE_SPEED: 0.9,          // only used when advanceTo is explicitly given
  STRAFE_SPEED: 0.3,
  HOME_RADIUS: 2.0,
  STRAFE_RADIUS: 1.05,
});

export const AI = Object.freeze({
  // awareness
  AGGRO_RANGE: 46,
  EYE_HEIGHT: 1.62,
  // shooting
  FIRE_RANGE: 42,
  FALLOFF_START: 30,
  FALLOFF_MIN: 0.35,
  BASE_HIT_CHANCE: 0.34,
  CROUCH_MULT: 0.72,
  MOVE_MULT: 0.82,
  SPRINT_MULT: 0.65,
  MOVE_SPEED_THRESHOLD: 0.6,
  MIN_HIT_CHANCE: 0.02,
  MAX_HIT_CHANCE: 0.5,
  AIM_TELEGRAPH: 0.45,
  SHOT_INTERVAL_MIN: 1.7, // shot-to-shot seconds (includes the 0.45 telegraph)
  SHOT_INTERVAL_MAX: 2.8,
  DAMAGE_MIN: 6,
  DAMAGE_MAX: 11,
  GROUND_MISS_CHANCE: 0.3,
  // movement
  ADVANCE_STOP_DIST: 1.3,
  HOME_RADIUS: 2.5,
  HOME_STRAFE_RADIUS: 1.55,
  ADVANCE_HOLD_RADIUS: 0.9,
  ENEMY_RADIUS: 0.36,
  // navigation grid (A*): cell size and required clearance radius
  PATH_CELL: 0.35,
  PATH_CLEARANCE: 0.46,
  // death
  SIDE_FALL_CHANCE: 0.5,
});

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

const DEFAULT_NAMES = Object.freeze({
  clear: 'RIFLEMAN', village: 'RIFLEMAN', market: 'RIFLEMAN', street: 'RIFLEMAN',
  ridge: 'SCOUT', elite: 'GRENADIER', hold: 'GRENADIER', boss: 'WARDEN',
});

// Skeleton / anchor positions in enemy-local space (root at the feet, facing +Z).
const HEAD_PIVOT = Object.freeze({ x: 0, y: 1.49, z: 0 });
const ARM_PIVOT = Object.freeze({ x: 0, y: 1.43, z: 0.02 });
const HIP_X = 0.135;
const HIP_Y = 0.88;
const KNEE_DROP = 0.4;
const MUZZLE_LOCAL = Object.freeze({ x: 0.115, y: -0.035, z: 1.085 }); // relative to ARM_PIVOT
const SMG_MUZZLE_LOCAL = Object.freeze({ x: 0.105, y: -0.035, z: 0.845 }); // WARDEN's compact SMG
const FLASH_LIFE = 0.065;
const SMOKE_LIFE = 0.6;

// ===========================================================================
// 2. Palette / archetype specs
// ===========================================================================

const BASE_COLORS = {
  coat: '#59604c', coatLight: '#69705a', coatDark: '#3d4236', skirt: '#454b3b', skirtDark: '#353a2f',
  trousers: '#494f40', trouserDark: '#373c31', helmet: '#3d4238', helmetBand: '#34382f', helmetRim: '#262a24',
  pack: '#55523c', packFlap: '#625c44', roll: '#7b7257', leather: '#33291f', leatherDark: '#231c15', pouch: '#4f3d2a',
  brass: '#b49a63', skin: '#b98d66', skinDark: '#986f50', armband: '#a63d2c', armbandTrim: '#d7bd8b',
  wood: '#6b4a2f', woodDark: '#4e3522', metal: '#2a2c2a', metalLight: '#4a4f48', boot: '#29251f',
  gaiter: '#5a4d37', gaiterDark: '#4a3f2e', sole: '#1e1b17', strap: '#2f271d', canteen: '#57523c', scarf: '#9a8861',
};

const COLORS = {
  rifleman: { ...BASE_COLORS },
  scout: {
    ...BASE_COLORS,
    coat: '#66664e', coatLight: '#75745a', coatDark: '#444639', skirt: '#4e503f', skirtDark: '#3c3e32',
    trousers: '#514d3b', trouserDark: '#3e3b2d', helmet: '#3f4338', helmetBand: '#34382f',
    pack: '#5c5840', packFlap: '#6c6549', roll: '#716b52', leather: '#3c3023', leatherDark: '#261e16',
    pouch: '#57432e', gaiter: '#675940', gaiterDark: '#554933', wood: '#70502f', strap: '#3a2f21',
    canteen: '#5b563e', scarf: '#a18c60',
  },
  grenadier: {
    ...BASE_COLORS,
    coat: '#4c5446', coatLight: '#5c6452', coatDark: '#343a31', skirt: '#3b4136', skirtDark: '#2d322a',
    trousers: '#40463a', trouserDark: '#32372d', helmet: '#383d34', helmetBand: '#2f332c', helmetRim: '#22251f',
    pack: '#4b4b38', packFlap: '#585642', roll: '#6b654f', leather: '#2d241b', leatherDark: '#1f1913',
    pouch: '#493726', wood: '#5d4029', woodDark: '#452e1f', gaiter: '#514633', gaiterDark: '#43392a',
    strap: '#2a2219', canteen: '#4e4b37', boot: '#25221d',
  },
  // WARDEN: dark slate officer greatcoat, crimson facings, gold epaulettes/badges.
  warden: {
    ...BASE_COLORS,
    coat: '#393e45', coatLight: '#4d545d', coatDark: '#23272c', skirt: '#30353b', skirtDark: '#202429',
    trousers: '#3c4045', trouserDark: '#2b2e32', helmet: '#2c3037', helmetBand: '#8e2f28', helmetRim: '#121416',
    pack: '#2c2825', packFlap: '#3b342d', roll: '#6b614f', leather: '#1c1a18', leatherDark: '#0f0e0d', pouch: '#2f2a25',
    brass: '#d4b05a', skin: '#bd926c', skinDark: '#967050', armband: '#9c2d26', armbandTrim: '#d4b05a',
    wood: '#5c3f28', woodDark: '#3f2a1b', metal: '#202326', metalLight: '#5b6165', boot: '#161719',
    gaiter: '#1b1c1e', gaiterDark: '#111214', sole: '#0c0c0d', strap: '#1c1917', canteen: '#3e3b33', scarf: '#c7a95a',
    crimson: '#8e2f28', gold: '#d4b05a', goldDark: '#9c7c36', glove: '#232120',
  },
};

const SPECS = {
  rifleman: { kind: 'rifleman', c: COLORS.rifleman, bulk: 1.0, coatLen: 0.45, pack: 'full', foliage: false, grenades: false, scarf: null, moveSpeed: 1.38, strafeSpeed: 0.52 },
  scout: { kind: 'scout', c: COLORS.scout, bulk: 0.95, coatLen: 0.39, pack: 'small', foliage: true, grenades: false, scarf: COLORS.scout.scarf, moveSpeed: 1.52, strafeSpeed: 0.6 },
  grenadier: { kind: 'grenadier', c: COLORS.grenadier, bulk: 1.1, coatLen: 0.5, pack: 'heavy', foliage: false, grenades: true, scarf: null, moveSpeed: 1.28, strafeSpeed: 0.46 },
  warden: {
    kind: 'warden', c: COLORS.warden, bulk: 1.07, coatLen: 0.63, pack: 'officer', foliage: false, grenades: false, scarf: null,
    officer: true, cap: true, weapon: 'smg', moveSpeed: BOSS.MOVE_SPEED, strafeSpeed: BOSS.STRAFE_SPEED, scale: BOSS.SCALE,
  },
};

// ===========================================================================
// 3. Tiny procedural-geometry toolkit (merged, vertex-coloured, flat shaded)
// ===========================================================================

/** Tapered box centred on the origin: bottom (w0 × d0) at y=-h/2, top (w1 × d1) at y=+h/2. */
function taperBoxGeo(w0, d0, w1, d1, h) {
  const hw0 = w0 * 0.5, hd0 = d0 * 0.5, hw1 = w1 * 0.5, hd1 = d1 * 0.5;
  const y0 = -h * 0.5, y1 = h * 0.5;
  const P = [
    -hw0, y0, hd0, hw0, y0, hd0, hw0, y0, -hd0, -hw0, y0, -hd0, // 0..3 bottom
    -hw1, y1, hd1, hw1, y1, hd1, hw1, y1, -hd1, -hw1, y1, -hd1, // 4..7 top
  ];
  // CCW winding when viewed from outside.
  const IDX = [
    0, 1, 5, 0, 5, 4, // front +Z
    1, 2, 6, 1, 6, 5, // right +X
    2, 3, 7, 2, 7, 6, // back -Z
    3, 0, 4, 3, 4, 7, // left -X
    4, 5, 6, 4, 6, 7, // top +Y
    3, 2, 1, 3, 1, 0, // bottom -Y
  ];
  const pos = new Float32Array(IDX.length * 3);
  for (let i = 0; i < IDX.length; i++) {
    const k = IDX[i] * 3;
    pos[i * 3] = P[k]; pos[i * 3 + 1] = P[k + 1]; pos[i * 3 + 2] = P[k + 2];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return geo;
}

function cylGeo(rTop, rBottom, h, seg = 8, open = false) {
  return new THREE.CylinderGeometry(rTop, rBottom, h, seg, 1, open);
}

const _UP = new THREE.Vector3(0, 1, 0);
const _beamDir = new THREE.Vector3();
const _beamMid = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _qTmp = new THREE.Quaternion();
const _mTmp = new THREE.Matrix4();
const _cTmp = new THREE.Color();
const _eTmp = new THREE.Euler();

function mat4(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  _eTmp.set(rx, ry, rz, 'XYZ');
  _qTmp.setFromEuler(_eTmp);
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), _qTmp, new THREE.Vector3(sx, sy, sz));
}

/** Accumulates transformed, vertex-coloured primitives into one BufferGeometry. */
class GeoBuilder {
  constructor() {
    this.pos = [];
    this.col = [];
  }

  add(geo, color, matrix) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const p = g.attributes.position;
    _cTmp.set(color);
    const cr = _cTmp.r, cg = _cTmp.g, cb = _cTmp.b;
    const e = matrix ? matrix.elements : null;
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      if (e) {
        const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
        const nx = (e[0] * x + e[4] * y + e[8] * z + e[12]) * w;
        const ny = (e[1] * x + e[5] * y + e[9] * z + e[13]) * w;
        const nz = (e[2] * x + e[6] * y + e[10] * z + e[14]) * w;
        x = nx; y = ny; z = nz;
      }
      this.pos.push(x, y, z);
      this.col.push(cr, cg, cb);
    }
    if (g !== geo) g.dispose();
    geo.dispose();
    return this;
  }

  /** Oriented box-beam from a → b with cross-section w × d (tapered to w2 × d2 at b). */
  addBeam(color, ax, ay, az, bx, by, bz, w, d, w2 = w, d2 = d) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return this;
    _beamDir.set(dx / len, dy / len, dz / len);
    _qTmp.setFromUnitVectors(_UP, _beamDir);
    _mTmp.compose(_beamMid.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5), _qTmp, _one);
    return this.add(taperBoxGeo(w, d, w2, d2, len), color, _mTmp);
  }

  build() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.computeVertexNormals(); // non-indexed ⇒ per-face normals (crisp low-poly look)
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

function asBoxFn(B) {
  return (w, h, d, col, x, y, z, rx = 0, ry = 0, rz = 0) => B.add(taperBoxGeo(w, d, w, d, h), col, mat4(x, y, z, rx, ry, rz));
}
function asTapFn(B) {
  return (w0, d0, w1, d1, h, col, x, y, z, rx = 0, ry = 0, rz = 0) => B.add(taperBoxGeo(w0, d0, w1, d1, h), col, mat4(x, y, z, rx, ry, rz));
}
function asCylFn(B) {
  return (rt, rb, h, col, x, y, z, rx = 0, ry = 0, rz = 0, seg = 8, open = false) => B.add(cylGeo(rt, rb, h, seg, open), col, mat4(x, y, z, rx, ry, rz));
}

// ===========================================================================
// 4. Enemy model builders (all in enemy-root space, faces +Z, feet at y≈0)
// ===========================================================================

function buildTorsoGeo(spec) {
  const c = spec.c, b = spec.bulk, B = new GeoBuilder();
  const box = asBoxFn(B), tap = asTapFn(B), cyl = asCylFn(B);
  const officer = !!spec.officer;

  // ---- hips + tunic torso (three stacked tapered blocks)
  tap(0.34 * b, 0.235, 0.385 * b, 0.258, 0.24, c.trousers, 0, 0.90, 0);
  tap(0.385 * b, 0.25, 0.47 * b, 0.288, 0.27, c.coat, 0, 1.135, 0);
  tap(0.47 * b, 0.288, 0.565 * b, 0.315, 0.275, c.coatLight, 0, 1.4075, 0);

  // ---- centre seam + buttons (officer: double-breasted gold buttons)
  if (officer) {
    box(0.03, 0.44, 0.016, c.coatDark, 0, 1.28, 0.148, -0.05);
    for (const sx of [-1, 1]) {
      for (const [by, bz] of [[1.475, 0.166], [1.395, 0.166], [1.315, 0.159], [1.235, 0.152], [1.155, 0.146], [1.075, 0.139]]) {
        box(0.04, 0.032, 0.024, c.gold, sx * 0.085, by, bz);
        box(0.02, 0.016, 0.012, c.goldDark, sx * 0.085, by, bz + 0.014);
      }
    }
  } else {
    box(0.028, 0.25, 0.014, c.coatDark, 0, 1.145, 0.144, -0.075);
    box(0.028, 0.27, 0.014, c.coatDark, 0, 1.405, 0.16, -0.05);
    for (const [by, bz] of [[1.475, 0.168], [1.4, 0.168], [1.325, 0.161], [1.25, 0.153], [1.17, 0.147], [1.09, 0.139]]) {
      box(0.034, 0.028, 0.02, c.brass, 0, by, bz);
    }
  }

  // ---- chest detail: pockets for soldiers / ribbon bar + cross for the officer
  if (officer) {
    const ribbons = ['#a53a2a', '#d4b05a', '#3d6a8a'];
    for (let i = 0; i < 3; i++) box(0.032, 0.034, 0.018, ribbons[i], 0.115 + i * 0.036, 1.468, 0.165);
    box(0.03, 0.085, 0.022, c.gold, 0.145, 1.38, 0.162);
    box(0.082, 0.03, 0.024, c.gold, 0.145, 1.38, 0.164);
    box(0.034, 0.034, 0.028, '#17181a', 0.145, 1.38, 0.168);
  } else {
    for (const sx of [-1, 1]) {
      const px = sx * 0.145 * b;
      box(0.112, 0.1, 0.026, c.coat, px, 1.35, 0.157, -0.035);
      box(0.118, 0.038, 0.034, c.coatDark, px, 1.402, 0.161, -0.035);
      box(0.024, 0.024, 0.016, c.brass, px, 1.396, 0.181);
    }
  }

  // ---- shoulder caps + epaulettes (officer: gold boards with bullion fringe)
  for (const sx of [-1, 1]) {
    box(0.135, 0.085, 0.255, c.coatLight, sx * 0.252 * b, 1.495, 0, 0, 0, -sx * 0.2);
    if (officer) {
      box(0.135, 0.032, 0.17, c.gold, sx * 0.235 * b, 1.557, 0, 0, 0, -sx * 0.17);
      box(0.03, 0.05, 0.16, c.goldDark, sx * 0.3 * b, 1.54, 0, 0, 0, -sx * 0.17);
      for (let k = -2; k <= 2; k++) {
        box(0.018, 0.062, 0.026, c.gold, sx * 0.305 * b, 1.515, k * 0.034, 0, 0, -sx * 0.08);
      }
      box(0.036, 0.036, 0.036, c.goldDark, sx * 0.2 * b, 1.578, 0, 0, 0, -sx * 0.17);
    } else {
      box(0.075, 0.024, 0.15, c.coatDark, sx * 0.205 * b, 1.556, 0, 0, 0, -sx * 0.18);
    }
  }

  // ---- collar
  tap(0.215, 0.175, 0.165, 0.15, 0.085, c.coatDark, 0, 1.55, 0);
  if (officer) {
    // crimson collar tabs with a gold pip
    for (const sx of [-1, 1]) {
      box(0.048, 0.055, 0.022, c.crimson, sx * 0.098, 1.56, 0.082, -0.08, sx * 0.5, 0);
      box(0.02, 0.02, 0.014, c.gold, sx * 0.104, 1.56, 0.096);
    }
  }

  // ---- belt + buckle
  box(0.425 * b, 0.072, 0.29, c.leather, 0, 1.006, 0);
  box(0.078, 0.064, 0.024, c.brass, 0, 1.006, 0.152);
  box(0.04, 0.034, 0.026, c.leatherDark, 0, 1.006, 0.156);

  // ---- belt ammunition pouches (three across the front)
  for (const px of [-0.15, -0.055, 0.04]) {
    box(0.088, 0.11, 0.062, c.pouch, px * b, 0.972, 0.152);
    box(0.093, 0.036, 0.07, c.leatherDark, px * b, 1.012, 0.154);
    box(0.022, 0.022, 0.018, c.brass, px * b, 1.006, 0.193);
  }

  // ---- side gear: canteen (left hip) + bread bag (right hip)
  cyl(0.052, 0.055, 0.15, c.canteen, -0.238 * b, 0.94, 0.02, 0, 0, 0.05, 7);
  cyl(0.028, 0.028, 0.035, c.metalLight, -0.238 * b, 1.025, 0.02, 0, 0, 0.05, 7);
  box(0.085, 0.13, 0.11, c.pack, 0.238 * b, 0.945, -0.035, 0, 0, 0.06);
  box(0.092, 0.045, 0.118, c.packFlap, 0.238 * b, 0.995, -0.035, 0, 0, 0.06);

  // ---- diagonal leather cross straps (front two-part, back to pack)
  B.addBeam(c.strap, 0.2 * b, 1.52, 0.112, 0.02, 1.25, 0.172, 0.05, 0.026);
  B.addBeam(c.strap, 0.02, 1.25, 0.172, -0.2 * b, 1.025, 0.143, 0.05, 0.026);
  B.addBeam(c.strap, 0.2 * b, 1.52, -0.105, 0.09, 1.34, -0.19, 0.05, 0.03);

  // ---- long coat skirt: back tail, side panels, front flaps (open at the front)
  const cl = spec.coatLen;
  const skirtTop = 0.985;
  const skirtMid = skirtTop - cl * 0.5;
  const skirtBot = skirtTop - cl;
  tap(0.4 * b, 0.06, 0.46 * b, 0.072, cl, c.skirt, 0, skirtMid, -0.158, 0.06, 0, 0);
  box(0.47 * b, 0.05, 0.068, c.skirtDark, 0, skirtBot + 0.03, -0.175, 0.06, 0, 0);
  const sideLen = cl - 0.06;
  for (const sx of [-1, 1]) {
    tap(0.078, 0.2, 0.09, 0.25, sideLen, c.skirt, sx * 0.222 * b, skirtTop - sideLen * 0.5, -0.01, 0, 0, sx * 0.07);
    box(0.092, 0.045, 0.25, c.skirtDark, sx * 0.242 * b, skirtBot + 0.085, -0.004, 0, 0, sx * 0.07);
  }
  const frontLen = cl - 0.14;
  for (const sx of [-1, 1]) {
    tap(0.105, 0.042, 0.127, 0.05, frontLen, c.skirt, sx * 0.148 * b, skirtTop - frontLen * 0.5, 0.128, -0.045, 0, 0);
    box(0.128, 0.045, 0.05, c.skirtDark, sx * 0.152 * b, skirtTop - frontLen + 0.025, 0.14, -0.045, 0, 0);
  }
  if (officer) {
    // crimson facing along the greatcoat hem
    box(0.48 * b, 0.018, 0.074, c.crimson, 0, skirtBot + 0.066, -0.177, 0.06, 0, 0);
    for (const sx of [-1, 1]) box(0.132, 0.018, 0.056, c.crimson, sx * 0.152 * b, skirtTop - frontLen + 0.052, 0.142, -0.045, 0, 0);
  }

  // ---- backpacks
  if (spec.pack === 'full' || spec.pack === 'heavy') {
    const heavy = spec.pack === 'heavy';
    const pw = heavy ? 0.385 : 0.335;
    const ph = heavy ? 0.4 : 0.35;
    const pd = heavy ? 0.215 : 0.19;
    const py = 1.265;
    const pz = -0.18 - pd * 0.5;
    tap(pw * 0.9, pd * 0.86, pw, pd, ph, c.pack, 0, py, pz);
    box(pw * 0.98, 0.1, pd * 0.66, c.packFlap, 0, py + ph * 0.5 - 0.02, pz - pd * 0.14, 0.05);
    box(pw * 1.02, 0.04, pd + 0.016, c.leatherDark, 0, py - 0.045, pz);
    for (const sx of [-1, 1]) {
      box(0.036, ph * 0.94, 0.022, c.strap, sx * 0.085, py, pz - pd * 0.5 - 0.011);
      box(0.048, 0.052, 0.028, c.brass, sx * 0.085, py + 0.005, pz - pd * 0.5 - 0.018);
    }
    const rollR = heavy ? 0.072 : 0.062;
    const rollY = py + ph * 0.5 + rollR * 0.82;
    B.add(cylGeo(rollR, rollR, pw * 1.14, 8), c.roll, mat4(0, rollY, pz - 0.005, 0, 0, Math.PI / 2));
    for (const sx of [-1, 1]) box(0.036, rollR * 2.16, rollR * 2.16, c.leather, sx * pw * 0.29, rollY, pz - 0.005);
    // entrenching tool / pouch on the right side, mess tin on the left
    box(0.07, 0.2, 0.1, c.pouch, pw * 0.5 + 0.045, py - 0.02, pz - 0.02);
    box(0.028, 0.1, 0.03, c.metal, pw * 0.5 + 0.045, py + 0.11, pz - 0.035);
    cyl(0.055, 0.055, 0.11, c.metalLight, -(pw * 0.5 + 0.045), py - 0.04, pz - 0.01, 0, 0, 0, 7);
  } else if (spec.pack === 'officer') {
    // WARDEN: officer half-cape with crimson lining, leather map case, binocular case
    tap(0.46 * b, 0.045, 0.54 * b, 0.06, 0.44, c.coatDark, 0, 1.3, -0.182, 0.09, 0, 0);
    box(0.42 * b, 0.05, 0.026, c.crimson, 0, 1.09, -0.232, 0.09, 0, 0);
    box(0.5 * b, 0.05, 0.11, c.coatLight, 0, 1.5, -0.145, 0.14, 0, 0);
    for (const sx of [-1, 1]) box(0.05, 0.03, 0.15, c.gold, sx * 0.25 * b, 1.512, -0.14, 0.12, 0, -sx * 0.15);
    box(0.215, 0.17, 0.075, c.leather, 0.08, 1.01, -0.245, 0.04, 0, 0);
    box(0.22, 0.06, 0.085, c.leatherDark, 0.08, 1.085, -0.248, 0.04, 0, 0);
    box(0.05, 0.05, 0.022, c.gold, 0.08, 1.06, -0.292);
    cyl(0.055, 0.06, 0.13, c.pack, -0.235, 1.0, -0.2, 0, 0, 0.08, 7);
    box(0.125, 0.035, 0.125, c.leatherDark, -0.235, 1.03, -0.2, 0, 0, 0.08);
  } else {
    // scout: light assault pack + bedroll
    tap(0.25, 0.12, 0.29, 0.15, 0.3, c.pack, 0, 1.28, -0.235);
    box(0.295, 0.085, 0.065, c.packFlap, 0, 1.405, -0.273, 0.07);
    box(0.3, 0.036, 0.145, c.leatherDark, 0, 1.28, -0.235);
    for (const sx of [-1, 1]) box(0.03, 0.27, 0.022, c.strap, sx * 0.08, 1.28, -0.315);
    B.add(cylGeo(0.05, 0.05, 0.37, 8), c.roll, mat4(0, 1.452, -0.245, 0, 0, Math.PI / 2));
    for (const sx of [-1, 1]) box(0.032, 0.11, 0.11, c.leather, sx * 0.105, 1.452, -0.245);
    box(0.075, 0.16, 0.105, c.pouch, 0.165, 1.19, -0.25);
  }

  // ---- grenadier: stick grenades tucked into the right side of the belt
  if (spec.grenades) {
    for (const gx of [0.19, 0.265]) {
      box(0.028, 0.17, 0.03, c.woodDark, gx * b, 0.94, 0.105, 0.08, 0, 0.08);
      box(0.062, 0.078, 0.062, c.metalLight, gx * b, 1.035, 0.105, 0.08, 0, 0.08);
      box(0.068, 0.018, 0.068, c.metal, gx * b, 1.08, 0.105, 0.08, 0, 0.08);
    }
  }

  return B.build();
}

function buildHeadGeo(spec) {
  const c = spec.c, B = new GeoBuilder();
  const box = asBoxFn(B), tap = asTapFn(B), cyl = asCylFn(B);
  const officer = !!spec.officer;

  // neck
  tap(0.1, 0.105, 0.115, 0.115, 0.13, c.skinDark, 0, 1.545, 0);
  // skull + jaw
  B.add(new THREE.SphereGeometry(1, 9, 7), c.skin, mat4(0, 1.638, 0.022, 0, 0, 0, 0.132, 0.152, 0.143));
  tap(0.1, 0.115, 0.168, 0.15, 0.115, c.skin, 0, 1.582, 0.038);

  // ears + chin strap (the officer's cap has a gold cord instead, see below)
  for (const sx of [-1, 1]) {
    box(0.026, 0.066, 0.05, c.skinDark, sx * 0.134, 1.638, 0.018);
    if (!officer) {
      B.addBeam(c.leatherDark, sx * 0.15, 1.67, 0.045, sx * 0.08, 1.585, 0.115, 0.018, 0.018);
      B.addBeam(c.leatherDark, sx * 0.08, 1.585, 0.115, sx * 0.03, 1.55, 0.14, 0.018, 0.018);
    }
  }

  // nose
  tap(0.036, 0.062, 0.026, 0.032, 0.072, c.skinDark, 0, 1.628, 0.178, -0.18);

  // brows (shadow strip) + eyes + mouth
  for (const sx of [-1, 1]) {
    box(0.058, 0.02, 0.02, '#2b241c', sx * 0.052, 1.666, 0.156);
    box(0.034, 0.018, 0.016, '#171411', sx * 0.052, 1.652, 0.168);
  }
  box(0.055, 0.013, 0.016, '#684435', 0, 1.572, 0.168);

  if (officer) {
    // ---- WARDEN: moustache + peaked officer cap (dark crown, crimson band, black visor, gold badge/cords)
    box(0.08, 0.022, 0.024, '#3b2c22', 0, 1.589, 0.174);
    // band + crimson piping
    B.add(cylGeo(0.2, 0.192, 0.08, 10, true), c.helmet, mat4(0, 1.757, 0.006, 0, 0, 0, 1, 1, 1.04));
    B.add(cylGeo(0.203, 0.194, 0.034, 10, true), c.crimson, mat4(0, 1.728, 0.007, 0, 0, 0, 1, 1, 1.045));
    // flared crown + flat top
    B.add(cylGeo(0.238, 0.2, 0.105, 10), c.helmet, mat4(0, 1.838, 0.008, 0, 0, 0, 1, 1, 1.06));
    B.add(cylGeo(0.238, 0.238, 0.022, 10), c.helmet, mat4(0, 1.896, 0.008, 0, 0, 0, 1, 1, 1.06));
    // black patent visor (two stacked plates so it reads as a peak)
    box(0.3, 0.03, 0.15, c.helmetRim, 0, 1.728, 0.225, -0.22, 0, 0);
    box(0.25, 0.022, 0.085, c.helmetRim, 0, 1.714, 0.265, -0.3, 0, 0);
    // gold cap badge (crimson centre), gold cords, side buttons
    box(0.055, 0.062, 0.024, c.gold, 0, 1.792, 0.207);
    box(0.026, 0.032, 0.028, c.crimson, 0, 1.792, 0.212);
    box(0.022, 0.06, 0.02, c.gold, -0.06, 1.782, 0.2, 0, 0.3, -0.3);
    box(0.022, 0.06, 0.02, c.gold, 0.06, 1.782, 0.2, 0, -0.3, 0.3);
    B.addBeam(c.gold, -0.185, 1.757, 0.09, -0.06, 1.752, 0.215, 0.016, 0.016);
    B.addBeam(c.gold, 0.185, 1.757, 0.09, 0.06, 1.752, 0.215, 0.016, 0.016);
    box(0.03, 0.03, 0.03, c.gold, -0.19, 1.752, 0.075);
    box(0.03, 0.03, 0.03, c.gold, 0.19, 1.752, 0.075);
  } else {
    // helmet: dome + flared rim + band + rear neck guard
    B.add(new THREE.SphereGeometry(1, 10, 6, 0, TAU, 0, Math.PI * 0.56), c.helmet, mat4(0, 1.715, 0.006, 0, 0, 0, 0.207, 0.13, 0.218));
    B.add(cylGeo(0.198, 0.24, 0.046, 10, true), c.helmetRim, mat4(0, 1.703, 0.008, 0.03, 0, 0, 1, 1, 1.06));
    B.add(cylGeo(0.196, 0.206, 0.026, 10, true), c.helmetBand, mat4(0, 1.732, 0.005, 0, 0, 0, 1, 1, 1.05));
    box(0.3, 0.085, 0.04, c.helmetRim, 0, 1.635, -0.2, 0.22, 0, 0);
    for (const sx of [-1, 1]) box(0.022, 0.022, 0.02, c.metalLight, sx * 0.198, 1.715, 0.05);
  }

  // scout: scrim / foliage looped around the helmet
  if (spec.foliage) {
    const fcols = ['#5c6444', '#4a5237', '#6b6042', '#7a6c46', '#525a3e'];
    const fn = 9;
    for (let i = 0; i < fn; i++) {
      const ang = (i / fn) * TAU + 0.35;
      const rr = 0.205 + ((i % 3) - 1) * 0.012;
      const x = Math.sin(ang) * rr;
      const z = Math.cos(ang) * rr + 0.006;
      const y = 1.733 + (i % 3) * 0.014;
      box(0.082 + (i % 2) * 0.022, 0.03, 0.058, fcols[i % fcols.length], x, y, z,
        0.25 * Math.sin(i * 1.7), ang, 0.35 * Math.cos(i * 2.3));
    }
    box(0.035, 0.11, 0.03, fcols[2], 0.165, 1.665, 0.105, 0.15, 0, -0.2);
    box(0.032, 0.09, 0.028, fcols[1], -0.185, 1.68, 0.06, 0.1, 0, 0.25);
  }

  // scout: neck scarf with a hanging tail on the chest
  if (spec.scarf) {
    B.add(cylGeo(0.135, 0.155, 0.085, 9, true), spec.scarf, mat4(0, 1.555, 0, 0, 0, 0, 1, 1, 0.95));
    box(0.075, 0.18, 0.035, spec.scarf, -0.09, 1.49, 0.145, 0.12, 0, 0.1);
    box(0.06, 0.13, 0.03, spec.scarf, -0.1, 1.4, 0.15, 0.2, 0, 0.06);
  }

  const geo = B.build();
  geo.translate(-HEAD_PIVOT.x, -HEAD_PIVOT.y, -HEAD_PIVOT.z);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function buildArmsGeo(spec) {
  const c = spec.c, b = spec.bulk, B = new GeoBuilder();
  const box = asBoxFn(B);
  const lerp3 = (a, b3, t) => [a[0] + (b3[0] - a[0]) * t, a[1] + (b3[1] - a[1]) * t, a[2] + (b3[2] - a[2]) * t];

  // ---- two-handed aiming pose (rifle points +Z, held on the right side)
  const rS = [0.283 * b, 1.43, 0.0], rE = [0.345 * b, 1.262, 0.115], rW = [0.175, 1.318, 0.14];
  const lS = [-0.283 * b, 1.43, 0.0], lE = [-0.3 * b, 1.252, 0.195], lW = [-0.025, 1.345, 0.505];

  // right arm (trigger hand)
  B.addBeam(c.coat, rS[0], rS[1], rS[2], rE[0], rE[1], rE[2], 0.112 * b, 0.12);
  B.addBeam(c.coatLight, rE[0], rE[1], rE[2], rW[0], rW[1], rW[2], 0.09 * b, 0.098);
  B.addBeam(c.coatDark, ...lerp3(rE, rW, 0.82), ...lerp3(rE, rW, 1.04), 0.098 * b, 0.105);
  box(0.08, 0.09, 0.105, c.skin, 0.14, 1.33, 0.15, 0.2, 0.1, 0);
  box(0.034, 0.045, 0.06, c.skinDark, 0.098, 1.37, 0.16, 0.2, 0, 0.2);

  // left arm (support hand, reaches across to the fore-end)
  B.addBeam(c.coat, lS[0], lS[1], lS[2], lE[0], lE[1], lE[2], 0.112 * b, 0.12);
  B.addBeam(c.coatLight, lE[0], lE[1], lE[2], lW[0], lW[1], lW[2], 0.09 * b, 0.098);
  B.addBeam(c.coatDark, ...lerp3(lE, lW, 0.82), ...lerp3(lE, lW, 1.04), 0.098 * b, 0.105);
  box(0.088, 0.072, 0.115, c.skin, 0.032, 1.36, 0.555, -0.12, 0, 0);
  box(0.075, 0.03, 0.07, c.skin, 0.075, 1.404, 0.52, 0, 0, 0.05);
  box(0.072, 0.03, 0.062, c.skinDark, 0.08, 1.402, 0.595, 0, 0, 0.05);

  // red armband with pale stripe on the left upper arm
  B.addBeam(c.armband, ...lerp3(lS, lE, 0.46), ...lerp3(lS, lE, 0.7), 0.124 * b, 0.134);
  B.addBeam(c.armbandTrim, ...lerp3(lS, lE, 0.56), ...lerp3(lS, lE, 0.61), 0.128 * b, 0.138);

  // ---- rifle (built in root space; zTap = tapered box laid along +Z)
  const xR = 0.115;
  const zTap = (col, w0, h0, w1, h1, len, y, zc) => B.add(taperBoxGeo(w0, h0, w1, h1, len), col, mat4(xR, y, zc, Math.PI / 2, 0, 0));
  zTap(c.wood, 0.056, 0.14, 0.05, 0.09, 0.265, 1.365, 0.0025); // butt stock
  zTap(c.metal, 0.062, 0.147, 0.058, 0.14, 0.024, 1.365, -0.142); // butt plate
  zTap(c.wood, 0.05, 0.074, 0.052, 0.08, 0.21, 1.367, 0.225); // wrist / grip
  zTap(c.metal, 0.054, 0.09, 0.05, 0.078, 0.2, 1.39, 0.3); // receiver
  box(0.03, 0.024, 0.15, c.metalLight, xR, 1.44, 0.27); // bolt rail
  box(0.032, 0.03, 0.034, c.metal, xR + 0.046, 1.392, 0.235); // bolt handle
  box(0.036, 0.036, 0.036, c.metalLight, xR + 0.072, 1.378, 0.235); // bolt knob
  box(0.038, 0.03, 0.042, c.metal, xR, 1.442, 0.405); // rear sight
  box(0.024, 0.036, 0.09, c.metal, xR, 1.322, 0.215); // trigger guard
  box(0.014, 0.032, 0.016, c.metalLight, xR, 1.33, 0.2); // trigger
  box(0.048, 0.1, 0.08, c.metal, xR, 1.328, 0.29, 0.08); // magazine
  zTap(c.woodDark, 0.05, 0.064, 0.046, 0.052, 0.36, 1.365, 0.53); // fore-end
  zTap(c.wood, 0.043, 0.04, 0.038, 0.036, 0.265, 1.412, 0.565); // upper handguard
  zTap(c.metal, 0.028, 0.028, 0.022, 0.022, 0.42, 1.395, 0.865); // barrel
  box(0.062, 0.078, 0.028, c.metal, xR, 1.388, 0.71); // barrel band (front)
  box(0.058, 0.07, 0.026, c.metalLight, xR, 1.387, 0.55); // barrel band (rear)
  box(0.032, 0.02, 0.05, c.metal, xR, 1.408, 1.0); // front sight base
  box(0.014, 0.05, 0.024, c.metal, xR, 1.438, 1.0); // front sight post
  zTap(c.metal, 0.036, 0.036, 0.032, 0.032, 0.04, 1.395, 1.08); // muzzle
  box(0.012, 0.012, 0.36, c.metalLight, xR - 0.006, 1.36, 0.84); // cleaning rod
  B.addBeam(c.strap, xR - 0.008, 1.335, 0.15, xR - 0.008, 1.292, 0.43, 0.016, 0.03);
  B.addBeam(c.strap, xR - 0.008, 1.292, 0.43, xR - 0.008, 1.335, 0.71, 0.016, 0.03);

  const geo = B.build();
  geo.translate(-ARM_PIVOT.x, -ARM_PIVOT.y, -ARM_PIVOT.z);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * WARDEN officer arms + compact SMG (MP40-style): dark gloves, crimson/gold cuffs,
 * gold aiguillette, red armband with gold stripe. Built in root space and shifted
 * to the ARM_PIVOT like the regular rifle arms.
 */
function buildWardenArmsGeo(spec) {
  const c = spec.c, b = spec.bulk, B = new GeoBuilder();
  const box = asBoxFn(B);
  const lerp3 = (a, b3, t) => [a[0] + (b3[0] - a[0]) * t, a[1] + (b3[1] - a[1]) * t, a[2] + (b3[2] - a[2]) * t];

  // ---- arms
  const rS = [0.278 * b, 1.43, 0.0], rE = [0.34 * b, 1.262, 0.1], rW = [0.18, 1.31, 0.17];
  const lS = [-0.275 * b, 1.43, 0.0], lE = [-0.3 * b, 1.255, 0.18], lW = [-0.03, 1.345, 0.47];

  // right arm (trigger hand): dark sleeve, crimson cuff with gold braid, black glove
  B.addBeam(c.coat, rS[0], rS[1], rS[2], rE[0], rE[1], rE[2], 0.115 * b, 0.122);
  B.addBeam(c.coatLight, rE[0], rE[1], rE[2], rW[0], rW[1], rW[2], 0.092 * b, 0.1);
  B.addBeam(c.crimson, ...lerp3(rE, rW, 0.76), ...lerp3(rE, rW, 0.9), 0.102 * b, 0.11);
  B.addBeam(c.gold, ...lerp3(rE, rW, 0.9), ...lerp3(rE, rW, 0.95), 0.104 * b, 0.112);
  B.addBeam(c.coatDark, ...lerp3(rE, rW, 0.95), ...lerp3(rE, rW, 1.05), 0.098 * b, 0.105);
  box(0.082, 0.09, 0.1, c.glove, 0.14, 1.318, 0.225, 0.25, 0.1, 0);
  box(0.034, 0.045, 0.06, c.glove, 0.1, 1.36, 0.225, 0.2, 0, 0.2);

  // left arm (support hand on the magazine housing / barrel shroud)
  B.addBeam(c.coat, lS[0], lS[1], lS[2], lE[0], lE[1], lE[2], 0.115 * b, 0.122);
  B.addBeam(c.coatLight, lE[0], lE[1], lE[2], lW[0], lW[1], lW[2], 0.092 * b, 0.1);
  B.addBeam(c.crimson, ...lerp3(lE, lW, 0.76), ...lerp3(lE, lW, 0.9), 0.102 * b, 0.11);
  B.addBeam(c.gold, ...lerp3(lE, lW, 0.9), ...lerp3(lE, lW, 0.95), 0.104 * b, 0.112);
  B.addBeam(c.coatDark, ...lerp3(lE, lW, 0.95), ...lerp3(lE, lW, 1.05), 0.098 * b, 0.105);
  box(0.088, 0.07, 0.115, c.glove, 0.04, 1.365, 0.52, -0.1, 0, 0);
  box(0.07, 0.028, 0.07, c.glove, 0.08, 1.405, 0.505, 0, 0, 0.05);
  box(0.066, 0.028, 0.06, c.glove, 0.083, 1.4, 0.575, 0, 0, 0.05);

  // red armband with gold stripe on the support arm
  B.addBeam(c.armband, ...lerp3(lS, lE, 0.46), ...lerp3(lS, lE, 0.7), 0.127 * b, 0.136);
  B.addBeam(c.armbandTrim, ...lerp3(lS, lE, 0.56), ...lerp3(lS, lE, 0.61), 0.131 * b, 0.14);

  // gold aiguillette cord on the right shoulder
  B.addBeam(c.gold, rS[0] - 0.01, 1.505, 0.06, 0.235 * b, 1.36, 0.175, 0.018, 0.018);
  B.addBeam(c.gold, 0.235 * b, 1.36, 0.175, 0.26 * b, 1.27, 0.16, 0.018, 0.018);

  // ---- compact SMG (MP40-style) on the right side, pointing +Z
  const xO = 0.105, yO = 1.39;
  // receiver + top rail
  box(0.06, 0.09, 0.36, c.metal, xO, yO, 0.28);
  box(0.034, 0.024, 0.3, c.metalLight, xO, yO + 0.052, 0.28);
  // folded wire stock + butt plate
  box(0.018, 0.018, 0.17, c.metalLight, xO, yO - 0.03, -0.02);
  box(0.018, 0.018, 0.17, c.metalLight, xO, yO + 0.035, -0.02);
  box(0.07, 0.13, 0.028, c.metal, xO, yO - 0.005, -0.11);
  box(0.022, 0.1, 0.02, c.metalLight, xO, yO + 0.002, 0.08);
  // rear sight
  box(0.042, 0.03, 0.032, c.metal, xO, yO + 0.072, 0.145);
  // barrel shroud + cooling vents, barrel + muzzle nut
  box(0.054, 0.058, 0.24, c.metal, xO, yO, 0.565);
  for (const vz of [0.49, 0.54, 0.59, 0.64]) box(0.06, 0.014, 0.02, '#0d0e10', xO, yO + 0.022, vz);
  box(0.028, 0.03, 0.16, c.metal, xO, yO + 0.005, 0.755);
  box(0.042, 0.042, 0.036, c.metalLight, xO, yO + 0.005, 0.845);
  // front sight
  box(0.03, 0.02, 0.05, c.metal, xO, yO + 0.022, 0.71);
  box(0.014, 0.058, 0.024, c.metal, xO, yO + 0.055, 0.71);
  // magazine housing + long magazine
  box(0.058, 0.08, 0.11, c.metal, xO, yO - 0.03, 0.36);
  box(0.044, 0.24, 0.075, c.metal, xO, yO - 0.145, 0.335, 0.12, 0, 0);
  box(0.05, 0.028, 0.08, c.metalLight, xO, yO - 0.268, 0.35, 0.12, 0, 0);
  // pistol grip + trigger guard
  box(0.048, 0.14, 0.064, c.woodDark, 0.108, 1.305, 0.225, 0.28, 0, 0);
  box(0.02, 0.03, 0.09, c.metal, xO, 1.33, 0.285);
  box(0.014, 0.03, 0.016, c.metalLight, xO, 1.335, 0.27);
  // sling
  B.addBeam(c.strap, xO - 0.006, 1.34, 0.13, xO - 0.006, 1.3, 0.42, 0.016, 0.028);
  B.addBeam(c.strap, xO - 0.006, 1.3, 0.42, xO - 0.006, 1.34, 0.68, 0.016, 0.028);

  const geo = B.build();
  geo.translate(-ARM_PIVOT.x, -ARM_PIVOT.y, -ARM_PIVOT.z);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Thigh geometry, relative to the hip joint (hip at origin, leg hangs down -Y). */
function buildThighGeo(spec) {
  const c = spec.c, b = spec.bulk, B = new GeoBuilder();
  B.add(taperBoxGeo(0.135 * b, 0.15, 0.178 * b, 0.195, 0.44), c.trousers, mat4(0, -0.2, 0));
  B.add(taperBoxGeo(0.128 * b, 0.03, 0.132 * b, 0.03, 0.085), c.trouserDark, mat4(0, -0.355, 0.086, -0.06));
  B.add(taperBoxGeo(0.028, 0.1, 0.03, 0.108, 0.115), c.packFlap, mat4(0.09 * b, -0.23, 0.005, 0, 0, 0.02));
  return B.build();
}

/** Lower leg + gaiter + boot, relative to the knee joint. */
function buildCalfGeo(spec) {
  const c = spec.c, b = spec.bulk, B = new GeoBuilder();
  B.add(taperBoxGeo(0.108 * b, 0.12, 0.136 * b, 0.15, 0.3), c.trousers, mat4(0, -0.158, 0));
  B.add(taperBoxGeo(0.128 * b, 0.07, 0.126 * b, 0.07, 0.085), c.trouserDark, mat4(0, -0.012, 0.06, 0.22));
  // puttee / gaiter with wrap bands
  B.add(taperBoxGeo(0.1 * b, 0.112, 0.128 * b, 0.146, 0.205), c.gaiter, mat4(0, -0.232, 0.004));
  B.add(taperBoxGeo(0.112 * b, 0.132, 0.11 * b, 0.132, 0.024), c.leatherDark, mat4(0, -0.16, 0.006, 0, 0, 0.18));
  B.add(taperBoxGeo(0.121 * b, 0.14, 0.118 * b, 0.14, 0.024), c.gaiterDark, mat4(0, -0.262, 0.008, 0, 0, -0.14));
  // boot: shaft, foot, toe cap, heel, sole
  B.add(taperBoxGeo(0.115 * b, 0.14, 0.11 * b, 0.14, 0.12), c.boot, mat4(0, -0.375, 0));
  B.add(taperBoxGeo(0.132 * b, 0.25, 0.124 * b, 0.25, 0.115), c.boot, mat4(0, -0.405, 0.045));
  B.add(taperBoxGeo(0.138 * b, 0.075, 0.13 * b, 0.075, 0.085), c.leatherDark, mat4(0, -0.418, 0.155));
  B.add(taperBoxGeo(0.125 * b, 0.07, 0.12 * b, 0.07, 0.09), c.boot, mat4(0, -0.408, -0.065));
  B.add(taperBoxGeo(0.146 * b, 0.29, 0.14 * b, 0.29, 0.036), c.sole, mat4(0, -0.457, 0.045));
  return B.build();
}

// ---- shared geometry cache (built lazily, reused across every enemy / reset)
const _archetypeCache = new Map();

function getArchetype(kind) {
  let arch = _archetypeCache.get(kind);
  if (arch) return arch;
  const spec = SPECS[kind] || SPECS.rifleman;
  arch = {
    kind: spec.kind,
    spec,
    torso: buildTorsoGeo(spec),
    head: buildHeadGeo(spec),
    arms: spec.weapon === 'smg' ? buildWardenArmsGeo(spec) : buildArmsGeo(spec),
    thigh: buildThighGeo(spec),
    calf: buildCalfGeo(spec),
    // muzzle anchor relative to ARM_PIVOT (matches the weapon held by this archetype)
    muzzle: spec.weapon === 'smg' ? SMG_MUZZLE_LOCAL : MUZZLE_LOCAL,
    scale: spec.scale || 1,
  };
  _archetypeCache.set(kind, arch);
  return arch;
}

function archetypeFor(name, role, isBoss = false) {
  if (isBoss) return 'warden';
  const n = String(name || '').toUpperCase();
  if (n.includes('WARDEN')) return 'warden';
  if (n.includes('GRENADIER')) return 'grenadier';
  if (n.includes('SCOUT')) return 'scout';
  if (n.includes('RIFLEMAN')) return 'rifleman';
  if (role === 'hold' || role === 'elite') return 'grenadier';
  if (role === 'ridge') return 'scout';
  return 'rifleman';
}

// ---- shared FX / shadow geometry & materials
let _shared = null;
function getShared() {
  if (_shared) return _shared;
  const shadowGeo = new THREE.CircleGeometry(0.5, 14);
  shadowGeo.rotateX(-Math.PI / 2);

  // Muzzle flash: three crossed quads fanning out along +Z + a hot core.
  const fpos = [];
  const pushQuad = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz) => {
    fpos.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
  };
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    const c = Math.cos(a), s = Math.sin(a);
    // slim diamond blade in the plane spanned by local Z and the rotated X axis
    pushQuad(0, 0, 0, c * 0.095, s * 0.095, 0.11, 0, 0, 0.36, -c * 0.095, -s * 0.095, 0.11);
  }
  pushQuad(0, 0, 0.01, 0.055, 0, 0.09, 0, 0, 0.15, -0.055, 0, 0.09);
  const flashGeo = new THREE.BufferGeometry();
  flashGeo.setAttribute('position', new THREE.Float32BufferAttribute(fpos, 3));
  flashGeo.computeBoundingSphere();

  const smokeGeo = new THREE.OctahedronGeometry(0.13, 0);
  smokeGeo.computeBoundingSphere();

  _shared = {
    shadowGeo,
    shadowMaterial: new THREE.MeshBasicMaterial({
      color: 0x0a0906, transparent: true, opacity: 0.34, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }),
    flashGeo,
    flashMaterial: new THREE.MeshBasicMaterial({
      color: 0xffc76a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending,
      depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: false,
    }),
    smokeMaterial: new THREE.MeshBasicMaterial({
      color: 0xcfc7b2, transparent: true, opacity: 0, depthWrite: false,
      side: THREE.DoubleSide, toneMapped: false, fog: false,
    }),
    bodyMaterial: new THREE.MeshStandardMaterial({
      color: 0xffffff, vertexColors: true, flatShading: true, roughness: 0.87, metalness: 0.03,
    }),
  };
  return _shared;
}

// ===========================================================================
// 5. Hit chance helper
// ===========================================================================

function playerIsMoving(player) {
  if (!player) return false;
  if (player.sprinting) return true;
  const v = player.velocity;
  if (v && Number.isFinite(v.x) && Number.isFinite(v.z)) {
    if (Math.hypot(v.x, v.z) > AI.MOVE_SPEED_THRESHOLD) return true;
  }
  return player.moving === true;
}

/**
 * Final probability (0..1) that a shot fired at `distance` metres hits.
 * base 0.34; linear falloff above 30m (×0.35 at 42m); crouch ×0.72;
 * sprinting ×0.65 (replaces the moving penalty); moving ×0.82 otherwise.
 * v0.2: optional third argument `{ boss: true }` uses the WARDEN's slightly
 * higher base chance (BOSS.BASE_HIT_CHANCE = 0.42) with the same falloff.
 */
export function computeHitChance(distance, player = null, opts = null) {
  const d = Number.isFinite(+distance) ? Math.max(0, +distance) : 0;
  const boss = !!(opts && (opts.boss || opts.isBoss));
  let p = boss ? BOSS.BASE_HIT_CHANCE : AI.BASE_HIT_CHANCE;
  if (d > AI.FALLOFF_START) {
    const span = AI.FIRE_RANGE - AI.FALLOFF_START;
    const k = clamp(1 - (d - AI.FALLOFF_START) / span, 0, 1);
    p *= AI.FALLOFF_MIN + (1 - AI.FALLOFF_MIN) * k;
  }
  if (player) {
    if (player.crouch) p *= AI.CROUCH_MULT;
    if (player.sprinting) p *= AI.SPRINT_MULT;
    else if (playerIsMoving(player)) p *= AI.MOVE_MULT;
  }
  return clamp(p, AI.MIN_HIT_CHANCE, AI.MAX_HIT_CHANCE);
}

// ===========================================================================
// 6. Small math helpers used by the manager
// ===========================================================================

function normalizeLimits(limits) {
  const l = limits || {};
  const num = (v, d) => (Number.isFinite(+v) ? +v : d);
  return {
    minX: num(l.minX, -1e6), maxX: num(l.maxX, 1e6),
    minZ: num(l.minZ, -1e6), maxZ: num(l.maxZ, 1e6),
  };
}

function normalizeColliders(colliders) {
  const out = [];
  if (!Array.isArray(colliders)) return out;
  for (const c of colliders) {
    if (!c) continue;
    const minX = +c.minX, maxX = +c.maxX, minZ = +c.minZ, maxZ = +c.maxZ;
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(minZ) || !Number.isFinite(maxZ)) continue;
    const minY = Number.isFinite(+c.minY) ? +c.minY : -1e9;
    const maxY = Number.isFinite(+c.maxY) ? +c.maxY : 1e9;
    if (maxX <= minX || maxZ <= minZ || maxY <= minY) continue;
    out.push({ minX, maxX, minY, maxY, minZ, maxZ });
  }
  return out;
}

// shared scratch vectors (never held across callbacks)
const _vPe = new THREE.Vector3();
const _vSlab = new THREE.Vector3();

// ===========================================================================
// 7. EnemyManager
// ===========================================================================

export class EnemyManager {
  constructor({
    scene = null, colliders = [], zone = null, limits = null,
    getPlayer = null, audio = null, onEnemyKilled = null, onPlayerDamaged = null, onEnemyFired = null,
  } = {}) {
    this.scene = scene || null;
    this._rawColliders = colliders;
    this._cols = normalizeColliders(colliders);
    // Walking only cares about colliders that occupy the body's ground band.
    this._walkCols = this._cols.filter((c) => c.maxY > 0.3 && c.minY < 1.65);
    this.zone = zone || null;
    this._limits = normalizeLimits(limits);
    this._getPlayer = typeof getPlayer === 'function' ? getPlayer : null;
    this.audio = audio || null;
    this.onEnemyKilled = typeof onEnemyKilled === 'function' ? onEnemyKilled : null;
    this.onPlayerDamaged = typeof onPlayerDamaged === 'function' ? onPlayerDamaged : null;
    this.onEnemyFired = typeof onEnemyFired === 'function' ? onEnemyFired : null;

    this._enemies = [];
    this._nextId = 1;
    this._time = 0;

    // v0.2: aliveInZone is a METHOD — aliveInZone(zoneObj) / aliveInZone().
    // The bound function also keeps a legacy numeric coercion (`aliveInZone > 0`),
    // so any v0.1 caller still reads the default-zone count while v0.2 callers pass
    // the active zone object explicitly.
    this._aliveInZoneFn = (zone) => this._aliveInZone(zone);
    this._aliveInZoneFn.valueOf = () => this._aliveInZone();
    this.aliveInZone = this._aliveInZoneFn;

    this._nav = undefined; // lazily built A* walk grid (depends only on colliders + limits)
  }

  // ------------------------------------------------------------------ getters

  get aliveCount() {
    let n = 0;
    for (const e of this._enemies) if (e.alive && !e._removed) n++;
    return n;
  }

  /**
   * v0.2: count alive enemies within (zone.radius + 0.8) of zone.x/zone.z (XZ).
   * `zone` is optional and defaults to the zone passed to the constructor.
   * NOTE: the instance property installed in the constructor wraps this method
   * (with a numeric valueOf for legacy `aliveInZone > 0` reads).
   */
  _aliveInZone(zone) {
    let z = zone;
    if (!z || !Number.isFinite(+z.x) || !Number.isFinite(+z.z)) z = this.zone;
    if (!z || !Number.isFinite(+z.x) || !Number.isFinite(+z.z)) return 0;
    const r = (Number.isFinite(+z.radius) ? +z.radius : 6) + 0.8;
    const r2 = r * r;
    let n = 0;
    for (const e of this._enemies) {
      if (!e.alive || e._removed) continue;
      const dx = e.x - (+z.x), dz = e.z - (+z.z);
      if (dx * dx + dz * dz <= r2) n++;
    }
    return n;
  }

  /** aliveInZone(zone?) — see _aliveInZone. The constructor installs the bound wrapper. */
  aliveInZone(zone) {
    return this._aliveInZone(zone);
  }

  /** Fresh snapshots; mutating them does not affect the simulation. */
  get list() {
    const out = [];
    for (const e of this._enemies) {
      if (e._removed) continue;
      out.push({
        id: e.id, name: e.name, alive: e.alive, hp: e.hp, maxHp: e.maxHp, state: e.state, role: e.role, isBoss: !!e.isBoss,
        position: e.position.clone(), headPosition: e.headPosition.clone(),
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ spawning

  /**
   * Spawn an enemy.
   * def: {x, z, y?}; opts: {role, name, advanceTo, hp?, speed?}.
   * v0.2 roles: 'village'|'market'|'street'|'ridge'|'elite'|'hold'|'boss'
   * (legacy 'clear' is still accepted). A name containing WARDEN or role 'boss'
   * creates the WARDEN boss (hp 420, scale 1.12, 3-round bursts, holds its post).
   */
  spawn(def = {}, opts = {}) {
    const roleIn = typeof opts.role === 'string' && opts.role ? opts.role : 'clear';
    const nameRaw = typeof opts.name === 'string' && opts.name.trim() ? opts.name.trim() : null;
    const nameDefault = nameRaw || DEFAULT_NAMES[roleIn] || 'RIFLEMAN';
    const isBoss = roleIn === 'boss' || /WARDEN/i.test(nameDefault);
    const role = isBoss ? 'boss' : roleIn;
    const name = isBoss ? (nameRaw || 'WARDEN') : nameDefault;
    const kind = archetypeFor(name, role, isBoss);
    const arch = getArchetype(kind);
    const spec = arch.spec;
    const shared = getShared();
    const lim = this._limits;
    const bodyScale = isBoss ? BOSS.SCALE : 1;
    const r = AI.ENEMY_RADIUS * bodyScale;

    let x = Number.isFinite(+def.x) ? +def.x : 0;
    let z = Number.isFinite(+def.z) ? +def.z : 0;
    const y = Number.isFinite(+def.y) ? +def.y : 0;
    x = clamp(x, lim.minX + r, lim.maxX - r);
    z = clamp(z, lim.minZ + r, lim.maxZ - r);

    let adv = null;
    const at = opts.advanceTo || def.advanceTo;
    if (at && Number.isFinite(+at.x) && Number.isFinite(+at.z)) {
      adv = {
        x: clamp(+at.x, lim.minX + r, lim.maxX - r),
        z: clamp(+at.z, lim.minZ + r, lim.maxZ - r),
      };
    }

    // hp: explicit opts.hp wins; WARDEN defaults to 420, everyone else to 100.
    const hpOpt = +opts.hp;
    const maxHp = Number.isFinite(hpOpt) && hpOpt > 0 ? Math.round(hpOpt) : (isBoss ? BOSS.HP : DAMAGE.maxHp);
    const moveSpeed = Number.isFinite(+opts.speed) && +opts.speed > 0 ? +opts.speed : (isBoss ? BOSS.MOVE_SPEED : spec.moveSpeed);

    const player = this._readPlayer();
    const pp = player ? (player.position || player.eye) : null;
    let yaw = 0;
    if (pp) yaw = Math.atan2(pp.x - x, pp.z - z);
    else if (adv) yaw = Math.atan2(adv.x - x, adv.z - z);

    // ---- materials (one body material clone per enemy so hit-flash emissive is local)
    const bodyMat = shared.bodyMaterial.clone();
    bodyMat.emissive = new THREE.Color(0x6e2a18);
    bodyMat.emissiveIntensity = 0;
    const smokeMat = shared.smokeMaterial.clone();

    // ---- scene graph
    const id = this._nextId++;
    const root = new THREE.Group();
    root.name = `enemy-${id}-${kind}`;
    root.position.set(x, y, z);
    root.rotation.y = yaw;
    root.scale.setScalar(bodyScale);

    const visual = new THREE.Group();
    visual.name = 'visual';
    root.add(visual);

    const shadow = new THREE.Mesh(shared.shadowGeo, shared.shadowMaterial);
    shadow.position.y = 0.018;
    shadow.renderOrder = 1;
    shadow.name = 'contact-shadow';
    root.add(shadow);

    const makePart = (geo, cast = true) => {
      const m = new THREE.Mesh(geo, bodyMat);
      m.castShadow = cast;
      m.receiveShadow = false;
      return m;
    };

    // torso
    const torso = makePart(arch.torso);
    torso.name = 'torso';
    visual.add(torso);

    // head
    const headPivot = new THREE.Group();
    headPivot.name = 'head-pivot';
    headPivot.position.set(HEAD_PIVOT.x, HEAD_PIVOT.y, HEAD_PIVOT.z);
    visual.add(headPivot);
    const head = makePart(arch.head);
    head.name = 'head';
    headPivot.add(head);

    // arms + rifle assembly
    const armRig = new THREE.Group();
    armRig.name = 'arm-rig';
    armRig.position.set(ARM_PIVOT.x, ARM_PIVOT.y, ARM_PIVOT.z);
    visual.add(armRig);
    const arms = makePart(arch.arms);
    arms.name = 'arms-rifle';
    armRig.add(arms);

    const muzzle = new THREE.Object3D();
    muzzle.name = 'muzzle';
    muzzle.position.set(arch.muzzle.x, arch.muzzle.y, arch.muzzle.z);
    armRig.add(muzzle);

    const flash = new THREE.Mesh(shared.flashGeo, shared.flashMaterial);
    flash.name = 'muzzle-flash';
    flash.visible = false;
    flash.frustumCulled = false;
    flash.renderOrder = 8;
    muzzle.add(flash);

    const smoke = new THREE.Mesh(shared.smokeGeo, smokeMat);
    smoke.name = 'muzzle-smoke';
    smoke.visible = false;
    smoke.renderOrder = 7;
    muzzle.add(smoke);

    // legs: hip → thigh → knee → calf/boot
    const makeLeg = (sx) => {
      const hip = new THREE.Group();
      hip.position.set(sx * HIP_X, HIP_Y, 0);
      visual.add(hip);
      const thigh = makePart(arch.thigh);
      hip.add(thigh);
      const knee = new THREE.Group();
      knee.position.set(0, -KNEE_DROP, 0);
      hip.add(knee);
      const calf = makePart(arch.calf);
      knee.add(calf);
      return { hip, knee, thigh, calf };
    };
    const legL = makeLeg(-1);
    const legR = makeLeg(1);

    // ---- state
    const e = {
      id, name, role, kind, isBoss, alive: true, hp: maxHp, maxHp, state: adv ? 'ADVANCE' : 'IDLE',
      bodyScale, radius: r, homeRadius: isBoss ? BOSS.HOME_RADIUS : AI.HOME_RADIUS,
      root, visual, shadow, torso, head, headPivot, armRig, arms, muzzle, flash, smoke,
      hipL: legL.hip, hipR: legR.hip, kneeL: legL.knee, kneeR: legR.knee,
      bodyMat, smokeMat,
      x, y, z, homeX: x, homeZ: z, advanceTo: adv,
      arrived: !adv, holdX: x, holdZ: z,
      strafeTimer: 0.35 + Math.random() * 1.1,
      strafeSide: Math.random() < 0.5 ? -1 : 1,
      moveSpeed, strafeSpeed: isBoss ? BOSS.STRAFE_SPEED : spec.strafeSpeed,
      yaw, targetYaw: yaw,
      aggro: false, aiming: false, aimTimer: 0, aimBlend: 0, cooldown: 0.12 + Math.random() * 0.55,
      // burst state: regular soldiers fire one round (burstSize 1); the WARDEN fires 3
      burstLeft: 0, burstTimer: 0, burstSize: isBoss ? BOSS.BURST_SIZE : 1, burstsFired: 0,
      recoil: 0, flinch: 0, hitFlash: 0, hitCount: 0, shotsFired: 0,
      walkPhase: Math.random() * TAU, walkBlend: 0, speed: 0, moving: false, age: Math.random() * 10,
      stuckTimer: 0, detourTimer: 0, detourX: 0, detourZ: 0, detourSide: 0, detourTries: 0,
      path: null, pathIndex: 0, stuckCount: 0,
      flashTimer: 0, flashScale: 1, smokeTimer: 0,
      dead: false, deathTimer: 0, deathDuration: 0.4, deathAxis: 'x', deathAngle: 0, deathLift: 0,
      deathHipLx: 0, deathHipRx: 0, deathHipLz: 0, deathHipRz: 0, deathKneeL: 0.1, deathKneeR: 0.1,
      deathHeadX: 0, deathHeadZ: 0, deathFrom: null,
      lastFireAt: -1, lastShotAt: -1, _removed: false,
      position: new THREE.Vector3(x, y + 1.15 * bodyScale, z),
      headPosition: new THREE.Vector3(x, y + 1.68 * bodyScale, z),
    };

    // A* route for advanceTo (null = straight steering + local detours, or target already close)
    if (adv) {
      const route = this._findPath(x, z, adv.x, adv.z, r + 0.02);
      if (route && route.length) { e.path = route; e.pathIndex = 0; }
    }

    // initial pose (ensures hip/knee/head transforms exist before the first update)
    this._applyVisual(e, 0, true);
    this._syncRoot(e);
    root.updateMatrixWorld(true);

    if (this.scene) this.scene.add(root);
    this._enemies.push(e);
    return e;
  }

  // ------------------------------------------------------------------ reset / remove

  _disposeEnemy(e) {
    if (!e) return;
    e._removed = true;
    if (e.root && e.root.parent) e.root.parent.remove(e.root);
    if (e.bodyMat) { e.bodyMat.dispose(); e.bodyMat = null; }
    if (e.smokeMat) { e.smokeMat.dispose(); e.smokeMat = null; }
    // shared geometries & shared materials stay cached on purpose (reused after reset)
  }

  /** Remove one enemy immediately without triggering callbacks. Returns true if removed. */
  remove(enemy) {
    const e = this._resolveEnemy(enemy);
    if (!e) return false;
    const idx = this._enemies.indexOf(e);
    if (idx >= 0) this._enemies.splice(idx, 1);
    this._disposeEnemy(e);
    return true;
  }

  reset() {
    for (const e of this._enemies) this._disposeEnemy(e);
    this._enemies.length = 0;
    this._nextId = 1;
    this._time = 0;
  }

  // ------------------------------------------------------------------ alert

  /**
   * Aggro unaware enemies near `position` (defaults to the player's feet).
   * Returns the number of newly aggroed enemies. main calls this on player gunfire.
   */
  alert(position = null, radius = 55, requireLOS = false) {
    const player = this._readPlayer();
    const pos = position && Number.isFinite(+position.x) && Number.isFinite(+position.z)
      ? position : (player ? (player.position || player.eye) : null);
    if (!pos) return 0;
    const rad = Number.isFinite(+radius) ? Math.max(0, +radius) : 55;
    const r2 = rad * rad;
    const eye = player && player.alive !== false ? this._targetFor(player, _vPe) : { x: +pos.x, y: (Number.isFinite(+pos.y) ? +pos.y : 0) + 1.55, z: +pos.z };
    let n = 0;
    for (const e of this._enemies) {
      if (!e.alive || e._removed || e.aggro) continue;
      const dx = +pos.x - e.x, dz = +pos.z - e.z;
      if (dx * dx + dz * dz > r2) continue;
      if (requireLOS) {
        const blocked = this._firstBlocked(e.x, e.y + AI.EYE_HEIGHT, e.z, eye.x, eye.y, eye.z);
        if (blocked) continue;
      }
      e.aggro = true;
      n++;
    }
    return n;
  }

  // ------------------------------------------------------------------ raycast

  /**
   * Hitscan against alive enemies. Pure / read-only (never changes hp).
   * Returns the nearest hit across all enemies or null.
   */
  raycast(origin, dir, maxDist = 120) {
    if (!origin || !dir) return null;
    _vSlab.set(+dir.x || 0, +dir.y || 0, +dir.z || 0);
    const dl = _vSlab.length();
    if (!(dl > 1e-9)) return null;
    _vSlab.multiplyScalar(1 / dl);
    const dx = _vSlab.x, dy = _vSlab.y, dz = _vSlab.z;
    const ox = +origin.x || 0, oy = +origin.y || 0, oz = +origin.z || 0;
    const maxD = Number.isFinite(+maxDist) ? +maxDist : 120;
    if (!(maxD > 0)) return null;

    let best = null;
    let bestDist = Infinity;

    for (const e of this._enemies) {
      if (!e.alive || e._removed) continue;
      e.root.updateMatrixWorld(true); // movement may have changed x/z/yaw since last frame
      // World ray → enemy-local, in the enemy's UNSCALED hitbox space. The root is
      // scaled by e.bodyScale (WARDEN 1.12), so every hitbox scales with the visual
      // model. Dividing both local origin and local direction by bodyScale keeps the
      // ray parameter t equal to the true world-space distance along the unit ray.
      const s = e.bodyScale > 0 ? e.bodyScale : 1;
      const invS = 1 / s;
      const lox = ox - e.x, loz = oz - e.z;
      const cs = Math.cos(e.yaw), sn = Math.sin(e.yaw);
      // inverse of rotation.y = yaw: local = R(-yaw) * world
      const lx0 = (lox * cs - loz * sn) * invS;
      const ly0 = (oy - e.y) * invS;
      const lz0 = (lox * sn + loz * cs) * invS;
      const ldx = (dx * cs - dz * sn) * invS;
      const ldy = dy * invS;
      const ldz = (dx * sn + dz * cs) * invS;

      let hitT = Infinity, hitPart = null, hitDmg = 0;

      // ---- head sphere: centre (0, 1.68, 0), r 0.24
      {
        const cx = 0, cy = HITBOX.head.y, cz = 0, r = HITBOX.head.radius;
        const ocx = lx0 - cx, ocy = ly0 - cy, ocz = lz0 - cz;
        // NOTE: local direction is scaled by 1/bodyScale (and for regulars has unit
        // length), so solve the general quadratic a·t² + 2b·t + c = 0 where a = d·d.
        const a = ldx * ldx + ldy * ldy + ldz * ldz;
        const b = ocx * ldx + ocy * ldy + ocz * ldz;
        const c = ocx * ocx + ocy * ocy + ocz * ocz - r * r;
        const disc = b * b - a * c;
        if (a > 1e-12 && disc >= 0) {
          const sq = Math.sqrt(disc);
          let t = (-b - sq) / a;
          if (t < 0) t = (-b + sq) / a;
          if (t >= 0 && t < hitT) { hitT = t; hitPart = 'head'; hitDmg = DAMAGE.head; }
        }
      }

      // ---- torso AABB: y .70..1.55, |x| < .36, |z| < .32
      {
        const t = rayAabb(lx0, ly0, lz0, ldx, ldy, ldz, -HITBOX.torso.halfX, HITBOX.torso.minY, -HITBOX.torso.halfZ, HITBOX.torso.halfX, HITBOX.torso.maxY, HITBOX.torso.halfZ);
        if (t >= 0 && t < hitT) { hitT = t; hitPart = 'body'; hitDmg = DAMAGE.body; }
      }

      // ---- legs AABB: y .08...70, |x| < .30, |z| < .28
      {
        const t = rayAabb(lx0, ly0, lz0, ldx, ldy, ldz, -HITBOX.legs.halfX, HITBOX.legs.minY, -HITBOX.legs.halfZ, HITBOX.legs.halfX, HITBOX.legs.maxY, HITBOX.legs.halfZ);
        if (t >= 0 && t < hitT) { hitT = t; hitPart = 'legs'; hitDmg = DAMAGE.legs; }
      }

      if (!hitPart || !Number.isFinite(hitT)) continue;
      if (hitT > maxD) continue;
      if (hitT >= bestDist) continue;

      // t is already the world distance along the unit ray → world hit point = origin + t·dir
      const dist = hitT;
      bestDist = dist;
      best = {
        enemy: e, damage: hitDmg, part: hitPart, distance: dist,
        point: new THREE.Vector3(ox + dx * dist, oy + dy * dist, oz + dz * dist),
      };
    }
    return best;
  }

  // ------------------------------------------------------------------ damage / death

  _resolveEnemy(ref) {
    if (!ref) return null;
    if (ref.root && this._enemies.includes(ref)) return ref;
    const id = typeof ref === 'number' ? ref : ref.id;
    if (id === undefined || id === null) return null;
    for (const e of this._enemies) if (e.id === id && !e._removed) return e;
    return null;
  }

  /**
   * Apply damage to an enemy. Only entry point that reduces hp / triggers death.
   * `enemy` may be the internal object or a snapshot from `list` (resolved by id).
   * Returns { killed, hp, damage, part, enemy }. onEnemyKilled fires at most once.
   */
  applyDamage(enemy, damage, part = 'body', point = null, opts = {}) {
    const e = this._resolveEnemy(enemy);
    if (!e) return { killed: false, hp: 0, damage: 0, part, enemy: null };
    if (!e.alive || e._removed) return { killed: false, hp: e.hp, damage: 0, part, enemy: e };

    const p = part === 'head' || part === 'legs' ? part : 'body';
    let dmg = Number(damage);
    if (!Number.isFinite(dmg) || dmg < 0) dmg = 0;
    const before = e.hp;
    e.hp = Math.max(0, e.hp - dmg);
    const applied = before - e.hp;
    const killed = e.hp <= 0;

    // being hit always aggroes (if the enemy somehow wasn't), even beyond LOS range
    e.aggro = true;
    e.hitCount++;

    if (!killed) {
      e.flinch = 1;
      e.hitFlash = 1;
      // Regular soldiers are staggered out of their telegraph. The WARDEN has
      // super-armor: he flashes / flinches visually but his aim and burst continue.
      if (!e.isBoss && e.aiming) { e.aiming = false; e.aimTimer = 0; e.cooldown = Math.max(e.cooldown, 0.2); }
      return { killed: false, hp: e.hp, damage: applied, part: p, enemy: e };
    }

    // ---- death (exactly once)
    e.alive = false;
    e.state = 'DEAD';
    e.dead = true;
    e.aiming = false;
    e.aimTimer = 0;
    e.burstLeft = 0;
    e.burstTimer = 0;
    e.cooldown = 0;
    e.speed = 0;
    e.moving = false;
    e.stuckTimer = 0;
    e.detourTimer = 0;
    e.hitFlash = 1;
    e.flinch = 0;
    e.flashTimer = 0;
    e.smokeTimer = 0;
    if (e.flash) e.flash.visible = false;
    if (e.smoke) { e.smoke.visible = false; e.smokeMat.opacity = 0; }
    this._setupDeath(e, point, opts);

    this._syncRoot(e);
    e.root.updateMatrixWorld(true);

    this._call(this.onEnemyKilled, e, { part: p, damage: dmg });
    return { killed: true, hp: 0, damage: applied, part: p, enemy: e };
  }

  _setupDeath(e, point, opts) {
    const dir = opts && opts.direction;
    let lx = 0, lz = -1; // default: shot comes from the player in front (travels toward local -Z)
    if (dir && Number.isFinite(+dir.x) && Number.isFinite(+dir.z)) {
      const cs = Math.cos(e.yaw), sn = Math.sin(e.yaw);
      // rotate the world-space shot direction into enemy-local space
      lx = (+dir.x) * cs - (+dir.z) * sn;
      lz = (+dir.x) * sn + (+dir.z) * cs;
      const l = Math.hypot(lx, lz);
      if (l > 1e-6) { lx /= l; lz /= l; }
    }

    const sideFall = Math.random() < AI.SIDE_FALL_CHANCE;
    const d = {
      axis: 'x', angle: -1.44, lift: 0.04,
      hipLx: 0.06, hipRx: 0.02, hipLz: 0, hipRz: 0, kneeL: 0.08, kneeR: 0.18,
      headX: -0.2, headZ: 0, down: 0, armX: -1.57, armZ: 0.15,
    };

    // Fall styles: knocked onto the back away from the shooter, or crumple sideways.
    // A shot from behind (lz > 0) also crumples sideways — we never do a face-down fall
    // because the held rifle would clip through the ground.
    const sideways = sideFall || Math.abs(lx) > Math.abs(lz) || lz > 0;
    if (!sideways) {
      // knocked along the shot direction (front hit ⇒ falls onto the back, head toward -Z)
      d.axis = 'x';
      d.angle = -1.44; d.lift = 0.04;
      d.hipLx = 0.06; d.hipRx = 0.02; d.kneeL = 0.08; d.kneeR = 0.18; d.headX = -0.2;
      d.armX = -1.57; d.armZ = 0.15;
    } else {
      // sideways crumple; choose the side from the hit point when available, else from the shot
      let sx = 0;
      if (!sideFall && Math.abs(lx) > Math.abs(lz)) {
        sx = lx;
      } else if (sideFall && point && Number.isFinite(+point.x) && Number.isFinite(+point.z)) {
        const cs = Math.cos(e.yaw), sn = Math.sin(e.yaw);
        sx = ((+point.x) - e.x) * cs - ((+point.z) - e.z) * sn;
      }
      if (Math.abs(sx) < 0.04) sx = Math.random() < 0.5 ? -1 : 1;
      const down = sx >= 0 ? 1 : -1; // local +X is "down" when angle is negative
      d.axis = 'z';
      d.angle = -down * 1.47;
      d.lift = 0.19;
      d.hipLx = 0.26; d.hipRx = -0.06; d.kneeL = 0.22; d.kneeR = 0.40;
      d.hipLz = down * 0.26; d.hipRz = down * 0.10;
      d.headX = -0.05; d.headZ = -down * 0.38;
      d.down = down;
      d.armX = 0.05; d.armZ = 0;
    }

    e.deathAxis = d.axis;
    e.deathAngle = d.angle;
    e.deathLift = d.lift;
    e.deathHipLx = d.hipLx; e.deathHipRx = d.hipRx;
    e.deathHipLz = d.hipLz; e.deathHipRz = d.hipRz;
    e.deathKneeL = d.kneeL; e.deathKneeR = d.kneeR;
    e.deathHeadX = d.headX; e.deathHeadZ = d.headZ;
    e.deathDown = d.down;
    e.deathArmX = d.armX; e.deathArmZ = d.armZ;
    e.deathFrom = {
      hipLx: e.hipL.rotation.x, hipRx: e.hipR.rotation.x,
      hipLz: e.hipL.rotation.z, hipRz: e.hipR.rotation.z,
      kneeL: e.kneeL.rotation.x, kneeR: e.kneeR.rotation.x,
      headX: e.headPivot.rotation.x, headZ: e.headPivot.rotation.z,
    };
    e.deathDuration = (e.isBoss ? 0.42 : 0.35) + Math.random() * (e.isBoss ? 0.08 : 0.15);
    e.deathTimer = 0;
  }

  // ------------------------------------------------------------------ update

  update(dt, time = 0) {
    let step = Number(dt);
    if (!Number.isFinite(step) || step <= 0) step = 0;
    if (step > 5) step = 5;
    this._time += step;
    void time;

    const n = this._enemies.length;
    for (let i = 0; i < n; i++) {
      const e = this._enemies[i];
      if (!e || e._removed) continue;

      if (!e.alive) {
        this._applyVisual(e, step, false);
        this._syncRoot(e);
        e.root.updateMatrixWorld(true);
        continue;
      }

      // ---- read player + line of sight
      const player = this._readPlayer();
      const pp = player ? (player.position || player.eye) : null;
      const playerAlive = !!player && player.alive !== false;
      let dxp = 0, dzp = 0, distP = Infinity;
      if (pp) { dxp = pp.x - e.x; dzp = pp.z - e.z; distP = Math.hypot(dxp, dzp); }
      let los = false;
      if (playerAlive && pp) {
        const tgt = this._targetFor(player, _vPe);
        los = this._firstBlocked(e.x, e.y + AI.EYE_HEIGHT, e.z, tgt.x, tgt.y, tgt.z) === null;
      }

      // ---- aggro on sight / range
      if (!e.aggro && playerAlive && pp && distP <= AI.AGGRO_RANGE && los) {
        e.aggro = true;
      }

      // ---- cooldown
      if (e.cooldown > 0) e.cooldown = Math.max(0, e.cooldown - step);

      // ---- aiming / burst-firing state machine
      // Regular soldiers: 0.45s telegraph → one shot. WARDEN: 0.45s telegraph →
      // 3-round burst (one round every ~0.11s) → 2.2–3.0s cooldown.
      if (e.burstLeft <= 0) {
        if (e.aiming) {
          e.aimTimer -= step;
          const lost = !e.aggro || !playerAlive || !pp || !los || distP > AI.FIRE_RANGE + 2;
          if (lost) {
            e.aiming = false;
            e.aimTimer = 0;
            e.cooldown = Math.max(e.cooldown, e.isBoss ? BOSS.BREAK_COOLDOWN : 0.3);
          } else if (e.aimTimer <= 0) {
            // telegraph finished → start a burst (boss) / single shot (regulars)
            e.aiming = false;
            e.aimTimer = 0;
            e.burstLeft = e.isBoss ? BOSS.BURST_SIZE : 1;
            e.burstTimer = 0;
          }
        } else if (e.aggro && playerAlive && pp && los && distP < AI.FIRE_RANGE && e.cooldown <= 0 && (e.isBoss || e.flinch < 0.25)) {
          e.aiming = true;
          e.aimTimer = e.isBoss ? BOSS.AIM_TELEGRAPH : AI.AIM_TELEGRAPH;
        }
      }

      if (e.burstLeft > 0) {
        // re-read the player: a callback earlier this frame may have killed the player
        const pl = this._readPlayer();
        const plAlive = !!pl && pl.alive !== false;
        if (!plAlive || !los || !e.aggro) {
          // player died / broke line of sight: abort the remaining rounds of this burst
          e.burstLeft = 0;
          e.burstTimer = 0;
          e.cooldown = Math.max(e.cooldown, e.isBoss ? BOSS.BREAK_COOLDOWN : 0.3);
        } else if (!e.isBoss) {
          // regular single shot
          const shot = this._fire(e);
          e.burstLeft = 0;
          if (shot) {
            const interval = AI.SHOT_INTERVAL_MIN + Math.random() * (AI.SHOT_INTERVAL_MAX - AI.SHOT_INTERVAL_MIN);
            e.cooldown = Math.max(0.1, interval - AI.AIM_TELEGRAPH);
          } else {
            e.cooldown = Math.max(e.cooldown, 0.35);
          }
        } else {
          // WARDEN 3-round burst: each round is an independent _fire() (own
          // onEnemyFired / onPlayerDamaged / audio / muzzle flash).
          e.burstTimer -= step;
          let guard = 0;
          while (e.burstLeft > 0 && e.burstTimer <= 0 && guard++ < 8) {
            const plNow = this._readPlayer();
            if (!plNow || plNow.alive === false) {
              e.burstLeft = 0;
              e.burstTimer = 0;
              e.cooldown = Math.max(e.cooldown, BOSS.BREAK_COOLDOWN);
              break;
            }
            const shot = this._fire(e);
            if (!shot) {
              e.burstLeft = 0;
              e.burstTimer = 0;
              e.cooldown = Math.max(e.cooldown, BOSS.BREAK_COOLDOWN);
              break;
            }
            e.burstLeft--;
            if (e.burstLeft > 0) {
              e.burstTimer += BOSS.BURST_INTERVAL;
            } else {
              e.burstsFired++;
              e.cooldown = BOSS.BURST_COOLDOWN_MIN + Math.random() * (BOSS.BURST_COOLDOWN_MAX - BOSS.BURST_COOLDOWN_MIN);
            }
          }
        }
      }

      // ---- movement + facing
      this._updateMovement(e, step, pp, playerAlive);

      // ---- animation / pose
      this._applyVisual(e, step, true);

      // ---- state label
      e.state = e.aiming ? 'ALERT' : (!e.arrived && e.advanceTo ? 'ADVANCE' : (e.aggro ? 'ENGAGE' : 'IDLE'));

      this._syncRoot(e);
      e.root.updateMatrixWorld(true);
    }
  }

  _readPlayer() {
    if (!this._getPlayer) return null;
    let p = null;
    try { p = this._getPlayer(); } catch (err) { return null; }
    if (!p) return null;
    if (p.position && Number.isFinite(+p.position.x) && Number.isFinite(+p.position.z)) return p;
    if (p.eye && Number.isFinite(+p.eye.x) && Number.isFinite(+p.eye.z)) return p;
    return null;
  }

  _targetFor(player, out) {
    const eye = player.eye;
    if (eye && Number.isFinite(+eye.x) && Number.isFinite(+eye.y) && Number.isFinite(+eye.z)) {
      return out.set(+eye.x, +eye.y, +eye.z);
    }
    const p = player.position || eye;
    return out.set(+p.x, (Number.isFinite(+p.y) ? +p.y : 0) + 1.55, +p.z);
  }

  _call(fn, ...args) {
    if (typeof fn !== 'function') return;
    try { fn(...args); } catch (err) { console.error('[TRENCHLINE enemies] callback failed:', err); }
  }

  _syncRoot(e) {
    const s = e.bodyScale || 1;
    e.root.position.set(e.x, e.y, e.z);
    e.root.rotation.y = e.yaw;
    if (e.root.scale.x !== s) e.root.scale.setScalar(s);
    e.position.set(e.x, e.y + 1.15 * s, e.z);
    e.headPosition.set(e.x, e.y + 1.68 * s, e.z);
  }

  // ------------------------------------------------------------------ shooting

  _applyArmRig(e) {
    const aim = e.aimBlend;
    const kick = e.recoil;
    // Aiming lifts the muzzle a little (telegraph); recoil shoves the rifle straight back
    // with only a small upward flip, so the muzzle stays below eye height and low cover
    // can legitimately block a shot even when the eye line clears it.
    e.armRig.rotation.x = 0.05 - 0.115 * aim - 0.05 * kick;
    e.armRig.rotation.z = 0;
    e.armRig.position.set(ARM_PIVOT.x, ARM_PIVOT.y + 0.012 * aim - 0.01 * kick, ARM_PIVOT.z - 0.1 * kick);
  }

  _fire(e) {
    // re-read the player right now; never shoot a dead player
    const player = this._readPlayer();
    const pp = player ? (player.position || player.eye) : null;
    if (!player || player.alive === false || !pp) {
      return null;
    }

    const target = this._targetFor(player, new THREE.Vector3());
    const tx = target.x, ty = target.y, tz = target.z;
    const dxp = pp.x - e.x, dzp = pp.z - e.z;
    const dist = Math.hypot(dxp, dzp);

    // muzzle world position with the current (raised + kicked) arm pose
    e.aimBlend = 1;
    e.recoil = 1;
    this._applyArmRig(e);
    e.root.updateMatrixWorld(true);
    const from = e.muzzle.getWorldPosition(new THREE.Vector3());
    const fromX = from.x, fromY = from.y, fromZ = from.z;

    // ---- trace the shot
    let hit = false, blocked = false;
    let to;
    const block = this._firstBlocked(fromX, fromY, fromZ, tx, ty, tz);
    if (block) {
      blocked = true;
      to = new THREE.Vector3(block.x, block.y, block.z);
    } else {
      const chance = computeHitChance(dist, player, e.isBoss ? { boss: true } : null);
      hit = Math.random() < chance;
      if (hit) {
        // give the round a tiny random point within the torso silhouette so tracers don't all converge
        const jx = (Math.random() - 0.5) * 0.24, jy = (Math.random() - 0.5) * 0.36;
        to = new THREE.Vector3(tx + jx, ty + jy, tz);
      } else {
        // miss: either a ground strike near the player's feet or an offset point around the player's eye
        let mx, my, mz;
        if (Math.random() < AI.GROUND_MISS_CHANCE) {
          mx = pp.x + (Math.random() * 2 - 1) * 1.15;
          mz = pp.z + (Math.random() * 2 - 1) * 1.15;
          my = 0.04;
        } else {
          mx = tx + (Math.random() * 2 - 1) * 1.2;
          my = ty + (Math.random() * 2 - 1) * 1.1;
          mz = tz + (Math.random() * 2 - 1) * 1.2;
          if (my < 0.05) my = 0.05;
        }
        const end = new THREE.Vector3(mx, my, mz);
        const mb = this._firstBlocked(fromX, fromY, fromZ, mx, my, mz);
        if (mb) { blocked = true; to = new THREE.Vector3(mb.x, mb.y, mb.z); }
        else to = end;
      }
    }

    // ---- resolve damage (re-check alive here; player may have died from another shot this frame)
    let amount = 0;
    if (hit) {
      const pl = this._readPlayer();
      if (!pl || pl.alive === false) hit = false;
      else amount = AI.DAMAGE_MIN + Math.floor(Math.random() * (AI.DAMAGE_MAX - AI.DAMAGE_MIN + 1));
    }

    // ---- muzzle FX timers (meshes are driven in _applyVisual)
    e.flashTimer = FLASH_LIFE;
    e.flash.visible = true;
    e.flashScale = 0.8 + Math.random() * 0.5;
    e.flash.scale.setScalar(e.flashScale);
    e.flash.rotation.z = Math.random() * TAU;
    e.smokeTimer = SMOKE_LIFE;
    e.smoke.visible = true;
    e.smoke.position.set(0.02, 0, 0.22);
    e.smoke.scale.setScalar(0.55);
    e.smoke.rotation.set(Math.random() * 0.8, 0, Math.random() * TAU);
    e.smokeMat.opacity = 0.34;

    e.shotsFired++;
    e.lastFireAt = this._time;
    e.lastShotAt = this._time;

    // ---- audio (optional; 2D pan based on where the enemy sits relative to the player)
    if (this.audio && typeof this.audio.enemyShot === 'function') {
      const pan = clamp(dxp / Math.max(6, dist), -1, 1);
      try { this.audio.enemyShot(dist, pan); } catch (err) { console.error('[TRENCHLINE enemies] audio.enemyShot failed:', err); }
    }

    // ---- callbacks: tracer first, then damage
    this._call(this.onEnemyFired, { enemy: e, from, to, hit, blocked });
    if (hit) this._call(this.onPlayerDamaged, amount, e);
    return { hit, blocked, from, to };
  }

  // ------------------------------------------------------------------ collision helpers

  /** First collider AABB hit by segment a→b. Returns null or { t, x, y, z }. */
  _firstBlocked(ax, ay, az, bx, by, bz) {
    const cols = this._cols;
    if (cols.length === 0) return null;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    let bestT = Infinity, best = null;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      let tmin = 0, tmax = 1;
      let ok = true;
      // X slab
      if (Math.abs(dx) < 1e-9) {
        if (ax < c.minX || ax > c.maxX) ok = false;
      } else {
        let t1 = (c.minX - ax) / dx, t2 = (c.maxX - ax) / dx;
        if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) ok = false;
      }
      if (!ok) continue;
      // Y slab
      if (Math.abs(dy) < 1e-9) {
        if (ay < c.minY || ay > c.maxY) ok = false;
      } else {
        let t1 = (c.minY - ay) / dy, t2 = (c.maxY - ay) / dy;
        if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) ok = false;
      }
      if (!ok) continue;
      // Z slab
      if (Math.abs(dz) < 1e-9) {
        if (az < c.minZ || az > c.maxZ) ok = false;
      } else {
        let t1 = (c.minZ - az) / dz, t2 = (c.maxZ - az) / dz;
        if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) ok = false;
      }
      if (!ok) continue;
      if (tmin < bestT) {
        bestT = tmin;
        best = { t: tmin, x: ax + dx * tmin, y: ay + dy * tmin, z: az + dz * tmin };
      }
    }
    return best;
  }

  /** Penetration depth (>0) of a circle of radius r at (x,z) into any walk-blocking collider. */
  _penetration(x, z, r) {
    const cols = this._walkCols;
    let worst = 0;
    const r2 = r * r;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const nx = x < c.minX ? c.minX : x > c.maxX ? c.maxX : x;
      const nz = z < c.minZ ? c.minZ : z > c.maxZ ? c.maxZ : z;
      const ddx = x - nx, ddz = z - nz;
      const d2 = ddx * ddx + ddz * ddz;
      if (d2 < r2) {
        const pen = r - Math.sqrt(d2);
        if (pen > worst) worst = pen;
      }
    }
    return worst;
  }

  /** One small axis-separated collision step. Returns the distance actually moved. */
  _moveStep(e, dx, dz) {
    const lim = this._limits, r = e.radius || AI.ENEMY_RADIUS;
    const minX = lim.minX + r, maxX = lim.maxX - r, minZ = lim.minZ + r, maxZ = lim.maxZ - r;
    const ox = e.x, oz = e.z;
    let nx = ox + dx, nz = oz + dz;
    if (maxX >= minX) nx = clamp(nx, minX, maxX);
    if (maxZ >= minZ) nz = clamp(nz, minZ, maxZ);

    const pen0 = this._penetration(ox, oz, r);
    // resolve X, then Z, so blocked axes let the enemy slide along the obstacle
    if (this._penetration(nx, oz, r) > pen0 + 1e-6) nx = ox;
    const penX = this._penetration(nx, oz, r);
    if (this._penetration(nx, nz, r) > penX + 1e-6) nz = oz;

    e.x = nx;
    e.z = nz;
    return Math.hypot(nx - ox, nz - oz);
  }

  // ------------------------------------------------------------------ navigation (A* walk grid)
  //
  // The v0.2 map is big and cover-dense, so advanceTo movement uses a real route:
  //   • a lazily-built walkability grid (≈0.35m cells, clearance 0.46m) over the
  //     walk-blocking colliders + limits,
  //   • 4-neighbour A* (every grid step is guaranteed to fit a 0.40m boss),
  //   • greedy line-of-sight string pulling so the followed path is straight in
  //     open space and hugs cover around corners.
  // If no route exists (walled-off target), steering falls back to the v0.1
  // straight-line + local-detour behaviour. Enemies never move through colliders:
  // actual motion still goes through _moveStep's circle/AABB collision resolution.

  _ensureNav() {
    if (this._nav !== undefined) return this._nav;
    this._nav = null;
    const cols = this._walkCols;
    if (!cols.length) return null; // open field: straight steering is already perfect
    const lim = this._limits;
    let cMinX = Infinity, cMaxX = -Infinity, cMinZ = Infinity, cMaxZ = -Infinity;
    for (const c of cols) {
      if (c.minX < cMinX) cMinX = c.minX;
      if (c.maxX > cMaxX) cMaxX = c.maxX;
      if (c.minZ < cMinZ) cMinZ = c.minZ;
      if (c.maxZ > cMaxZ) cMaxZ = c.maxZ;
    }
    const minX = Math.max(lim.minX, cMinX - 8);
    const maxX = Math.min(lim.maxX, cMaxX + 8);
    const minZ = Math.max(lim.minZ, cMinZ - 8);
    const maxZ = Math.min(lim.maxZ, cMaxZ + 8);
    if (!(maxX > minX) || !(maxZ > minZ)) return null;
    const cell = AI.PATH_CELL;
    const nx = Math.ceil((maxX - minX) / cell);
    const nz = Math.ceil((maxZ - minZ) / cell);
    const total = nx * nz;
    if (nx < 3 || nz < 3 || total > 190000 || nx > 900 || nz > 900) return null;
    const R = AI.PATH_CLEARANCE;
    const R2 = R * R;
    const blocked = new Uint8Array(total);
    // mark cells whose centre is closer than R to any walk-blocking collider
    for (const c of cols) {
      const i0 = Math.max(0, Math.floor((c.minX - R - minX) / cell));
      const i1 = Math.min(nx - 1, Math.floor((c.maxX + R - minX) / cell));
      const j0 = Math.max(0, Math.floor((c.minZ - R - minZ) / cell));
      const j1 = Math.min(nz - 1, Math.floor((c.maxZ + R - minZ) / cell));
      for (let j = j0; j <= j1; j++) {
        const cz = minZ + (j + 0.5) * cell;
        const nz0 = cz < c.minZ ? c.minZ : cz > c.maxZ ? c.maxZ : cz;
        const ddz = cz - nz0;
        const row = j * nx;
        for (let i = i0; i <= i1; i++) {
          if (blocked[row + i]) continue;
          const cx = minX + (i + 0.5) * cell;
          const nx0 = cx < c.minX ? c.minX : cx > c.maxX ? c.maxX : cx;
          const ddx = cx - nx0;
          if (ddx * ddx + ddz * ddz < R2) blocked[row + i] = 1;
        }
      }
    }
    // cells outside the limits (inset by clearance) are blocked too
    for (let j = 0; j < nz; j++) {
      const cz = minZ + (j + 0.5) * cell;
      const outZ = cz < lim.minZ + R || cz > lim.maxZ - R;
      const row = j * nx;
      for (let i = 0; i < nx; i++) {
        if (outZ) { blocked[row + i] = 1; continue; }
        if (blocked[row + i]) continue;
        const cx = minX + (i + 0.5) * cell;
        if (cx < lim.minX + R || cx > lim.maxX - R) blocked[row + i] = 1;
      }
    }
    this._nav = {
      minX, minZ, cell, nx, nz, blocked,
      g: new Float32Array(total), came: new Int32Array(total), state: new Uint8Array(total),
    };
    return this._nav;
  }

  /** Nearest free grid cell to (x,z): own cell first, then expanding rings (≤ 8 cells). */
  _nearestFreeCell(nav, x, z) {
    const { minX, minZ, cell, nx, nz, blocked } = nav;
    let ci = Math.floor((x - minX) / cell), cj = Math.floor((z - minZ) / cell);
    ci = clamp(ci, 0, nx - 1); cj = clamp(cj, 0, nz - 1);
    if (!blocked[cj * nx + ci]) return cj * nx + ci;
    let best = -1, bestD = Infinity;
    for (let ring = 1; ring <= 8; ring++) {
      for (let dj = -ring; dj <= ring; dj++) {
        for (let di = -ring; di <= ring; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== ring) continue;
          const i = ci + di, j = cj + dj;
          if (i < 0 || j < 0 || i >= nx || j >= nz) continue;
          if (blocked[j * nx + i]) continue;
          const wx = minX + (i + 0.5) * cell, wz = minZ + (j + 0.5) * cell;
          const d = (wx - x) * (wx - x) + (wz - z) * (wz - z);
          if (d < bestD) { bestD = d; best = j * nx + i; }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  /**
   * A* over the walk grid. Returns a smoothed list of {x,z} waypoints ending at
   * (gx,gz), or null when there is no route / no grid (caller falls back to direct).
   * `radius` is the clearance used for line-of-sight string pulling (enemy radius + margin).
   */
  _findPath(sx, sz, gx, gz, radius = AI.ENEMY_RADIUS + 0.02) {
    if (Math.hypot(gx - sx, gz - sz) <= AI.ADVANCE_STOP_DIST) return null;
    if (this._walkSegmentClear(sx, sz, gx, gz, radius)) return [{ x: gx, z: gz }];
    const nav = this._ensureNav();
    if (!nav) return null;
    const { minX, minZ, cell, nx, nz, blocked, g, came, state } = nav;
    const startIdx = this._nearestFreeCell(nav, sx, sz);
    const goalIdx = this._nearestFreeCell(nav, gx, gz);
    if (startIdx < 0 || goalIdx < 0) return null;
    const total = nx * nz;
    g.fill(Infinity); came.fill(-1); state.fill(0);
    const goalI = goalIdx % nx, goalJ = (goalIdx - goalI) / nx;
    const heapI = [], heapF = [];
    const push = (idx, f) => {
      let k = heapI.length;
      heapI.push(idx); heapF.push(f);
      while (k > 0) {
        const p = (k - 1) >> 1;
        if (heapF[p] <= f) break;
        heapI[k] = heapI[p]; heapF[k] = heapF[p];
        k = p;
      }
      heapI[k] = idx; heapF[k] = f;
    };
    const pop = () => {
      const top = heapI[0];
      const lastI = heapI.pop(), lastF = heapF.pop();
      const n = heapI.length;
      if (n > 0) {
        let k = 0;
        for (;;) {
          let c = k * 2 + 1;
          if (c >= n) break;
          if (c + 1 < n && heapF[c + 1] < heapF[c]) c++;
          if (heapF[c] >= lastF) break;
          heapI[k] = heapI[c]; heapF[k] = heapF[c];
          k = c;
        }
        heapI[k] = lastI; heapF[k] = lastF;
      }
      return top;
    };
    g[startIdx] = 0; came[startIdx] = -1; state[startIdx] = 1;
    push(startIdx, Math.abs((startIdx % nx) - goalI) + Math.abs(((startIdx - (startIdx % nx)) / nx) - goalJ));
    let found = false, expanded = 0;
    const MAX_EXPAND = 70000;
    while (heapI.length > 0) {
      const cur = pop();
      if (state[cur] === 2) continue;
      state[cur] = 2;
      if (cur === goalIdx) { found = true; break; }
      if (++expanded > MAX_EXPAND) break;
      const ci = cur % nx, cj = (cur - ci) / nx;
      const gc = g[cur];
      // 4-neighbour moves only: two adjacent free cell centres are always ≥ sqrt(R²−(cell/2)²) ≈ 0.425m clear
      for (let mv = 0; mv < 4; mv++) {
        const ni = ci + (mv === 0 ? 1 : mv === 1 ? -1 : 0);
        const nj = cj + (mv === 2 ? 1 : mv === 3 ? -1 : 0);
        if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
        const nidx = nj * nx + ni;
        if (blocked[nidx] || state[nidx] === 2) continue;
        const ng = gc + 1;
        if (ng < g[nidx] - 1e-9) {
          g[nidx] = ng; came[nidx] = cur; state[nidx] = 1;
          push(nidx, ng + Math.abs(ni - goalI) + Math.abs(nj - goalJ));
        }
      }
    }
    if (!found) return null;
    const cells = [];
    let c = goalIdx, guard = 0;
    while (c >= 0 && guard++ < total) { cells.push(c); c = came[c]; }
    cells.reverse();
    cells.pop(); // drop the start cell centre; the enemy is already standing near it
    let pts = cells.map((ci) => {
      const i = ci % nx, j = (ci - i) / nx;
      return { x: minX + (i + 0.5) * cell, z: minZ + (j + 0.5) * cell };
    });
    pts.push({ x: gx, z: gz });
    pts = this._smoothPath(sx, sz, pts, radius);
    return pts;
  }

  /** Greedy string pulling: skip waypoints that can be reached with a clear straight slide. */
  _smoothPath(sx, sz, pts, radius) {
    const out = [];
    const n = pts.length;
    if (n === 0) return out;
    let ax = sx, az = sz, i = 0, guard = 0;
    while (i < n && guard++ < 2000) {
      let best = -1;
      const maxK = Math.min(n - 1, i + 24);
      for (let k = maxK; k >= i; k--) {
        if (this._walkSegmentClear(ax, az, pts[k].x, pts[k].z, radius)) { best = k; break; }
      }
      if (best < 0) best = i;
      out.push({ x: pts[best].x, z: pts[best].z });
      ax = pts[best].x; az = pts[best].z;
      i = best + 1;
    }
    return out;
  }

  /**
   * True when a circle of radius r can slide along the straight XZ segment without
   * touching any walk-blocking collider (expanded-AABB slab test, conservative at
   * corners) and stays inside the limits inset by r.
   */
  _walkSegmentClear(ax, az, bx, bz, r) {
    const lim = this._limits;
    if (ax < lim.minX + r || ax > lim.maxX - r || az < lim.minZ + r || az > lim.maxZ - r) return false;
    if (bx < lim.minX + r || bx > lim.maxX - r || bz < lim.minZ + r || bz > lim.maxZ - r) return false;
    const cols = this._walkCols;
    const dx = bx - ax, dz = bz - az;
    const aMinX = ax < bx ? ax : bx, aMaxX = ax < bx ? bx : ax;
    const aMinZ = az < bz ? az : bz, aMaxZ = az < bz ? bz : az;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      if (aMaxX < c.minX - r || aMinX > c.maxX + r || aMaxZ < c.minZ - r || aMinZ > c.maxZ + r) continue;
      const minX = c.minX - r, maxX = c.maxX + r, minZ = c.minZ - r, maxZ = c.maxZ + r;
      let tmin = 0, tmax = 1;
      let ok = true;
      if (Math.abs(dx) < 1e-9) { if (ax < minX || ax > maxX) ok = false; }
      else {
        let t1 = (minX - ax) / dx, t2 = (maxX - ax) / dx;
        if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) ok = false;
      }
      if (!ok) continue;
      if (Math.abs(dz) < 1e-9) { if (az < minZ || az > maxZ) ok = false; }
      else {
        let t1 = (minZ - az) / dz, t2 = (maxZ - az) / dz;
        if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) ok = false;
      }
      if (ok) return false;
    }
    return true;
  }

  // ------------------------------------------------------------------ movement AI

  _pickHoldTarget(e, pp) {
    const lim = this._limits, r = e.radius || AI.ENEMY_RADIUS;
    const adv = e.advanceTo;
    let anchorX = adv ? adv.x : e.homeX;
    let anchorZ = adv ? adv.z : e.homeZ;
    const rMax = adv ? 0.55 : (e.isBoss ? BOSS.STRAFE_RADIUS : AI.HOME_STRAFE_RADIUS);
    if (adv) {
      // squad members fan out around a shared advanceTo slot (golden-angle offset),
      // so several enemies ordered to the same point don't pile up on it
      const ang = e.id * 2.399963;
      anchorX += Math.cos(ang) * 0.42;
      anchorZ += Math.sin(ang) * 0.42;
    }

    let dx = 0, dz = 1;
    if (pp) {
      const ddx = pp.x - e.x, ddz = pp.z - e.z;
      const dl = Math.hypot(ddx, ddz);
      if (dl > 0.05) { dx = ddx / dl; dz = ddz / dl; }
    }
    const perpX = dz, perpZ = -dx;
    e.strafeSide = -(e.strafeSide || (Math.random() < 0.5 ? -1 : 1));
    const lat = e.strafeSide * (0.34 + Math.random() * 0.46);
    const along = (Math.random() - 0.5) * 0.28;
    let tx = anchorX + perpX * lat + dx * along;
    let tz = anchorZ + perpZ * lat + dz * along;

    // keep the hold target inside the anchor radius
    let ox = tx - anchorX, oz = tz - anchorZ;
    const od = Math.hypot(ox, oz);
    if (od > rMax) { tx = anchorX + (ox / od) * rMax; tz = anchorZ + (oz / od) * rMax; }

    // stationary defenders never wander farther than HOME_RADIUS from their spawn
    if (!adv) {
      let hx = tx - e.homeX, hz = tz - e.homeZ;
      const hd = Math.hypot(hx, hz);
      const hMax = (e.homeRadius || AI.HOME_RADIUS) - 0.25;
      if (hd > hMax) { tx = e.homeX + (hx / hd) * hMax; tz = e.homeZ + (hz / hd) * hMax; }
    }

    tx = clamp(tx, lim.minX + r, lim.maxX - r);
    tz = clamp(tz, lim.minZ + r, lim.maxZ - r);
    e.holdX = tx;
    e.holdZ = tz;
    e.strafeTimer = 1.1 + Math.random() * 1.8;
  }

  _updateMovement(e, dt, pp, playerAlive) {
    void playerAlive;
    const lim = this._limits, r = e.radius || AI.ENEMY_RADIUS;
    const adv = e.advanceTo;
    const homeR = e.homeRadius || AI.HOME_RADIUS;
    const beforeX = e.x, beforeZ = e.z;
    let wantX = 0, wantZ = 0, wantSpeed = 0;

    // reach the advance target? (within ~1.3m)
    if (adv && !e.arrived) {
      const dA = Math.hypot(adv.x - e.x, adv.z - e.z);
      if (dA <= AI.ADVANCE_STOP_DIST) {
        e.arrived = true;
        e.path = null;
        e.pathIndex = 0;
        e.stuckCount = 0;
        e.detourTimer = 0;
        e.detourTries = 0;
        e.holdX = e.x;
        e.holdZ = e.z;
        e.strafeTimer = 0.35 + Math.random() * 0.8;
      }
    }

    // pause movement while telegraphing / firing a burst / hard flinch (the boss has super-armor)
    const canMove = !e.aiming && e.burstLeft <= 0 && (e.isBoss || e.flinch < 0.55);
    const flinchSlow = e.isBoss ? (e.flinch > 0.2 ? 0.7 : 1) : (e.flinch > 0.2 ? 0.4 : 1);

    if (adv && !e.arrived) {
      // ---- advance toward advanceTo: follow the A* route when available; the
      // last leg / fallback steers straight at the target. A short perpendicular
      // detour overrides the route when wedged (usually by another enemy).
      let tx = adv.x, tz = adv.z;
      if (e.detourTimer > 0) {
        e.detourTimer -= dt;
        tx = e.detourX; tz = e.detourZ;
      } else if (e.path && e.path.length) {
        // advance past reached waypoints
        while (e.pathIndex < e.path.length) {
          const wp = e.path[e.pathIndex];
          if (Math.hypot(wp.x - e.x, wp.z - e.z) < 0.34) e.pathIndex++;
          else break;
        }
        if (e.pathIndex >= e.path.length) {
          e.path = null;
          e.pathIndex = 0;
          tx = adv.x; tz = adv.z;
        } else {
          // small lookahead shortcut, only when the straight slide is actually clear
          const maxK = Math.min(e.path.length - 1, e.pathIndex + 6);
          for (let k = maxK; k > e.pathIndex; k--) {
            const wp = e.path[k];
            if (Math.hypot(wp.x - e.x, wp.z - e.z) > 2.6) continue;
            if (this._walkSegmentClear(e.x, e.z, wp.x, wp.z, r + 0.02)) { e.pathIndex = k; break; }
          }
          tx = e.path[e.pathIndex].x;
          tz = e.path[e.pathIndex].z;
        }
      }
      const mdx = tx - e.x, mdz = tz - e.z;
      const md = Math.hypot(mdx, mdz);
      if (md > 0.05 && canMove) {
        const sp = e.moveSpeed * flinchSlow;
        wantX = mdx / md; wantZ = mdz / md; wantSpeed = sp;
      }
    } else {
      // ---- hold / light strafe around the post
      e.strafeTimer -= dt;
      if (!Number.isFinite(e.holdX) || !Number.isFinite(e.holdZ) || e.strafeTimer <= 0) {
        this._pickHoldTarget(e, pp);
      }
      const mdx = e.holdX - e.x, mdz = e.holdZ - e.z;
      const md = Math.hypot(mdx, mdz);
      if (md < 0.12 && e.strafeTimer > 0.22) e.strafeTimer = 0.22;
      if (md > 0.06 && canMove) {
        const sp = e.strafeSpeed * (e.isBoss ? flinchSlow : (e.flinch > 0.2 ? 0.35 : 1));
        wantX = mdx / md; wantZ = mdz / md; wantSpeed = sp;
      }
    }

    let vx = wantX * wantSpeed, vz = wantZ * wantSpeed;

    // gentle separation between enemies: stronger while advancing, soft while holding,
    // so squads never end up stacked on the same spot (v0.2: more enemies per zone)
    if (canMove) {
      const advancing = !!(adv && !e.arrived);
      const sepStrength = advancing ? 2.0 : 1.25;
      let sx = 0, sz = 0;
      for (const o of this._enemies) {
        if (o === e || !o.alive || o._removed) continue;
        const sep = r + (o.radius || AI.ENEMY_RADIUS);
        const ddx = e.x - o.x, ddz = e.z - o.z;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < sep * sep && d2 > 1e-6) {
          const d = Math.sqrt(d2);
          const push = (sep - d) * sepStrength;
          sx += (ddx / d) * push;
          sz += (ddz / d) * push;
        }
      }
      vx += sx; vz += sz;
    }

    // integrate in small substeps so we never tunnel through a collider
    const expected = Math.hypot(vx, vz) * dt;
    if (expected > 1e-7) {
      const steps = Math.max(1, Math.ceil(dt / 0.05));
      const sdt = dt / steps;
      for (let s = 0; s < steps; s++) this._moveStep(e, vx * sdt, vz * sdt);
    }

    // ---- hard positional guarantees
    if (adv) {
      if (e.arrived) {
        const ddx = e.x - adv.x, ddz = e.z - adv.z;
        const d = Math.hypot(ddx, ddz);
        const limD = AI.ADVANCE_STOP_DIST + 0.05;
        if (d > limD) { e.x = adv.x + (ddx / d) * limD; e.z = adv.z + (ddz / d) * limD; }
      }
    } else {
      const hx = e.x - e.homeX, hz = e.z - e.homeZ;
      const hd = Math.hypot(hx, hz);
      if (hd > homeR) { e.x = e.homeX + (hx / hd) * homeR; e.z = e.homeZ + (hz / hd) * homeR; }
    }

    const actual = Math.hypot(e.x - beforeX, e.z - beforeZ);
    e.speed = dt > 0 ? actual / dt : 0;
    if (e.speed < 0.03) e.speed = 0;
    e.moving = e.speed > 0.08;

    // ---- stuck detection → detour (advance) or pick another strafe point (hold)
    if (wantSpeed > 0.05 && expected > 1e-5) {
      const progress = actual / expected;
      if (progress < 0.3) e.stuckTimer += dt;
      else e.stuckTimer = Math.max(0, e.stuckTimer - dt * 1.6);
    } else {
      e.stuckTimer = Math.max(0, e.stuckTimer - dt * 2.5);
    }
    if (e.stuckTimer > 0.45) {
      e.stuckTimer = 0;
      if (adv && !e.arrived) {
        // Side-step around whatever is blocking. Keep the same side over successive
        // detours; flip only after a few tries (or when the detour point is clamped away).
        let dx = adv.x - e.x, dz = adv.z - e.z;
        const dl = Math.hypot(dx, dz) || 1;
        dx /= dl; dz /= dl;
        const triesMax = e.path ? 2 : 3;
        if (!e.detourSide || e.detourTries >= triesMax) {
          e.detourSide = e.detourTries >= triesMax ? -e.detourSide : (Math.random() < 0.5 ? -1 : 1);
          e.detourTries = 0;
        }
        e.detourTries = (e.detourTries || 0) + 1;
        const sideDist = e.path ? 1.25 : 1.75;
        let px = -dz * e.detourSide, pz = dx * e.detourSide;
        let tx = clamp(e.x + px * sideDist, lim.minX + r, lim.maxX - r);
        let tz = clamp(e.z + pz * sideDist, lim.minZ + r, lim.maxZ - r);
        if (Math.hypot(tx - e.x, tz - e.z) < 0.55) {
          // wedged into a corner/limit on this side: try the other side instead
          e.detourSide = -e.detourSide;
          e.detourTries = 1;
          px = -dz * e.detourSide; pz = dx * e.detourSide;
          tx = clamp(e.x + px * sideDist, lim.minX + r, lim.maxX - r);
          tz = clamp(e.z + pz * sideDist, lim.minZ + r, lim.maxZ - r);
        }
        e.detourX = tx;
        e.detourZ = tz;
        e.detourTimer = e.path ? 0.9 : 1.35;
        // persistently stuck while following a route → re-plan from the current position
        if (e.path) {
          e.stuckCount = (e.stuckCount || 0) + 1;
          if (e.stuckCount >= 2) {
            e.stuckCount = 0;
            const np = this._findPath(e.x, e.z, adv.x, adv.z, r + 0.02);
            if (np && np.length) { e.path = np; e.pathIndex = 0; }
            else e.path = null;
          }
        }
      } else {
        // wedged while holding: choose a fresh point on the other side right away
        e.strafeTimer = 0;
        e.holdX = NaN;
        e.holdZ = NaN;
        this._pickHoldTarget(e, pp);
      }
    }

    // ---- facing: aggro → player; else marching → travel direction; else → player
    let targetYaw = e.targetYaw;
    if (pp && (e.aggro || e.arrived || !adv || !e.moving)) {
      targetYaw = Math.atan2(pp.x - e.x, pp.z - e.z);
    } else if (e.moving) {
      const mx = e.x - beforeX, mz = e.z - beforeZ;
      if (mx * mx + mz * mz > 1e-6) targetYaw = Math.atan2(mx, mz);
    }
    e.targetYaw = targetYaw;
    let dyaw = targetYaw - e.yaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    e.yaw += dyaw * (1 - Math.exp(-9 * dt));
    if (!Number.isFinite(e.yaw)) e.yaw = 0;
  }

  // ------------------------------------------------------------------ animation / pose

  _applyVisual(e, dt, alive) {
    // ---- timers & FX
    e.age += dt;
    if (e.hitFlash > 0) e.hitFlash = Math.max(0, e.hitFlash - dt * 6.5);
    if (e.bodyMat) e.bodyMat.emissiveIntensity = e.hitFlash * 1.1;

    if (e.flashTimer > 0) {
      e.flashTimer -= dt;
      if (e.flashTimer <= 0) {
        e.flashTimer = 0;
        e.flash.visible = false;
      } else {
        const k = e.flashTimer / FLASH_LIFE;
        e.flash.scale.setScalar(e.flashScale * (0.72 + 0.5 * k));
      }
    }
    if (e.smokeTimer > 0) {
      e.smokeTimer -= dt;
      if (e.smokeTimer <= 0) {
        e.smokeTimer = 0;
        e.smoke.visible = false;
        e.smokeMat.opacity = 0;
      } else {
        const k = 1 - e.smokeTimer / SMOKE_LIFE;
        e.smoke.position.set(0.02 + k * 0.06, k * 0.5, 0.22 + k * 0.5);
        e.smoke.scale.setScalar(0.55 + k * 1.7);
        e.smokeMat.opacity = 0.34 * Math.pow(1 - k, 1.25);
      }
    }

    e.flinch = Math.max(0, e.flinch - dt / 0.28);
    e.recoil = Math.max(0, e.recoil - dt * 4.5);
    const aimTarget = e.aiming ? 1 : 0;
    e.aimBlend += (aimTarget - e.aimBlend) * (1 - Math.exp(-16 * dt));
    if (e.aimBlend < 0.001) e.aimBlend = 0;
    this._applyArmRig(e);

    if (alive) {
      // ---- walk cycle: opposite hip swings + bent knees, amplitude follows actual speed
      if (e.speed > 0.04) e.walkPhase += (1.7 + e.speed * 2.8) * dt;
      const ampTarget = clamp(e.speed / 1.3, 0, 1);
      e.walkBlend += (ampTarget - e.walkBlend) * (1 - Math.exp(-9 * dt));
      const amp = e.walkBlend;
      const s = Math.sin(e.walkPhase);
      const swing = 0.56 * amp;
      e.hipL.rotation.set(-swing * s, 0, 0);
      e.hipR.rotation.set(swing * s, 0, 0);
      e.kneeL.rotation.x = 0.06 + amp * 0.64 * Math.max(0, Math.sin(e.walkPhase + 0.65));
      e.kneeR.rotation.x = 0.06 + amp * 0.64 * Math.max(0, Math.sin(e.walkPhase + Math.PI + 0.65));

      // ---- breathing / flinch / recoil on the upper body
      const breath = Math.sin(e.age * 1.9 + e.id * 1.7);
      e.headPivot.rotation.set(
        -0.1 * e.flinch - 0.065 * e.aimBlend + 0.018 * breath,
        0.05 * Math.sin(e.age * 0.7 + e.id),
        0.022 * Math.sin(e.age * 1.1 + e.id * 0.6),
      );
      e.visual.rotation.x = -0.15 * e.flinch + 0.018 * e.recoil;
      e.visual.rotation.z = 0.014 * Math.sin(e.age * 0.85 + e.id * 0.8) * (1 - Math.min(1, amp * 2));
      e.visual.position.set(0, 0.008 * breath + 0.01 * amp * Math.abs(s), -0.028 * e.flinch);

      e.shadow.position.set(0, 0.018, 0);
      e.shadow.scale.set(1, 1, 1);
      return;
    }

    // ---- death: fall over 0.35–0.5s (ease-out cubic), then rest on the ground
    const dur = e.deathDuration > 0 ? e.deathDuration : 0.4;
    e.deathTimer = Math.min(dur, e.deathTimer + dt);
    const p = clamp(e.deathTimer / dur, 0, 1);
    const ease = 1 - Math.pow(1 - p, 3);
    const f = e.deathFrom || {};

    const mix = (a, b) => a + (b - a) * ease;
    e.hipL.rotation.set(mix(f.hipLx || 0, e.deathHipLx), 0, mix(f.hipLz || 0, e.deathHipLz));
    e.hipR.rotation.set(mix(f.hipRx || 0, e.deathHipRx), 0, mix(f.hipRz || 0, e.deathHipRz));
    e.kneeL.rotation.x = mix(f.kneeL || 0, e.deathKneeL);
    e.kneeR.rotation.x = mix(f.kneeR || 0, e.deathKneeR);
    e.headPivot.rotation.set(
      mix(f.headX || 0, e.deathHeadX),
      0,
      mix(f.headZ || 0, e.deathHeadZ),
    );

    // arms + rifle flop down with the body (back falls fold the rifle alongside the head,
    // so it lies near the ground instead of pointing at the sky)
    const armBaseX = e.armRig.rotation.x;
    e.armRig.rotation.x = armBaseX + ((e.deathArmX ?? 0.05) - armBaseX) * ease;
    e.armRig.rotation.z = (e.deathArmZ || 0) * ease;

    if (e.deathAxis === 'x') {
      e.visual.rotation.set(e.deathAngle * ease, 0, 0);
      e.shadow.position.set(0, 0.018, e.deathAngle < 0 ? -0.38 * ease : 0.38 * ease);
    } else {
      e.visual.rotation.set(0, 0, e.deathAngle * ease);
      e.shadow.position.set((e.deathDown || 0) * 0.38 * ease, 0.018, 0);
    }
    e.visual.position.set(0, e.deathLift * ease, 0);
    e.shadow.scale.set(1 + 0.35 * ease, 1 + 0.35 * ease, 1);
  }
}

// ===========================================================================
// 8. Ray / AABB helpers
// ===========================================================================

/**
 * Slab test for a ray against an axis-aligned box.
 * Returns entry distance t ≥ 0, or -1 when there is no hit ahead.
 * If the origin is inside the box, returns 0.
 */
function rayAabb(ox, oy, oz, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ) {
  let tmin = 0, tmax = Infinity;
  // X
  if (Math.abs(dx) < 1e-9) {
    if (ox < minX || ox > maxX) return -1;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - ox) * inv, t2 = (maxX - ox) * inv;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  // Y
  if (Math.abs(dy) < 1e-9) {
    if (oy < minY || oy > maxY) return -1;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - oy) * inv, t2 = (maxY - oy) * inv;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  // Z
  if (Math.abs(dz) < 1e-9) {
    if (oz < minZ || oz > maxZ) return -1;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - oz) * inv, t2 = (maxZ - oz) * inv;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  return tmin;
}
