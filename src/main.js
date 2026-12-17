// TRENCHLINE v0.2 — five-chapter campaign, three weapon slots, jumping, resupply & Boss.
import * as THREE from 'three';
import { buildWorld } from './world.js';
import { createWeapon } from './weapon.js';
import { EnemyManager } from './enemies.js';
import { HUD } from './hud.js';
import { AudioEngine } from './audio.js';
import { createPostFX } from './postfx.js';

const VIRTUAL_W = 1920;
const VIRTUAL_H = 1080;
const SWITCH_TIME = 0.36;
const SUPPLY_COOLDOWN = 35;
const SUPPLY_RADIUS = 2.6;
const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');
const QUALITY_PARAM = params.get('quality');
function probeGPU() {
  // Pick a safe default for integrated graphics before creating the real renderer.
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { name: 'unknown', integrated: false };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || '');
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return { name, integrated: /Intel|UHD|Iris|HD Graphics|Mali|Adreno|PowerVR/i.test(name) };
  } catch (err) {
    return { name: 'unknown', integrated: false };
  }
}
const GPU_PROBE = probeGPU();
const AUTO_LOW = QUALITY_PARAM === null && GPU_PROBE.integrated;
const LOW_QUALITY = QUALITY_PARAM === 'low' || AUTO_LOW;
const MSAA = params.has('msaa') ? Number(params.get('msaa')) : 4;

const canvas = document.getElementById('game');
if (!canvas) throw new Error('TRENCHLINE: #game canvas is missing.');

// ---------------------------------------------------------------- renderer / scene
const renderer = new THREE.WebGLRenderer({
  canvas, antialias: !LOW_QUALITY, powerPreference: 'high-performance', stencil: false,
});
renderer.setPixelRatio(LOW_QUALITY ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = !LOW_QUALITY;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.04, 420);
camera.rotation.order = 'YXZ';
scene.add(camera);

// ---------------------------------------------------------------- modules
const world = buildWorld(scene, renderer, { lowQuality: LOW_QUALITY });
const weapon = createWeapon(camera, { lowQuality: LOW_QUALITY });
const hud = new HUD();
const audio = new AudioEngine();
const postfx = createPostFX(renderer, scene, camera, { lowQuality: LOW_QUALITY, msaa: Number.isFinite(MSAA) ? MSAA : 4 });

const limits = world.limits || { minX: -27, maxX: 27, minZ: -84, maxZ: 72 };
const zones = world.zones || { market: { x: 0, z: 18, radius: 8 }, ridge: { x: 0, z: -42.5, radius: 7.2 }, tower: { x: 0, z: -66, radius: 5.8 } };
const startPoint = world.start || { x: 0, z: 64 };
const supplyPoints = world.supplyPoints || [];
const zoneCompat = zones.ridge;
const ZONE_LABELS = {
  market: { name: 'MARKET SQUARE', short: 'SQUARE' },
  ridge: { name: 'CHURCH RIDGE', short: 'RIDGE' },
  tower: { name: 'CLOCK TOWER', short: 'NAVE' },
};

// ---------------------------------------------------------------- weapon & chapter data
const WEAPON_DEFS = {
  1: {
    slot: 1, type: 'rifle', name: 'M1 GARAND', shortName: 'M1', melee: false,
    clipSize: 8, reserveMax: 64, reserveStart: 48, fireCooldown: 0.285, reloadTime: 2.0,
    adsFov: 50, hipFov: 72, spreadHip: 0.006, spreadAds: 0.0012, spreadMove: 0.009,
    recoilPitch: 0.0140, recoilYaw: 0.008, damage: { head: 150, body: 58, legs: 34 }, range: 190,
    falloffStart: 0, falloffEnd: 1, minFactor: 1,
  },
  2: {
    slot: 2, type: 'pistol', name: 'M1911', shortName: 'M1911', melee: false,
    clipSize: 7, reserveMax: 49, reserveStart: 35, fireCooldown: 0.18, reloadTime: 1.55,
    adsFov: 58, hipFov: 72, spreadHip: 0.010, spreadAds: 0.003, spreadMove: 0.011,
    recoilPitch: 0.010, recoilYaw: 0.007, damage: { head: 100, body: 44, legs: 26 }, range: 95,
    falloffStart: 22, falloffEnd: 55, minFactor: 0.55,
  },
  3: {
    slot: 3, type: 'kukri', name: 'KUKRI', shortName: 'KUKRI', melee: true,
    clipSize: 0, reserveMax: 0, reserveStart: 0, fireCooldown: 0.52, reloadTime: 0,
    adsFov: 72, hipFov: 72, spreadHip: 0, spreadAds: 0, spreadMove: 0,
    recoilPitch: 0.004, recoilYaw: 0.004, damage: { head: 160, body: 130, legs: 100 }, range: 2.9, arcCos: 0.42,
  },
};
const WEAPON_ORDER = ['rifle', 'pistol', 'kukri'];

const CHAPTERS = [
  {
    id: 'village', row: 'Clear the lower village', title: 'CLEAR THE LOWER VILLAGE',
    subtitle: 'Push through the village. Break the outer picket.',
    introSub: 'SIX HOSTILES HOLD THE LOWER VILLAGE — CHECK THE SIDE ALLEYS', quota: 6, zone: null,
  },
  {
    id: 'market', row: 'Take Market Square', title: 'CAPTURE MARKET SQUARE',
    subtitle: 'Break the outer line. Seize the square.',
    introSub: 'HOLD THE SQUARE · WATCH THE SIDE CACHES FOR RESUPPLY',
    quota: 10, zone: 'market', captureTime: 16, holdTime: 24, waveTimes: [4, 12],
    capLabel: 'CAPTURE THE SQUARE', holdLabel: 'HOLD THE SQUARE',
  },
  {
    id: 'street', row: 'Break the outer line', title: 'BREAK THE OUTER LINE',
    subtitle: 'Fight up the main street. Keep moving.',
    introSub: 'SIX RIFLEMEN HOLD THE MAIN STREET — USE THE WRECKED TANK FOR COVER', quota: 6, zone: null,
  },
  {
    id: 'ridge', row: 'Take the church ridge', title: 'TAKE THE CHURCH RIDGE',
    subtitle: 'Take the high ground. Hold it against the counter-attack.',
    introSub: 'THREE GUARDS HOLD THE RIDGE — THE CEMETERY IS EXPOSED', quota: 9, zone: 'ridge',
    captureTime: 18, holdTime: 30, waveTimes: [5, 15], capLabel: 'CAPTURE THE RIDGE', holdLabel: 'HOLD THE RIDGE',
  },
  {
    id: 'tower', row: 'Storm the clock tower', title: 'STORM THE CLOCK TOWER',
    subtitle: 'Kill the Warden. Secure the nave before relief arrives.',
    introSub: 'THE WARDEN HOLDS THE ALTAR — ELITES IN THE NAVE', quota: 9, zone: 'tower',
    captureTime: 20, holdTime: 20, waveTimes: [4], capLabel: 'SECURE THE ALTAR', holdLabel: 'HOLD THE NAVE',
  },
];
// Derive exact quotas from the spawn layout returned by the world module.
(function deriveQuotas() {
  const sp = world.spawnPoints || {};
  const sum = (a) => Array.isArray(a) ? a.reduce((n, w) => n + (Array.isArray(w) ? w.length : 1), 0) : 0;
  if (sp.village) CHAPTERS[0].quota = sp.village.length;
  if (sp.marketDefenders) CHAPTERS[1].quota = sp.marketDefenders.length + sum(sp.marketWaves);
  if (sp.street) CHAPTERS[2].quota = sp.street.length;
  if (sp.ridgeDefenders) CHAPTERS[3].quota = sp.ridgeDefenders.length + sum(sp.ridgeWaves);
  if (sp.towerElites) CHAPTERS[4].quota = sp.towerElites.length + 1 + ((sp.towerWave || []).length);
})();

// ---------------------------------------------------------------- player state
function makeSlots() {
  return {
    rifle: { clip: WEAPON_DEFS[1].clipSize, reserve: WEAPON_DEFS[1].reserveStart, reloading: false, reloadT: 0, reloadTime: WEAPON_DEFS[1].reloadTime },
    pistol: { clip: WEAPON_DEFS[2].clipSize, reserve: WEAPON_DEFS[2].reserveStart, reloading: false, reloadT: 0, reloadTime: WEAPON_DEFS[2].reloadTime },
    kukri: { reloading: false, reloadT: 0, reloadTime: 0 },
  };
}

const player = {
  position: new THREE.Vector3(startPoint.x, 0, startPoint.z),
  eye: new THREE.Vector3(startPoint.x, 1.68, startPoint.z),
  velocity: new THREE.Vector3(),
  y: 0, vy: 0, grounded: true, landDip: 0,
  yaw: 0, pitch: -0.028, fov: 72, roll: 0, rollTarget: 0,
  crouch: false, crouchBlend: 0, sprinting: false, ads: false, alive: true,
  health: 100, maxHealth: 100, bandages: 3, maxBandages: 3, lastDamage: -99,
  bobT: 0, stepDist: 0, recoilPitch: 0, recoilYaw: 0, shake: 0,
  fireCooldown: 0, bandageLock: 0, activeSlot: 1, switching: 0, meleeCombo: 0,
  slots: makeSlots(), shots: 0, hits: 0, headshots: 0, kills: 0, score: 0,
  lookDX: 0, lookDY: 0,
};

function makeMission() {
  return {
    chapter: 0, stage: 'clear', kills: 0, chapterKills: 0, quota: CHAPTERS[0].quota,
    capture: 0, captureTime: 16, holdTime: 24, holdTotal: 24, waveIndex: 0,
    contested: false, inZone: false, activeZone: null, elapsed: 0,
    supplyCooldown: supplyPoints.map(() => 0), resupplyUses: 0,
  };
}

let state = 'menu';
let time = 0;
let mission = makeMission();
let debugInvulnerable = false;
let hudTimer = 0;
let lockAcquired = false;
let lockAcquiredAt = 0;
let lastMouseEventAt = 0;
let pauseTipHTML = '';
let pauseTipTimer = 0;
let damageFx = 0;
let flashFx = 0;
let musicIntensity = -1;
const keys = Object.create(null);

// ---------------------------------------------------------------- light-weight effects
function makeDotTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const gr = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.35, 'rgba(255,255,255,.8)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gr;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

class TracerPool {
  constructor(parent, count = 22) {
    this.items = [];
    for (let i = 0; i < count; i++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      const mat = new THREE.LineBasicMaterial({ color: 0xffdf9d, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      line.frustumCulled = false;
      parent.add(line);
      this.items.push({ line, life: 0, max: 0, opacity: 0 });
    }
    this.cursor = 0;
  }
  spawn(a, b, { life = 0.08, color = 0xffdf9d, opacity = 0.95 } = {}) {
    let it = this.items.find((x) => x.life <= 0);
    if (!it) it = this.items[this.cursor++ % this.items.length];
    const pos = it.line.geometry.attributes.position;
    pos.setXYZ(0, a.x, a.y, a.z);
    pos.setXYZ(1, b.x, b.y, b.z);
    pos.needsUpdate = true;
    it.line.material.color.setHex(color);
    it.line.material.opacity = opacity;
    it.opacity = opacity;
    it.life = it.max = life;
    it.line.visible = true;
  }
  update(dt) {
    for (const it of this.items) {
      if (it.life > 0) {
        it.life -= dt;
        it.line.material.opacity = Math.max(0, it.life / it.max) * it.opacity;
        if (it.life <= 0) it.line.visible = false;
      }
    }
  }
  clear() { for (const it of this.items) { it.life = 0; it.line.visible = false; } }
}

class ImpactBursts {
  constructor(parent, count = 12) {
    this.tex = makeDotTexture();
    this.bursts = [];
    for (let i = 0; i < count; i++) {
      const n = 9;
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(n * 3);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({ map: this.tex, color: 0xcdb58c, size: 0.11, transparent: true, opacity: 0, depthWrite: false, sizeAttenuation: true, toneMapped: false });
      const points = new THREE.Points(geo, mat);
      points.frustumCulled = false;
      points.visible = false;
      parent.add(points);
      this.bursts.push({ points, pos, vel: new Float32Array(n * 3), life: 0, max: 0.5, gravity: 5, baseSize: 0.11 });
    }
    this.cursor = 0;
  }
  spawn(p, { kind = 'dirt', count = 8, speed = 1.7, life = 0.52 } = {}) {
    let b = this.bursts.find((x) => x.life <= 0);
    if (!b) b = this.bursts[this.cursor++ % this.bursts.length];
    const color = kind === 'flesh' ? 0xa34e38 : kind === 'metal' ? 0xffc36a : 0xd1b990;
    b.points.material.color.setHex(color);
    b.points.material.size = kind === 'metal' ? 0.13 : 0.11;
    b.baseSize = b.points.material.size;
    b.gravity = kind === 'flesh' ? 7 : 5;
    b.life = b.max = life;
    for (let i = 0; i < 9; i++) {
      b.pos[i * 3] = p.x + (Math.random() - 0.5) * 0.08;
      b.pos[i * 3 + 1] = p.y + (Math.random() - 0.5) * 0.08;
      b.pos[i * 3 + 2] = p.z + (Math.random() - 0.5) * 0.08;
      const ang = Math.random() * Math.PI * 2;
      const up = 0.3 + Math.random() * 0.9;
      const sp = speed * (0.35 + Math.random() * 0.65) * (i < count ? 1 : 0.25);
      b.vel[i * 3] = Math.cos(ang) * sp;
      b.vel[i * 3 + 1] = up * sp * 0.8;
      b.vel[i * 3 + 2] = Math.sin(ang) * sp;
    }
    b.points.geometry.attributes.position.needsUpdate = true;
    b.points.material.opacity = 0.95;
    b.points.visible = true;
  }
  update(dt) {
    for (const b of this.bursts) {
      if (b.life <= 0) continue;
      b.life -= dt;
      const t = Math.max(0, b.life / b.max);
      for (let i = 0; i < 9; i++) {
        b.vel[i * 3 + 1] -= b.gravity * dt;
        b.pos[i * 3] += b.vel[i * 3] * dt;
        b.pos[i * 3 + 1] += b.vel[i * 3 + 1] * dt;
        b.pos[i * 3 + 2] += b.vel[i * 3 + 2] * dt;
      }
      b.points.geometry.attributes.position.needsUpdate = true;
      b.points.material.opacity = Math.pow(t, 1.35) * 0.95;
      b.points.material.size = b.baseSize * (0.65 + 0.55 * t);
      if (b.life <= 0) b.points.visible = false;
    }
  }
  clear() { for (const b of this.bursts) { b.life = 0; b.points.visible = false; } }
}

const tracers = new TracerPool(scene, 22);
const impacts = new ImpactBursts(scene, 12);

// ---------------------------------------------------------------- enemies
const enemies = new EnemyManager({
  scene, colliders: world.colliders, zone: zoneCompat, limits, audio,
  getPlayer: () => ({
    position: player.position, eye: player.eye, velocity: player.velocity,
    crouch: player.crouchBlend > 0.55, sprinting: player.sprinting, ads: player.ads, alive: player.alive,
  }),
  onEnemyKilled: handleEnemyKilled,
  onPlayerDamaged: (amount, enemy) => damagePlayer(amount, enemy),
  onEnemyFired: handleEnemyFired,
});

// ---------------------------------------------------------------- helpers
const activeDef = () => WEAPON_DEFS[player.activeSlot];
const activeGun = () => player.slots[activeDef().type];
const bossAlive = () => enemies.list.some((e) => e.alive && e.isBoss);
const bearingNow = () => ((THREE.MathUtils.radToDeg(-player.yaw) % 360) + 360) % 360;
const clampNum = (v, a, b) => Math.max(a, Math.min(b, v));

function collisionAt(x, z) {
  if (x < limits.minX || x > limits.maxX || z < limits.minZ || z > limits.maxZ) return true;
  const r = 0.36;
  for (const c of world.colliders) {
    if (x > c.minX - r && x < c.maxX + r && z > c.minZ - r && z < c.maxZ + r) return true;
  }
  return false;
}

function movePlayer(dx, dz) {
  const nx = player.position.x + dx;
  if (!collisionAt(nx, player.position.z)) player.position.x = nx; else player.velocity.x = 0;
  const nz = player.position.z + dz;
  if (!collisionAt(player.position.x, nz)) player.position.z = nz; else player.velocity.z = 0;
}

function applyCameraPose(dt = 0, extraShake = true) {
  const sh = player.shake;
  const shakeX = extraShake ? Math.sin(time * 47.3) * 0.012 * sh : 0;
  const shakeY = extraShake ? Math.sin(time * 39.1 + 1.4) * 0.014 * sh : 0;
  camera.position.copy(player.eye);
  camera.rotation.set(player.pitch + player.recoilPitch + shakeX, player.yaw + player.recoilYaw + shakeY, player.roll + (extraShake ? Math.sin(time * 33.0) * 0.008 * sh : 0));
  const def = activeDef();
  const targetFov = state === 'menu' ? 61 : (player.ads && !def.melee ? def.adsFov : 72);
  const k = dt > 0 ? 1 - Math.exp(-11 * dt) : 1;
  player.fov += (targetFov - player.fov) * k;
  if (Math.abs(camera.fov - player.fov) > 0.005) {
    camera.fov = player.fov;
    camera.updateProjectionMatrix();
  }
  camera.updateMatrixWorld(true);
}

function resetPlayer() {
  player.position.set(startPoint.x, 0, startPoint.z);
  player.eye.set(startPoint.x, 1.68, startPoint.z);
  player.velocity.set(0, 0, 0);
  player.y = 0; player.vy = 0; player.grounded = true; player.landDip = 0;
  player.yaw = 0; player.pitch = -0.028; player.fov = state === 'menu' ? 61 : 72; player.roll = 0; player.rollTarget = 0;
  player.crouch = false; player.crouchBlend = 0; player.sprinting = false; player.ads = false; player.alive = true;
  player.health = 100; player.maxHealth = 100; player.bandages = 3; player.maxBandages = 3; player.lastDamage = -99;
  player.bobT = 0; player.stepDist = 0; player.recoilPitch = 0; player.recoilYaw = 0; player.shake = 0;
  player.fireCooldown = 0; player.bandageLock = 0; player.activeSlot = 1; player.switching = 0; player.meleeCombo = 0;
  player.slots = makeSlots();
  player.shots = 0; player.hits = 0; player.headshots = 0; player.kills = 0; player.score = 0;
  player.lookDX = 0; player.lookDY = 0;
}

function clearInputs() {
  for (const k of Object.keys(keys)) keys[k] = false;
  player.ads = false;
}

// ---------------------------------------------------------------- mouse look
function applyLookDelta(rawDX, rawDY) {
  const rx = Number(rawDX) || 0, ry = Number(rawDY) || 0;
  // A pointer-lock recenter spike can arrive as one huge delta; reject it outright.
  if (Math.abs(rx) > 300 || Math.abs(ry) > 300) return false;
  const mx = clampNum(rx, -95, 95), my = clampNum(ry, -95, 95);
  const def = activeDef();
  const adsActive = player.ads && !def.melee && !player.slots[def.type].reloading;
  const sens = adsActive ? 0.00145 : 0.00215;
  player.yaw -= mx * sens;
  player.pitch = clampNum(player.pitch - my * sens, -1.18, 1.18);
  player.lookDX += mx;
  player.lookDY += my;
  return true;
}

// ---------------------------------------------------------------- jump / movement
function tryJump() {
  if (state !== 'playing' || !player.alive) return false;
  if (!player.grounded || player.y > 0.002) return false;
  player.crouch = false;
  player.vy = 7.4;
  player.grounded = false;
  if (typeof audio.jump === 'function') audio.jump();
  return true;
}

function updatePlayer(dt) {
  player.fireCooldown = Math.max(0, player.fireCooldown - dt);
  player.bandageLock = Math.max(0, player.bandageLock - dt);
  if (player.switching > 0) player.switching = Math.max(0, player.switching - dt);
  for (const type of ['rifle', 'pistol']) {
    const st = player.slots[type];
    if (st.reloading) {
      st.reloadT += dt;
      if (st.reloadT >= st.reloadTime) finishReload(type);
    }
  }
  const def = activeDef();
  const gunState = activeGun();
  const wantsForward = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  const wantsRight = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const movingInput = wantsForward !== 0 || wantsRight !== 0;
  const reloading = !def.melee && gunState.reloading;
  player.sprinting = !!(keys.ShiftLeft || keys.ShiftRight) && wantsForward > 0 && !player.crouch && !reloading && !player.ads && player.switching <= 0.1;
  const adsActive = player.ads && !def.melee && !reloading && !player.sprinting && player.switching <= 0;
  let speed = def.melee ? 4.45 : (def.type === 'pistol' ? 4.3 : 4.15);
  if (player.crouch) speed = 2.25;
  else if (player.sprinting) speed = 5.95;
  else if (adsActive) speed = def.type === 'pistol' ? 3.0 : 2.55;

  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  let dx = wantsRight * cy - wantsForward * sy;
  let dz = -wantsRight * sy - wantsForward * cy;
  const len = Math.hypot(dx, dz) || 1;
  dx = (dx / len) * speed;
  dz = (dz / len) * speed;
  const lerpK = 1 - Math.exp(-(movingInput ? (player.grounded ? 12 : 4.5) : 9) * dt);
  player.velocity.x += ((movingInput ? dx : 0) - player.velocity.x) * lerpK;
  player.velocity.z += ((movingInput ? dz : 0) - player.velocity.z) * lerpK;
  if (movingInput) movePlayer(player.velocity.x * dt, player.velocity.z * dt);
  else { player.velocity.x *= Math.exp(-6 * dt); player.velocity.z *= Math.exp(-6 * dt); }

  // Jump / gravity
  if (!player.grounded || player.y > 0) {
    player.vy -= 23.0 * dt;
    player.y += player.vy * dt;
    if (player.y <= 0) {
      const impact = Math.max(0, -player.vy);
      player.y = 0; player.vy = 0; player.grounded = true;
      player.landDip = Math.min(0.12, 0.03 + impact * 0.010);
      player.shake = Math.max(player.shake, Math.min(0.5, impact * 0.035));
      if (typeof audio.land === 'function') audio.land(clampNum(impact / 8, 0.25, 1));
    }
  }
  player.landDip *= Math.exp(-10 * dt);
  player.crouchBlend += ((player.crouch ? 1 : 0) - player.crouchBlend) * (1 - Math.exp(-10 * dt));

  // Head bob / footsteps
  const planarSpeed = Math.hypot(player.velocity.x, player.velocity.z);
  const groundedMove = player.grounded && planarSpeed > 0.5;
  const rate = player.sprinting ? 12.5 : player.crouch ? 7.0 : 9.2;
  if (groundedMove) {
    player.bobT += dt * rate * (0.55 + planarSpeed / 4.4 * 0.5);
    player.stepDist += planarSpeed * dt;
    const stepLen = player.sprinting ? 2.65 : player.crouch ? 1.8 : 2.15;
    if (player.stepDist >= stepLen) {
      player.stepDist = 0;
      audio.footstep('stone', player.sprinting);
    }
  } else if (player.grounded) {
    player.bobT += dt * 1.25;
    player.stepDist = Math.min(player.stepDist, 1.0);
  }
  const bobK = Math.min(1, planarSpeed / 4.2) * (player.grounded ? 1 : 0.15) * (1 - (adsActive ? 0.55 : 0));
  const bobY = Math.sin(player.bobT * 2) * 0.022 * bobK;
  const bobX = Math.cos(player.bobT) * 0.018 * bobK;
  player.eye.set(player.position.x + bobX * 0.55, 1.68 - 0.55 * player.crouchBlend + player.y + bobY - player.landDip, player.position.z);

  const rightX = cy, rightZ = -sy;
  const strafeVel = player.velocity.x * rightX + player.velocity.z * rightZ;
  player.rollTarget = clampNum(-strafeVel * 0.0065, -0.026, 0.026) + (player.grounded ? 0 : 0);
  player.roll += (player.rollTarget - player.roll) * (1 - Math.exp(-8 * dt));
  player.recoilPitch *= Math.exp(-9.5 * dt);
  player.recoilYaw *= Math.exp(-10 * dt);
  player.shake *= Math.exp(-7 * dt);
  if (player.alive && time - player.lastDamage > 6.5 && player.health < player.maxHealth) {
    player.health = Math.min(player.maxHealth, player.health + dt * 3.2);
  }
  applyCameraPose(dt);
  weapon.update(dt, {
    time, speed: planarSpeed, ads: adsActive, lookDX: player.lookDX, lookDY: player.lookDY,
    reloading, reloadProgress: reloading ? Math.min(1, gunState.reloadT / gunState.reloadTime) : 0,
    sprinting: player.sprinting, grounded: player.grounded, vy: player.vy,
    switching: player.switching > 0, switchProgress: 1 - clampNum(player.switching / SWITCH_TIME, 0, 1),
  });
  player.lookDX = 0; player.lookDY = 0;
}

// ---------------------------------------------------------------- weapon actions
function selectSlot(index) {
  if (state !== 'playing' || !player.alive) return false;
  if (index < 1 || index > 3 || index === player.activeSlot) return false;
  // A draw animation can be interrupted by another slot key; the timer restarts.
  const oldDef = activeDef();
  const oldGun = activeGun();
  if (!oldDef.melee && oldGun.reloading) {
    oldGun.reloading = false; oldGun.reloadT = 0;
    weapon.finishReload();
  }
  player.ads = false;
  player.activeSlot = index;
  player.switching = SWITCH_TIME;
  player.fireCooldown = Math.max(player.fireCooldown, 0.12);
  weapon.setActive(WEAPON_DEFS[index].type);
  if (typeof audio.weaponSwitch === 'function') audio.weaponSwitch();
  syncHud();
  return true;
}

function startReload() {
  if (state !== 'playing' || !player.alive || player.switching > 0) return;
  const def = activeDef();
  if (def.melee) { hud.hint('库克锐不需要装填', 1100); return; }
  const st = activeGun();
  if (st.reloading) return;
  if (st.clip >= def.clipSize) return;
  if (st.reserve <= 0) { hud.hint('没有备用弹药 — 寻找补给箱', 1600); return; }
  st.reloading = true; st.reloadT = 0; player.ads = false;
  weapon.startReload(def.reloadTime);
  audio.reload(def.reloadTime);
  hud.hint('装填中 — 保持掩体', 1400);
  syncHud();
}

function finishReload(type) {
  const def = WEAPON_DEFS[type === 'rifle' ? 1 : type === 'pistol' ? 2 : 3];
  if (!def || def.melee) return;
  const st = player.slots[type];
  const need = def.clipSize - st.clip;
  const take = Math.min(need, st.reserve);
  st.clip += take; st.reserve -= take;
  st.reloading = false; st.reloadT = 0;
  if (player.activeSlot === def.slot) weapon.finishReload();
  syncHud();
}

function useBandage() {
  if (state !== 'playing' || !player.alive || player.bandageLock > 0) return;
  if (player.bandages <= 0) { hud.hint('绷带已用完 — 寻找补给箱', 1300); return; }
  if (player.health >= player.maxHealth - 0.5) { hud.hint('你不需要急救', 1200); return; }
  player.bandages -= 1;
  player.bandageLock = 1.0;
  player.health = Math.min(player.maxHealth, player.health + 32);
  audio.bandage();
  hud.hint('野战包扎完成 · +32', 1400);
  syncHud();
}

function makeShotDirection(spread, exact) {
  if (exact || spread <= 0) return new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
  const gx = (Math.random() + Math.random() + Math.random() - 1.5) * 1.3;
  const gy = (Math.random() + Math.random() + Math.random() - 1.5) * 1.3;
  return new THREE.Vector3(gx * spread, gy * spread, -1).normalize().applyQuaternion(camera.quaternion);
}

function resolveMeleeHit(def, fwd) {
  const origin = camera.position.clone();
  const flat = new THREE.Vector3(fwd.x, 0, fwd.z);
  if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1);
  flat.normalize();
  let best = null;
  for (const e of enemies.list) {
    if (!e.alive) continue;
    const dx = e.position.x - origin.x, dz = e.position.z - origin.z;
    const dist = Math.hypot(dx, dz);
    if (dist > def.range + (e.isBoss ? 0.55 : 0)) continue;
    if (Math.abs(e.position.y - origin.y) > 2.2) continue;
    const dot = dist > 0.01 ? (dx / dist) * flat.x + (dz / dist) * flat.z : 1;
    if (dot < def.arcCos) continue;
    const target = new THREE.Vector3(e.position.x, e.position.y, e.position.z);
    if (world.segmentBlocked(origin, target)) continue;
    const score = dist - dot * 0.4;
    if (!best || score < best.score) best = { e, dist, score };
  }
  if (!best) return { enemy: null, part: null, killed: false, melee: true };
  const res = enemies.applyDamage(best.e, def.damage.body, 'body', best.e.position.clone(), { direction: fwd });
  const killed = !!(res && (res.killed || res === true));
  impacts.spawn(best.e.position.clone(), { kind: 'flesh', count: 10, speed: 2.2, life: 0.45 });
  if (typeof audio.meleeHit === 'function') audio.meleeHit('flesh');
  audio.hitMarker(killed, false);
  hud.hitmarker(killed, false, 'melee');
  syncHud();
  return { enemy: best.e, part: 'body', killed, melee: true };
}

function fireWeapon({ exact = false } = {}) {
  if (state !== 'playing' || !player.alive || player.switching > 0) return null;
  const def = activeDef();
  const st = activeGun();
  if (!def.melee) {
    if (st.reloading) return null;
    if (player.fireCooldown > 0) return null;
    if (st.clip <= 0) {
      audio.dryFire(); player.fireCooldown = 0.26;
      hud.hint('弹匣已空 — 按 R 装填', 1500);
      return null;
    }
    st.clip -= 1; player.shots += 1; player.fireCooldown = def.fireCooldown;
  } else {
    if (player.fireCooldown > 0) return null;
    player.fireCooldown = def.fireCooldown;
    player.meleeCombo = (player.meleeCombo + 1) % 2;
  }

  weapon.fire();
  if (def.melee) {
    if (typeof audio.meleeSwing === 'function') audio.meleeSwing();
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    player.recoilYaw += (Math.random() - 0.5) * 0.012;
    player.recoilPitch += 0.004;
    return resolveMeleeHit(def, fwd);
  }

  if (def.type === 'pistol') {
    if (typeof audio.pistolShot === 'function') audio.pistolShot(); else audio.shot();
  } else audio.shot();
  if (typeof enemies.alert === 'function') enemies.alert(player.position, 62);
  flashFx = Math.max(flashFx, def.type === 'rifle' ? 0.32 : 0.2);

  const planarSpeed = Math.hypot(player.velocity.x, player.velocity.z);
  const speedFactor = Math.min(1, planarSpeed / 5.2);
  const spread = (player.ads ? def.spreadAds : def.spreadHip) + speedFactor * def.spreadMove + (player.crouch ? -0.0015 : 0);
  const dir = makeShotDirection(Math.max(0.0005, spread), exact);
  const origin = camera.position.clone();
  const maxDist = def.range;
  const eHit = enemies.raycast(origin, dir, maxDist);
  const wHit = world.raycast(origin, dir, maxDist);
  const useEnemy = eHit && (!wHit || eHit.distance < wHit.distance - 0.02);
  let end = origin.clone().addScaledVector(dir, 80);
  const muzzle = new THREE.Vector3();
  weapon.getMuzzleWorldPosition(muzzle);

  if (useEnemy) {
    end.copy(eHit.point);
    player.hits += 1;
    if (eHit.part === 'head') player.headshots += 1;
    let factor = 1;
    if (def.falloffEnd > def.falloffStart) factor = 1 - (1 - def.minFactor) * clampNum((eHit.distance - def.falloffStart) / (def.falloffEnd - def.falloffStart), 0, 1);
    const dmg = Math.max(1, Math.round((def.damage[eHit.part] || def.damage.body) * factor));
    const result = enemies.applyDamage(eHit.enemy, dmg, eHit.part, eHit.point, { direction: dir });
    const killed = !!(result && (result.killed || result === true));
    impacts.spawn(eHit.point, { kind: 'flesh', count: 7, speed: 1.8, life: 0.42 });
    audio.impact('flesh');
    audio.hitMarker(killed, eHit.part === 'head');
    hud.hitmarker(killed, eHit.part === 'head', 'gun');
  } else if (wHit) {
    end.copy(wHit.point);
    const kind = /tank|metal|bell|rail|pipe/i.test(wHit.tag || '') ? 'metal' : 'dirt';
    impacts.spawn(end, { kind, count: 8, speed: 1.8 });
    audio.impact(kind);
  } else {
    end = origin.clone().addScaledVector(dir, 90);
  }
  tracers.spawn(muzzle, end, { life: 0.075, color: 0xffe4a6, opacity: 0.9 });
  player.recoilPitch += def.recoilPitch + Math.random() * 0.0035;
  player.recoilYaw += (Math.random() - 0.5) * def.recoilYaw;
  player.shake = Math.max(player.shake, def.type === 'pistol' ? 0.2 : 0.24);

  if (!def.melee && st.clip === 0) hud.hint('弹匣已空 — 按 R 装填', 2100);
  syncHud();
  return { enemy: useEnemy ? eHit.enemy : null, part: useEnemy ? eHit.part : null, killed: useEnemy ? !eHit.enemy.alive : false };
}

function damagePlayer(amount, enemy) {
  if (state !== 'playing' || !player.alive || debugInvulnerable) return;
  player.health = Math.max(0, player.health - amount);
  player.lastDamage = time;
  player.shake = Math.min(1, player.shake + 0.55 + amount * 0.035);
  player.recoilPitch += (Math.random() - 0.5) * 0.013;
  player.recoilYaw += (Math.random() - 0.5) * 0.018;
  damageFx = Math.min(1, damageFx + 0.3 + amount / 15);
  audio.playerHit();
  hud.damageFlash(Math.min(1, 0.35 + amount / 13));
  if (player.health <= 0) killPlayer();
  syncHud();
}

// ---------------------------------------------------------------- resupply
function nearestSupply() {
  let best = null;
  for (let i = 0; i < supplyPoints.length; i++) {
    const s = supplyPoints[i];
    const d = Math.hypot(player.position.x - s.x, player.position.z - s.z);
    if (d <= (s.radius || SUPPLY_RADIUS) && (!best || d < best.d)) best = { s, i, d };
  }
  return best;
}

function syncPrompt() {
  if (state !== 'playing' || !player.alive) { hud.updatePrompt(null); return; }
  const near = nearestSupply();
  if (!near) { hud.updatePrompt(null); return; }
  const cd = mission.supplyCooldown[near.i] || 0;
  if (cd > 0) {
    hud.updatePrompt({ visible: true, key: 'E', title: '补给冷却中', subtitle: `${near.s.label || 'CACHE'} · ${Math.ceil(cd)}S`, ready: false, progress: 1 - cd / SUPPLY_COOLDOWN });
  } else {
    hud.updatePrompt({ visible: true, key: 'E', title: '补充弹药与绷带', subtitle: `${near.s.label || 'CACHE'} · ${near.d.toFixed(1)}M · +25 HP`, ready: true, progress: 1 });
  }
}

function useSupply() {
  if (state !== 'playing' || !player.alive) return false;
  const near = nearestSupply();
  if (!near) return false;
  const cd = mission.supplyCooldown[near.i] || 0;
  if (cd > 0) { hud.hint(`补给冷却中 · ${Math.ceil(cd)}S`, 1300); return false; }
  player.slots.rifle.clip = WEAPON_DEFS[1].clipSize;
  player.slots.rifle.reserve = WEAPON_DEFS[1].reserveMax;
  player.slots.pistol.clip = WEAPON_DEFS[2].clipSize;
  player.slots.pistol.reserve = WEAPON_DEFS[2].reserveMax;
  player.slots.rifle.reloading = false; player.slots.pistol.reloading = false;
  player.bandages = player.maxBandages;
  player.health = Math.min(player.maxHealth, player.health + 25);
  mission.supplyCooldown[near.i] = SUPPLY_COOLDOWN;
  mission.resupplyUses += 1;
  weapon.finishReload();
  if (typeof audio.resupply === 'function') audio.resupply();
  hud.hint('补给完成 — 弹药与绷带已补满 · +25 HP', 1900);
  syncHud();
  return true;
}

// ---------------------------------------------------------------- enemy callbacks
function spawnAt(pt, opts) {
  if (!pt) return null;
  return enemies.spawn({ x: pt.x, z: pt.z }, opts || {});
}

function spawnWave(chapterIndex, waveIndex) {
  const sp = world.spawnPoints || {};
  let pts = null, names = null;
  if (chapterIndex === 1) { pts = sp.marketWaves?.[waveIndex]; names = ['RIFLEMAN', 'SCOUT', 'GRENADIER']; }
  else if (chapterIndex === 3) { pts = sp.ridgeWaves?.[waveIndex]; names = ['RIFLEMAN', 'GRENADIER', 'SCOUT']; }
  else if (chapterIndex === 4) { pts = sp.towerWave; names = ['GRENADIER', 'RIFLEMAN', 'SCOUT', 'GRENADIER']; }
  if (!pts) return;
  const zid = mission.activeZone;
  const zone = zid ? zones[zid] : null;
  const slots = zone ? [
    { x: zone.x - 1.7, z: zone.z + 1.0 }, { x: zone.x + 1.8, z: zone.z + 0.7 },
    { x: zone.x - 0.4, z: zone.z - 1.2 }, { x: zone.x + 0.6, z: zone.z - 2.0 },
  ] : [];
  pts.forEach((p, i) => spawnAt(p, { role: 'hold', name: names[i % names.length], advanceTo: slots[i % slots.length] || null }));
}

function beginHold(zoneId) {
  mission.stage = 'hold';
  mission.capture = 100;
  mission.waveIndex = 0;
  mission.holdTime = mission.holdTotal;
  mission.activeZone = zoneId;
  world.setActiveZone(zoneId, 'hold');
  audio.radio();
  const isTower = zoneId === 'tower';
  hud.notify(isTower ? 'NAVE SECURED' : 'ZONE SECURED', isTower ? 'HOLD THE ALTAR — RELIEF IS CLOSE' : 'COUNTER-ATTACK INBOUND — HOLD THE ZONE', 'success', 2900);
  updateMusicIntensity();
  syncHud();
}

function spawnChapter(index) {
  const sp = world.spawnPoints || {};
  const def = CHAPTERS[index];
  // Relief / phase change: stragglers left outside the zone are withdrawn silently.
  if (typeof enemies.remove === 'function') {
    for (const e of enemies.list) if (e.alive) enemies.remove(e);
  }
  mission.chapter = index;
  mission.chapterKills = 0;
  mission.stage = 'clear';
  mission.capture = 0;
  mission.waveIndex = 0;
  mission.activeZone = null;
  mission.contested = false;
  mission.inZone = false;
  mission.quota = def.quota;
  mission.captureTime = def.captureTime || 16;
  mission.holdTotal = def.holdTime || 24;
  mission.holdTime = mission.holdTotal;
  world.setActiveZone(null);

  if (index === 0) {
    const names = ['RIFLEMAN', 'RIFLEMAN', 'SCOUT', 'GRENADIER', 'SCOUT', 'RIFLEMAN'];
    (sp.village || []).forEach((p, i) => spawnAt(p, { role: 'village', name: names[i % names.length], advanceTo: null }));
  } else if (index === 1) {
    mission.stage = 'capture'; mission.activeZone = 'market';
    world.setActiveZone('market', 'capture');
    const names = ['RIFLEMAN', 'SCOUT', 'RIFLEMAN', 'GRENADIER'];
    (sp.marketDefenders || []).forEach((p, i) => spawnAt(p, { role: 'market', name: names[i % names.length], advanceTo: null }));
  } else if (index === 2) {
    const names = ['RIFLEMAN', 'GRENADIER', 'SCOUT', 'RIFLEMAN', 'SCOUT', 'GRENADIER'];
    (sp.street || []).forEach((p, i) => spawnAt(p, { role: 'street', name: names[i % names.length], advanceTo: null }));
  } else if (index === 3) {
    mission.stage = 'capture'; mission.activeZone = 'ridge';
    world.setActiveZone('ridge', 'capture');
    const names = ['SCOUT', 'RIDGE GUARD', 'GRENADIER'];
    (sp.ridgeDefenders || []).forEach((p, i) => spawnAt(p, { role: 'ridge', name: names[i % names.length], advanceTo: null }));
  } else if (index === 4) {
    mission.stage = 'boss'; mission.activeZone = 'tower';
    world.setActiveZone('tower', 'boss');
    const names = ['GRENADIER', 'SCOUT', 'GRENADIER', 'RIFLEMAN'];
    (sp.towerElites || []).forEach((p, i) => spawnAt(p, { role: 'elite', name: names[i % names.length], advanceTo: null }));
    if (sp.towerBoss) spawnAt(sp.towerBoss, { role: 'boss', name: 'WARDEN', advanceTo: null, hp: 420 });
  }
}

function advanceChapter() {
  if (state !== 'playing') return;
  if (mission.chapter >= 4) { endVictory(); return; }
  spawnChapter(mission.chapter + 1);
  const def = CHAPTERS[mission.chapter];
  audio.radio();
  hud.notify(def.title, def.introSub || def.subtitle, 'info', 3000);
  updateMusicIntensity();
  syncHud();
}

function handleEnemyKilled(enemy, info = {}) {
  if (state !== 'playing') return;
  const part = info.part || 'body';
  const isBoss = !!(enemy && (enemy.isBoss || /WARDEN/i.test(enemy.name || '')));
  const def = activeDef();
  const points = isBoss ? 500 : part === 'head' ? 150 : 100;
  player.kills += 1; player.score += points; mission.kills += 1; mission.chapterKills += 1;
  const dist = Math.round(camera.position.distanceTo(enemy.position));
  const title = isBoss ? 'WARDEN NEUTRALIZED' : part === 'head' ? 'HEADSHOT · ENEMY NEUTRALIZED' : 'ENEMY NEUTRALIZED';
  hud.report(title, `${def.name} · ${dist} M · +${points} REQ`, 'kill');
  if (isBoss) { audio.radio(); if (typeof audio.bossAlert === 'function') audio.bossAlert(); }
  syncHud();
}

function handleEnemyFired(evt) {
  if (!evt) return;
  const { from, to, hit, blocked } = evt;
  if (from && to) tracers.spawn(from, to, { life: 0.13, color: 0xffb568, opacity: 0.72 });
  if (to && (blocked || (!hit && to.y < 0.35))) impacts.spawn(to, { kind: 'dirt', count: 5, speed: 1.1, life: 0.38 });
  if (blocked && to) audio.impact('dirt');
}

// ---------------------------------------------------------------- mission logic
function updateMission(dt) {
  mission.elapsed += dt;
  for (let i = 0; i < mission.supplyCooldown.length; i++) mission.supplyCooldown[i] = Math.max(0, mission.supplyCooldown[i] - dt);
  const ch = mission.chapter;
  const def = CHAPTERS[ch];
  const zid = mission.activeZone;
  const zone = zid ? zones[zid] : null;
  if (zone) {
    const d = Math.hypot(player.position.x - zone.x, player.position.z - zone.z);
    mission.inZone = d <= zone.radius;
    mission.contested = enemies.aliveInZone(zone) > 0;
  } else {
    mission.inZone = false; mission.contested = false;
  }

  if (ch === 0 || ch === 2) {
    if (mission.chapterKills >= def.quota && enemies.aliveCount === 0) advanceChapter();
    return;
  }
  if (ch === 1 || ch === 3) {
    if (mission.stage === 'capture') {
      if (mission.inZone && !mission.contested && enemies.aliveCount >= 0) {
        // Capture cannot finish while a defender is still inside the ring.
        mission.capture = Math.min(100, mission.capture + (100 / mission.captureTime) * dt);
        if (mission.capture >= 100) beginHold(zid);
      }
    } else if (mission.stage === 'hold') {
      const elapsed = mission.holdTotal - mission.holdTime;
      const times = def.waveTimes || [];
      while (mission.waveIndex < times.length && elapsed >= times[mission.waveIndex]) {
        spawnWave(ch, mission.waveIndex);
        mission.waveIndex += 1;
      }
      if (mission.inZone && !mission.contested) mission.holdTime = Math.max(0, mission.holdTime - dt);
      if (mission.holdTime <= 0) advanceChapter();
    }
    return;
  }
  if (ch === 4) {
    if (mission.stage === 'boss') {
      if (!bossAlive()) {
        mission.stage = 'capture';
        mission.capture = 0;
        world.setActiveZone('tower', 'capture');
        hud.notify('WARDEN DOWN', 'THE ALTAR IS OPEN — SECURE THE NAVE', 'success', 2700);
        updateMusicIntensity();
        syncHud();
      }
    } else if (mission.stage === 'capture') {
      if (mission.inZone && !mission.contested && !bossAlive()) {
        mission.capture = Math.min(100, mission.capture + (100 / mission.captureTime) * dt);
        if (mission.capture >= 100) beginHold('tower');
      }
    } else if (mission.stage === 'hold') {
      const elapsed = mission.holdTotal - mission.holdTime;
      const times = def.waveTimes || [];
      while (mission.waveIndex < times.length && elapsed >= times[mission.waveIndex]) {
        spawnWave(4, mission.waveIndex);
        mission.waveIndex += 1;
      }
      if (mission.inZone && !mission.contested) mission.holdTime = Math.max(0, mission.holdTime - dt);
      if (mission.holdTime <= 0) endVictory();
    }
  }
}

function updateMusicIntensity() {
  if (!audio || typeof audio.setMusicIntensity !== 'function') return;
  let level = 0;
  if (state === 'playing') {
    const inFinal = mission.chapter === 4 && (mission.stage === 'boss' || mission.stage === 'hold');
    if (inFinal) level = 2;
    else if (mission.contested || mission.stage === 'hold' || enemies.list.some((e) => e.alive && camera.position.distanceTo(e.position) < 34)) level = 1;
    else level = 0;
  }
  if (level !== musicIntensity) {
    musicIntensity = level;
    audio.setMusicIntensity(level);
  }
}

// ---------------------------------------------------------------- HUD builders
function buildHudMission() {
  const def = CHAPTERS[mission.chapter];
  const zid = mission.activeZone;
  const zl = zid ? ZONE_LABELS[zid] : null;
  const bossUp = bossAlive();
  const objectives = CHAPTERS.map((c, i) => {
    const st = i < mission.chapter ? 'done' : i > mission.chapter ? 'pending' : 'active';
    let status = 'PENDING';
    if (st === 'done') status = 'COMPLETE';
    else if (st === 'active') {
      if (i === 0 || i === 2) status = `${Math.min(mission.chapterKills, def.quota)} / ${def.quota} HOSTILES`;
      else if (i === 1 || i === 3) status = mission.stage === 'capture' ? `CONTROL · ${Math.round(mission.capture)}%` : `HOLD · ${Math.max(0, Math.ceil(mission.holdTime))}S`;
      else if (i === 4) status = mission.stage === 'boss' ? 'KILL THE WARDEN' : mission.stage === 'capture' ? `CONTROL · ${Math.round(mission.capture)}%` : `HOLD · ${Math.max(0, Math.ceil(mission.holdTime))}S`;
    }
    return { text: c.row, state: st, status };
  });
  let bar = null;
  if (!zid) {
    bar = {
      mode: 'hunt', kicker: 'OBJECTIVE // ' + (mission.chapter === 0 ? 'LOWER VILLAGE' : 'OUTER LINE'), label: def.title,
      state: 'active', stateText: 'HOSTILES REMAINING', valueText: String(enemies.aliveCount),
      sub: mission.chapter === 0 ? 'MOVE STREET TO STREET — CHECK THE SIDE ALLEYS' : 'PUSH UP THE MAIN STREET — USE THE WRECK FOR COVER',
      progress: Math.min(1, mission.chapterKills / Math.max(1, def.quota)),
    };
  } else if (mission.stage === 'boss') {
    bar = {
      mode: 'boss', kicker: 'OBJECTIVE // ' + zl.name, label: 'KILL THE WARDEN', state: 'boss',
      stateText: bossUp ? 'WARDEN HOLDS THE ALTAR' : 'ALTAR OPEN — CLOSE IN', valueText: bossUp ? 'WARDEN' : 'OPEN',
      sub: bossUp ? 'AIM FOR THE HEAD — WATCH THE BURSTS' : 'ENTER THE ZONE — SECURE THE NAVE', progress: bossUp ? 0 : 1,
    };
  } else if (mission.stage === 'capture') {
    bar = {
      mode: 'capture', kicker: 'OBJECTIVE // ' + zl.name, label: def.capLabel,
      state: mission.contested ? 'contested' : !mission.inZone ? 'outzone' : 'active',
      stateText: mission.contested ? 'CONTESTED — CLEAR THE ZONE' : !mission.inZone ? 'RETURN TO THE ' + zl.short : 'HOLDING THE ' + zl.short,
      valueText: Math.round(mission.capture) + '%',
      sub: mission.contested ? 'HOSTILES IN ZONE — CLEAR THEM NOW' : !mission.inZone ? 'ENTER THE MARKED ZONE TO CAPTURE' : 'HOLD THE ZONE — CLEARING THE ' + zl.short,
      progress: Math.min(1, mission.capture / 100),
    };
  } else {
    const remain = Math.max(0, mission.holdTime);
    const waves = def.waveTimes ? def.waveTimes.length : 0;
    bar = {
      mode: 'hold', kicker: 'OBJECTIVE // ' + zl.name, label: def.holdLabel,
      state: mission.contested ? 'contested' : !mission.inZone ? 'outzone' : 'hold',
      stateText: mission.contested ? 'CONTESTED — CLEAR THE ZONE' : !mission.inZone ? 'RETURN TO THE ' + zl.short : 'HOLDING THE ' + zl.short,
      valueText: Math.ceil(remain) + 'S',
      sub: mission.contested ? 'HOSTILES IN ZONE — CLEAR THEM NOW' : !mission.inZone ? 'ZONE UNHELD — RETURN TO DEFEND IT' : (mission.waveIndex >= waves ? 'LAST WAVE — HOLD UNTIL RELIEF' : 'COUNTER-ATTACK INBOUND — HOLD THE ZONE'),
      progress: Math.min(1, Math.max(0, 1 - remain / Math.max(1, mission.holdTotal))),
    };
  }
  return {
    stamp: `PHASE 0${mission.chapter + 1} / 05`, title: def.title, subtitle: def.subtitle,
    objectives, hostiles: enemies.aliveCount, kills: Math.min(mission.chapterKills, def.quota), quota: def.quota, bar,
  };
}

function getBossHud() {
  const b = enemies.list.find((e) => e.isBoss && e.alive);
  if (!b) return null;
  return { name: b.name || 'WARDEN', title: '钟楼守备官 · CLOCK TOWER WARDEN', hp: b.hp, maxHp: b.maxHp || 420, phase: 1 };
}

function syncHud() {
  if (!mission) return;
  const def = activeDef();
  const st = activeGun();
  const reloading = !def.melee && !!st.reloading;
  hud.updateVitals({ health: Math.round(player.health), maxHealth: player.maxHealth, bandages: player.bandages, maxBandages: player.maxBandages, pulse: player.alive ? Math.round(94 + Math.min(30, player.shake * 30) + (1 - player.health / 100) * 18) : 0 });
  hud.updateAmmo({ slot: def.slot, name: def.name, shortName: def.shortName, type: def.melee ? 'melee' : 'gun', clip: def.melee ? null : st.clip, clipSize: def.melee ? null : def.clipSize, reserve: def.melee ? null : st.reserve, reloading, reloadProgress: reloading ? Math.min(1, st.reloadT / st.reloadTime) : 0 });
  hud.updateLoadout({ active: player.activeSlot, slots: [
    { index: 1, shortName: 'M1', name: 'M1 GARAND', active: player.activeSlot === 1 },
    { index: 2, shortName: 'M1911', name: 'M1911', active: player.activeSlot === 2 },
    { index: 3, shortName: 'KUKRI', name: 'KUKRI', active: player.activeSlot === 3 },
  ] });
  hud.updateSquad({ playerHealth: Math.round(player.health) });
  hud.updateMission(buildHudMission());
  hud.updateBoss(getBossHud());
}

const _proj = new THREE.Vector3();
function worldToVirtual(v) {
  _proj.copy(v).project(camera);
  if (_proj.z < -1 || _proj.z > 1) return null;
  if (Math.abs(_proj.x) > 1.18 || Math.abs(_proj.y) > 1.22) return null;
  return { x: (_proj.x * 0.5 + 0.5) * VIRTUAL_W, y: (-_proj.y * 0.5 + 0.5) * VIRTUAL_H };
}

function updateWorldHud() {
  hud.updateCompass(bearingNow());
  const tags = [];
  if (state === 'playing' && player.alive) {
    for (const e of enemies.list) {
      if (!e.alive || e.isBoss) continue;
      const pos = (e.headPosition || e.position).clone();
      pos.y += 0.34;
      const dist = camera.position.distanceTo(e.position);
      if (dist > 64) continue;
      const p = worldToVirtual(pos);
      if (!p) continue;
      // Keep the kill-feed / mission-card / roster / boss-bar areas readable:
      // nameplates only live in the clear centre of the screen.
      if (p.x < 535 || p.x > 1385 || p.y < 220 || p.y > 760) continue;
      tags.push({ id: e.id, x: p.x, y: p.y, distance: Math.round(dist), hp: e.hp, maxHp: e.maxHp || 100, name: e.name || 'RIFLEMAN', state: e.state || 'ENGAGE' });
    }
    tags.sort((a, b) => a.distance - b.distance);
    const placed = [];
    for (const tag of tags) {
      let guard = 0;
      while (placed.some((p) => Math.abs(p.x - tag.x) < 178 && Math.abs(p.y - tag.y) < 58) && guard < 5) { tag.y -= 62; guard += 1; }
      placed.push(tag);
    }
  }
  hud.updateTags(tags);

  let marker = null;
  if (state === 'playing' && mission.activeZone && zones[mission.activeZone]) {
    const z = zones[mission.activeZone];
    const wp = worldToVirtual(new THREE.Vector3(z.x, 1.45, z.z));
    if (wp) {
      marker = { x: wp.x, y: wp.y, distance: Math.round(Math.hypot(player.position.x - z.x, player.position.z - z.z)), label: ZONE_LABELS[mission.activeZone].name, state: mission.contested ? 'contested' : 'active' };
    }
  }
  hud.updateWorldMarker(marker);
}

// ---------------------------------------------------------------- lifecycle
function requestPointerLock() {
  try {
    const p = canvas.requestPointerLock();
    if (p && typeof p.catch === 'function') p.catch(onLockError);
  } catch (err) { onLockError(); }
}

function restorePauseTip() {
  const tip = document.querySelector('#screen-pause .result-tip');
  if (tip && pauseTipHTML) { tip.innerHTML = pauseTipHTML; tip.classList.remove('is-warning'); }
  clearTimeout(pauseTipTimer);
}
function showPauseLockTip() {
  const tip = document.querySelector('#screen-pause .result-tip');
  if (!tip) return;
  if (!pauseTipHTML) pauseTipHTML = tip.innerHTML;
  tip.textContent = '鼠标锁定冷却中 — 请稍候再点一次“继续战斗”';
  tip.classList.add('is-warning');
  clearTimeout(pauseTipTimer);
  pauseTipTimer = setTimeout(() => { if (state === 'paused') restorePauseTip(); }, 2300);
}
function onLockError() {
  if (state === 'paused') { showPauseLockTip(); return; }
  if (state === 'playing') hud.hint('鼠标未锁定 — 点击画面重新捕获', 2000);
}

function resetRun(spawn = true) {
  clearInputs();
  resetPlayer();
  tracers.clear(); impacts.clear(); world.reset(); enemies.reset();
  mission = makeMission();
  world.setActiveZone(null);
  weapon.finishReload();
  weapon.setActive('rifle', { instant: true });
  weapon.setVisible(false);
  if (spawn) spawnChapter(0);
  damageFx = 0; flashFx = 0; musicIntensity = -1;
  postfx.setDamage(0); postfx.setFlash(0);
  applyCameraPose(0);
  syncHud();
  hud.updateTags([]); hud.updateWorldMarker(null); hud.updateBoss(null); hud.updatePrompt(null);
  updateMusicIntensity();
}

function startRunInternal() {
  resetRun(true);
  state = 'playing';
  weapon.setVisible(true);
  hud.setMode('playing');
  lockAcquired = false;
  if (typeof audio.setMusicEnabled === 'function') audio.setMusicEnabled(true);
  audio.setMusicDucked(false);
  const def = CHAPTERS[0];
  audio.radio();
  hud.notify(def.title, def.introSub || def.subtitle, 'info', 2900);
  updateMusicIntensity();
  syncHud();
  syncPrompt();
}

function handleDeploy() {
  audio.init(); audio.ui('deploy');
  startRunInternal();
  requestPointerLock();
}

function handleResume() {
  if (state !== 'paused') return;
  audio.init(); audio.ui('click');
  requestPointerLock(); // remain paused until pointerlockchange confirms
}

function handleRestart() {
  audio.init(); audio.ui('deploy');
  startRunInternal();
  requestPointerLock();
}

function pauseGame() {
  if (state !== 'playing') return;
  state = 'paused';
  clearInputs();
  lockAcquired = false;
  restorePauseTip();
  if (audio && typeof audio.setMusicDucked === 'function') audio.setMusicDucked(true);
  if (document.pointerLockElement === canvas) { try { document.exitPointerLock(); } catch (e) {} }
  hud.setMode('paused', { stats: collectStats() });
}

function collectStats() {
  const shots = Math.max(1, player.shots);
  const accuracy = Math.round((player.hits / shots) * 100);
  return { kills: player.kills, score: player.score, accuracy: `${Math.min(100, accuracy)}%`, elapsed: formatTime(mission.elapsed), headshots: player.headshots, shots: player.shots, hits: player.hits, resupplies: mission.resupplyUses };
}
function formatTime(sec) { const s = Math.max(0, Math.floor(sec)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }

function endVictory() {
  if (state !== 'playing') return;
  state = 'victory';
  mission.stage = 'complete';
  player.ads = false;
  world.setActiveZone(null);
  hud.updateTags([]); hud.updateWorldMarker(null); hud.updateBoss(null); hud.updatePrompt(null);
  weapon.setVisible(false);
  audio.victory();
  if (typeof audio.setMusicDucked === 'function') audio.setMusicDucked(true);
  if (document.pointerLockElement === canvas) { try { document.exitPointerLock(); } catch (e) {} }
  lockAcquired = false;
  hud.setMode('victory', { stats: collectStats() });
  syncHud();
}

function killPlayer() {
  if (state !== 'playing') return;
  state = 'dead';
  player.alive = false; player.ads = false; player.health = 0;
  world.setActiveZone(null);
  hud.updateTags([]); hud.updateWorldMarker(null); hud.updateBoss(null); hud.updatePrompt(null);
  weapon.setVisible(false);
  audio.death();
  if (typeof audio.setMusicDucked === 'function') audio.setMusicDucked(true);
  if (document.pointerLockElement === canvas) { try { document.exitPointerLock(); } catch (e) {} }
  lockAcquired = false;
  hud.setMode('dead', { stats: collectStats() });
  syncHud();
}

hud.bindHandlers({ onDeploy: handleDeploy, onResume: handleResume, onRestart: handleRestart });

// ---------------------------------------------------------------- input events
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('contextmenu', (e) => { if (state === 'playing') e.preventDefault(); });
canvas.addEventListener('click', () => {
  if (state === 'playing' && document.pointerLockElement !== canvas) requestPointerLock();
  else if (state === 'paused') handleResume();
});

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
    if (locked) {
    lockAcquired = true;
    lockAcquiredAt = performance.now();
    lastMouseEventAt = lockAcquiredAt;
    if (state === 'paused') {
      state = 'playing';
      weapon.setVisible(true);
      hud.setMode('playing');
      restorePauseTip();
      audio.setMusicDucked(false);
      updateMusicIntensity();
    }
  } else if (lockAcquired && state === 'playing') {
    lockAcquired = false;
    pauseGame();
  }
});
document.addEventListener('pointerlockerror', onLockError);

document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas || state !== 'playing') return;
  const now = performance.now();
  // Chrome can deliver a huge bogus delta when the pointer is first captured or after alt-tab.
  if (now - lockAcquiredAt < 140) return;
  const gap = now - lastMouseEventAt;
  lastMouseEventAt = now;
  const rawX = e.movementX || 0, rawY = e.movementY || 0;
  // After a stall/refocus, ignore a large warped delta but let deliberate small moves through.
  if (gap > 180 && (Math.abs(rawX) > 25 || Math.abs(rawY) > 25)) return;
  applyLookDelta(rawX, rawY);
});

document.addEventListener('mousedown', (e) => {
  if (state !== 'playing') return;
  if (document.pointerLockElement && e.target !== canvas) return;
  if (e.button === 0) {
    if (document.pointerLockElement === canvas) fireWeapon();
  } else if (e.button === 2) {
    const def = activeDef();
    if (!def.melee && !player.slots[def.type].reloading && !player.sprinting && player.switching <= 0) player.ads = true;
  }
});
document.addEventListener('mouseup', (e) => { if (e.button === 2) player.ads = false; });

window.addEventListener('keydown', (e) => {
  const c = e.code;
  const mod = e.ctrlKey || e.metaKey || e.altKey;
  if (c === 'KeyM' && !e.repeat && !mod) {
    const m = audio.toggleMute();
    hud.setMuted(m);
    if (state === 'playing') hud.hint(m ? '音频已静音' : '音频已开启', 1100);
    return;
  }
  if (state === 'paused' && c === 'Escape' && !mod) { handleResume(); e.preventDefault(); return; }
  if (state !== 'playing') return;
  if (c === 'KeyW' || c === 'KeyA' || c === 'KeyS' || c === 'KeyD' || c === 'ArrowUp' || c === 'ArrowDown' || c === 'ArrowLeft' || c === 'ArrowRight' || c === 'ShiftLeft' || c === 'ShiftRight') {
    if (c === 'KeyW' || c === 'KeyA' || c === 'KeyS' || c === 'KeyD') e.preventDefault();
    keys[c] = true;
    return;
  }
  if (mod) return;
  if (c === 'Space') {
    e.preventDefault();
    if (!e.repeat) tryJump();
    return;
  }
  if (e.repeat) return;
  if (c === 'KeyR') startReload();
  else if (c === 'KeyQ') useBandage();
  else if (c === 'KeyC') player.crouch = !player.crouch;
  else if (c === 'KeyE') useSupply();
  else if (c === 'Digit1' || c === 'Numpad1') selectSlot(1);
  else if (c === 'Digit2' || c === 'Numpad2') selectSlot(2);
  else if (c === 'Digit3' || c === 'Numpad3') selectSlot(3);
  else if (c === 'Escape' && document.pointerLockElement !== canvas) pauseGame();
});
window.addEventListener('keyup', (e) => { if (e.code in keys) keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k of Object.keys(keys)) keys[k] = false; if (player) player.ads = false; });
document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'playing') pauseGame(); });

function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(LOW_QUALITY ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(w, h, false);
  postfx.setSize(w, h, renderer.getPixelRatio());
}
window.addEventListener('resize', onResize);

// ---------------------------------------------------------------- update & render
function updatePostFx(dt) {
  damageFx *= Math.exp(-3.2 * dt);
  flashFx *= Math.exp(-10 * dt);
  const low = player.alive ? Math.max(0, (35 - player.health) / 35) * 0.32 : 0;
  postfx.setDamage(Math.min(1, damageFx + low));
  postfx.setFlash(flashFx);
}

function updateGame(dt) {
  updatePlayer(dt);
  enemies.update(dt, time);
  updateMission(dt);
  updateMusicIntensity();
  tracers.update(dt);
  impacts.update(dt);
  world.update(dt, time, player.position);

  hudTimer -= dt;
  if (hudTimer <= 0) { hudTimer = 0.085; syncHud(); }
  updateWorldHud();
  syncPrompt();
}

function updateIdle(dt) {
  if (state === 'menu') {
    player.eye.set(startPoint.x, 1.68, startPoint.z);
    player.yaw = Math.sin(time * 0.11) * 0.03;
    player.pitch = -0.035;
    player.fov = 61;
    player.recoilPitch = 0; player.recoilYaw = 0; player.shake = 0;
    weapon.setVisible(false);
    camera.position.copy(player.eye);
    camera.rotation.set(player.pitch, player.yaw, 0);
    if (Math.abs(camera.fov - 61) > 0.01) { camera.fov = 61; camera.updateProjectionMatrix(); }
    camera.updateMatrixWorld(true);
    world.update(dt, time, player.position);
  } else {
    world.update(dt * 0.35, time, player.position);
  }
  tracers.update(dt);
  impacts.update(dt);
}

let lastNow = performance.now();
let frameCount = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
  lastNow = now;
  frameCount += 1;
  time += dt;
  if (state === 'playing') updateGame(dt);
  else updateIdle(dt);
  updatePostFx(dt);
  postfx.render(dt, time);
}

// ---------------------------------------------------------------- boot
resetRun(false);
pauseTipHTML = (document.querySelector('#screen-pause .result-tip') || {}).innerHTML || '';
state = 'menu';
weapon.setVisible(false);
hud.setMode('menu');
hud.setMuted(false);
applyCameraPose(0);
camera.updateMatrixWorld(true);
postfx.setSize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
requestAnimationFrame(frame);

// ---------------------------------------------------------------- debug / QA API
if (DEBUG) {
  window.__TL = {
    get state() { return state; },
    get time() { return time; },
    get frameCount() { return frameCount; },
    get rendering() { return { lowQuality: LOW_QUALITY, autoLow: AUTO_LOW, qualityParam: QUALITY_PARAM, gpu: GPU_PROBE.name, msaa: LOW_QUALITY ? 0 : MSAA }; },
    get player() { return player; },
    get mission() { return mission; },
    get enemyList() { return enemies.list; },
    get audio() { return audio; },
    get worldInfo() { return { zones, start: startPoint, limits, spawnPoints: world.spawnPoints, supplyPoints, colliderCount: world.colliders.length }; },
    get stats() { return collectStats(); },
    start() {
      audio.init();
      startRunInternal();
      return true;
    },
    pause() { pauseGame(); },
    resume() { if (state === 'paused') { state = 'playing'; weapon.setVisible(true); hud.setMode('playing'); audio.setMusicDucked(false); updateMusicIntensity(); } },
    restart() { startRunInternal(); },
    fire(exact = false) { return fireWeapon({ exact: !!exact }); },
    reload() { startReload(); },
    heal() { useBandage(); },
    hurt(amount = 20) { damagePlayer(Math.max(0, Number(amount) || 0), null); return { health: player.health, state }; },
    setInvulnerable(v) { debugInvulnerable = !!v; },
    setAds(v) { player.ads = !!v; },
    keys,
    selectSlot(i) { return selectSlot(Number(i)); },
    jump() { return tryJump(); },
    useSupply() { return useSupply(); },
    simulateLook(dx, dy) { return applyLookDelta(dx, dy); },
    supplyNear(index = 0) {
      const s = supplyPoints[index];
      if (!s) return false;
      this.teleport(s.x, s.z + 1.4, 0, 0);
      return true;
    },
    approachEnemy(id = null) {
      const list = enemies.list.filter((e) => e.alive && !e.isBoss);
      const offsets = [[0, 1.8], [1.8, 0], [-1.8, 0], [0, -1.8], [1.3, 1.3], [-1.3, 1.3], [1.3, -1.3], [-1.3, -1.3]];
      for (const e of list) {
        if (id != null && e.id !== id) continue;
        for (const [ox, oz] of offsets) {
          const x = e.position.x + ox, z = e.position.z + oz;
          if (collisionAt(x, z)) continue;
          const eye = new THREE.Vector3(x, 1.68, z);
          if (world.segmentBlocked(eye, e.position)) continue;
          this.teleport(x, z);
          this.lookAt(e.position.x, e.position.y + 0.05, e.position.z);
          return e.id;
        }
      }
      return null;
    },
    teleport(x, z, yaw = player.yaw, pitch = player.pitch) {
      player.position.set(x, 0, z); player.velocity.set(0, 0, 0);
      player.yaw = yaw; player.pitch = pitch; player.eye.set(x, 1.68, z);
      applyCameraPose(0);
    },
    lookAt(x, y, z) {
      const dx = x - player.eye.x, dy = y - player.eye.y, dz = z - player.eye.z;
      player.yaw = Math.atan2(-dx, -dz);
      player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      player.recoilPitch = 0; player.recoilYaw = 0;
      applyCameraPose(0); camera.updateMatrixWorld(true);
    },
    aimAtEnemy(id = null, head = false) {
      const list = enemies.list.filter((e) => e.alive);
      if (!list.length) return false;
      const candidates = list.map((e) => {
        const p = (head && e.headPosition ? e.headPosition : e.position).clone();
        if (!head) p.y += 0.2;
        const dir = p.clone().sub(camera.position);
        const dist = dir.length(); dir.normalize();
        const wh = world.raycast(camera.position, dir, dist + 2);
        return { e, p, dist, clear: !wh || wh.distance > dist + 0.25 };
      });
      let pool = candidates.filter((c) => c.clear);
      if (!pool.length) pool = candidates;
      const pick = id == null ? pool.reduce((a, b) => a.dist < b.dist ? a : b) : pool.find((c) => c.e.id === id);
      if (!pick) return false;
      this.lookAt(pick.p.x, pick.p.y, pick.p.z);
      return true;
    },
    killAll() {
      const list = enemies.list.filter((e) => e.alive);
      for (const e of list) enemies.applyDamage(e, 99999, 'body', (e.position || camera.position).clone(), { direction: new THREE.Vector3(0, 0, -1) });
      return list.length;
    },
    killBoss() {
      const b = enemies.list.find((e) => e.alive && e.isBoss);
      if (!b) return false;
      enemies.applyDamage(b, 99999, 'body', b.position.clone(), { direction: new THREE.Vector3(0, 0, -1) });
      return true;
    },
    step(seconds = 0.1) {
      let left = Math.min(300, Math.max(0, Number(seconds) || 0));
      const dt = 1 / 30;
      while (left > 0.0001 && state === 'playing') {
        const d = Math.min(dt, left);
        time += d; updateGame(d); left -= d;
      }
      syncHud(); updateWorldHud(); syncPrompt(); updatePostFx(0.016);
      return state;
    },
    enemyInfo() { return enemies.list.map((e) => ({ id: e.id, name: e.name, alive: e.alive, hp: e.hp, state: e.state, isBoss: !!e.isBoss, x: e.position.x, z: e.position.z, dist: Math.round(camera.position.distanceTo(e.position)) })); },
    sync() { syncHud(); updateWorldHud(); syncPrompt(); },
  };
}
