// TRENCHLINE v0.1 — main game loop, player, shooting and mission logic.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { buildWorld } from './world.js';
import { createWeapon } from './weapon.js';
import { EnemyManager } from './enemies.js';
import { HUD } from './hud.js';
import { AudioEngine } from './audio.js';

const VIRTUAL_W = 1920;
const VIRTUAL_H = 1080;
const params = new URLSearchParams(location.search);
const DEBUG = params.has('debug');
const LOW_QUALITY = params.get('quality') === 'low';

const canvas = document.getElementById('game');
if (!canvas) throw new Error('TRENCHLINE: #game canvas is missing.');

// ------------------------------------------------------------------ renderer
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: !LOW_QUALITY,
  powerPreference: 'high-performance',
  stencil: false,
});
renderer.setPixelRatio(LOW_QUALITY ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
renderer.shadowMap.enabled = !LOW_QUALITY;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.04, 360);
camera.rotation.order = 'YXZ';
scene.add(camera);

// ------------------------------------------------------------------ modules
const world = buildWorld(scene, renderer, { lowQuality: LOW_QUALITY });
const weapon = createWeapon(camera, { lowQuality: LOW_QUALITY });
const hud = new HUD();
const audio = new AudioEngine();

const limits = world.limits || { minX: -7.15, maxX: 7.15, minZ: -61, maxZ: 31.5 };
const zone = world.zone || { x: 0, z: -45.5, radius: 6 };
const spawnPoints = world.spawnPoints || {
  initial: [{ x: -2, z: 4 }, { x: 3, z: -8 }, { x: -2, z: -17 }, { x: 3, z: -25 }],
  ridge: [{ x: 1, z: -42 }, { x: -3, z: -47 }],
  holdWaves: [
    [{ x: -5, z: -56 }, { x: 5, z: -56 }, { x: 0, z: -56 }],
    [{ x: -5, z: -56 }, { x: 5, z: -56 }, { x: 0, z: -56 }],
  ],
};

// ------------------------------------------------------------------ state
const player = {
  position: new THREE.Vector3(0, 0, 27.5),
  eye: new THREE.Vector3(0, 1.68, 27.5),
  velocity: new THREE.Vector3(),
  yaw: 0,
  pitch: -0.025,
  fov: 70,
  roll: 0,
  crouch: false,
  crouchBlend: 0,
  sprinting: false,
  ads: false,
  alive: true,
  health: 100,
  maxHealth: 100,
  bandages: 2,
  lastDamage: -99,
  bobT: 0,
  stepDist: 0,
  recoilPitch: 0,
  recoilYaw: 0,
  shake: 0,
  rollTarget: 0,
  reloading: false,
  reloadT: 0,
  reloadTime: 1.9,
  clip: 8,
  clipSize: 8,
  reserve: 48,
  fireCooldown: 0,
  bandageLock: 0,
  shots: 0,
  hits: 0,
  headshots: 0,
  kills: 0,
  score: 0,
  lookDX: 0,
  lookDY: 0,
};

let state = 'menu';
let time = 0;
let mission = makeMission(4);
let debugInvulnerable = false;
let hudTimer = 0;
let lockAcquired = false;
let lastHudHealth = -1;
let lastHudClip = -1;

function makeMission(clearTotal = 4) {
  return {
    phase: 'clear',
    kills: 0,
    clearKills: 0,
    clearTotal,
    capture: 0,
    captureTime: 18,
    holdTime: 30,
    holdTotal: 30,
    contested: false,
    inZone: false,
    waveIndex: 0,
    elapsed: 0,
  };
}

const keys = Object.create(null);

// ------------------------------------------------------------------ particles & tracers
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
  constructor(parent, count = 18) {
    this.items = [];
    for (let i = 0; i < count; i++) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xffdf9d, transparent: true, opacity: 0, depthWrite: false,
        blending: THREE.AdditiveBlending, toneMapped: false,
      });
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
  clear() {
    for (const it of this.items) { it.life = 0; it.line.visible = false; }
  }
}

class ImpactBursts {
  constructor(parent, count = 10) {
    this.tex = makeDotTexture();
    this.bursts = [];
    for (let i = 0; i < count; i++) {
      const n = 9;
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(n * 3);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({
        map: this.tex, color: 0xcdb58c, size: 0.11, transparent: true, opacity: 0,
        depthWrite: false, sizeAttenuation: true, toneMapped: false,
      });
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
  clear() {
    for (const b of this.bursts) { b.life = 0; b.points.visible = false; }
  }
}

const tracers = new TracerPool(scene, 20);
const impacts = new ImpactBursts(scene, 10);

// ------------------------------------------------------------------ enemies
const enemies = new EnemyManager({
  scene, colliders: world.colliders, zone, limits,
  getPlayer: () => ({
    position: player.position, eye: player.eye, velocity: player.velocity,
    crouch: player.crouchBlend > 0.55, sprinting: player.sprinting, ads: player.ads, alive: player.alive,
  }),
  audio,
  onEnemyKilled: handleEnemyKilled,
  onPlayerDamaged: (amount, enemy) => damagePlayer(amount, enemy),
  onEnemyFired: handleEnemyFired,
});

// ------------------------------------------------------------------ post-processing
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    time: { value: 0 },
    damage: { value: 0 },
    hitFlash: { value: 0 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */`
    varying vec2 vUv;
    uniform sampler2D tDiffuse;
    uniform float time;
    uniform float damage;
    uniform float hitFlash;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      vec2 dir = c * (0.0007 + r2 * 0.0028);
      vec3 col;
      col.r = texture2D(tDiffuse, vUv + dir).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - dir).b;
      // warm, slightly desaturated field photograph look
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(lum), col, 0.88);
      col = mix(col, col * vec3(1.065, 1.0, 0.90), 0.55);
      col = (col - 0.5) * 1.07 + 0.5;
      // animated film grain
      float n = hash(floor(vUv * vec2(1280.0, 720.0)) + vec2(fract(time * 12.3) * 17.0, fract(time * 7.7) * 31.0)) - 0.5;
      float flicker = (hash(vec2(floor(time * 24.0), 3.7)) - 0.5) * 0.012;
      col += n * (0.062 + damage * 0.02) + flicker;
      // vignette
      float vig = smoothstep(0.86, 0.28, length(c * vec2(1.15, 1.0)));
      col *= mix(0.68, 1.0, vig);
      // pain / hit feedback at the edges
      col = mix(col, vec3(0.55, 0.14, 0.09), clamp(damage * 0.42 * smoothstep(0.21, 0.72, length(c)), 0.0, 0.55));
      col += vec3(0.35, 0.24, 0.12) * hitFlash * 0.08;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }
  `,
};

let composer = null;
let bloomPass = null;
let gradePass = null;
if (!LOW_QUALITY) {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.16, 0.62, 0.86);
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  gradePass = new ShaderPass(GradeShader);
  composer.addPass(gradePass);
}

// ------------------------------------------------------------------ player helpers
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
  if (!collisionAt(nx, player.position.z)) player.position.x = nx;
  else player.velocity.x = 0;
  const nz = player.position.z + dz;
  if (!collisionAt(player.position.x, nz)) player.position.z = nz;
  else player.velocity.z = 0;
}

function currentBearing() {
  return ((THREE.MathUtils.radToDeg(-player.yaw) % 360) + 360) % 360;
}

function applyCameraPose(dt = 0, extraShake = true) {
  const sh = player.shake;
  const shakeX = extraShake ? Math.sin(time * 47.3) * 0.012 * sh : 0;
  const shakeY = extraShake ? Math.sin(time * 39.1 + 1.4) * 0.014 * sh : 0;
  camera.position.copy(player.eye);
  camera.rotation.set(
    player.pitch + player.recoilPitch + shakeX,
    player.yaw + player.recoilYaw + shakeY,
    player.roll + (extraShake ? Math.sin(time * 33.0) * 0.008 * sh : 0)
  );

  // FOV
  const targetFov = state === 'menu' ? 61 : (player.ads && !player.reloading ? 52 : 70);
  const k = dt > 0 ? 1 - Math.exp(-11 * dt) : 1;
  player.fov += (targetFov - player.fov) * k;
  if (Math.abs(camera.fov - player.fov) > 0.005) {
    camera.fov = player.fov;
    camera.updateProjectionMatrix();
  }
  camera.updateMatrixWorld(true);
}

function updatePlayer(dt) {
  player.fireCooldown = Math.max(0, player.fireCooldown - dt);
  player.bandageLock = Math.max(0, player.bandageLock - dt);

  // reload timer
  if (player.reloading) {
    player.reloadT += dt;
    if (player.reloadT >= player.reloadTime) finishReload();
  }

  const wantsForward = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  const wantsRight = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const movingInput = wantsForward !== 0 || wantsRight !== 0;
  player.sprinting = !!(keys.ShiftLeft || keys.ShiftRight) && wantsForward > 0 && !player.crouch && !player.reloading && !player.ads;
  const adsActive = player.ads && !player.reloading && !player.sprinting;
  const speed = player.crouch ? 2.25 : player.sprinting ? 5.85 : adsActive ? 2.55 : 4.15;

  const sy = Math.sin(player.yaw), cy = Math.cos(player.yaw);
  let dx = wantsRight * cy - wantsForward * sy;
  let dz = -wantsRight * sy - wantsForward * cy;
  const len = Math.hypot(dx, dz) || 1;
  dx = (dx / len) * speed;
  dz = (dz / len) * speed;
  const lerp = 1 - Math.exp(-(movingInput ? 12 : 9) * dt);
  player.velocity.x += ((movingInput ? dx : 0) - player.velocity.x) * lerp;
  player.velocity.z += ((movingInput ? dz : 0) - player.velocity.z) * lerp;
  if (movingInput) movePlayer(player.velocity.x * dt, player.velocity.z * dt);
  else { player.velocity.x *= Math.exp(-6 * dt); player.velocity.z *= Math.exp(-6 * dt); }

  // crouch blend
  player.crouchBlend += ((player.crouch ? 1 : 0) - player.crouchBlend) * (1 - Math.exp(-10 * dt));

  // head bob and footsteps
  const planarSpeed = Math.hypot(player.velocity.x, player.velocity.z);
  const rate = player.sprinting ? 12.5 : player.crouch ? 7.0 : 9.2;
  if (planarSpeed > 0.5) {
    player.bobT += dt * rate * (0.55 + planarSpeed / 4.4 * 0.5);
    player.stepDist += planarSpeed * dt;
    const stepLen = player.sprinting ? 2.65 : player.crouch ? 1.8 : 2.15;
    if (player.stepDist >= stepLen) {
      player.stepDist = 0;
      audio.footstep('stone', player.sprinting);
    }
  } else {
    player.bobT += dt * 1.25;
    player.stepDist = Math.min(player.stepDist, 1.0);
  }
  const bobK = Math.min(1, planarSpeed / 4.2) * (1 - player.ads * 0.55);
  const bobY = Math.sin(player.bobT * 2) * 0.022 * bobK;
  const bobX = Math.cos(player.bobT) * 0.018 * bobK;
  player.eye.set(player.position.x + bobX * 0.55, 1.68 - 0.55 * player.crouchBlend + bobY, player.position.z);

  // strafe roll
  const rightX = cy, rightZ = -sy;
  const strafeVel = player.velocity.x * rightX + player.velocity.z * rightZ;
  player.rollTarget = THREE.MathUtils.clamp(-strafeVel * 0.0065, -0.026, 0.026) + (player.crouch ? 0 : 0);
  player.roll += (player.rollTarget - player.roll) * (1 - Math.exp(-8 * dt));

  // recoil / shake settle
  player.recoilPitch *= Math.exp(-9.5 * dt);
  player.recoilYaw *= Math.exp(-10 * dt);
  player.shake *= Math.exp(-7 * dt);

  // health regeneration when out of fire
  if (player.alive && time - player.lastDamage > 6.5 && player.health < player.maxHealth) {
    player.health = Math.min(player.maxHealth, player.health + dt * 3.2);
  }

  applyCameraPose(dt);

  // weapon animation input
  weapon.update(dt, {
    time,
    speed: planarSpeed,
    ads: adsActive,
    lookDX: player.lookDX,
    lookDY: player.lookDY,
    reloading: player.reloading,
    reloadProgress: player.reloading ? Math.min(1, player.reloadT / player.reloadTime) : 0,
    sprinting: player.sprinting,
  });
  player.lookDX = 0;
  player.lookDY = 0;
}

// ------------------------------------------------------------------ weapon actions
function startReload() {
  if (state !== 'playing' || !player.alive || player.reloading) return;
  if (player.clip >= player.clipSize) return;
  if (player.reserve <= 0) {
    hud.hint('没有备用弹药', 1400);
    return;
  }
  player.reloading = true;
  player.reloadT = 0;
  player.ads = false;
  weapon.startReload(player.reloadTime);
  audio.reload(player.reloadTime);
  hud.hint('装填中 — 保持掩体', 1500);
  syncHud();
}

function finishReload() {
  const need = player.clipSize - player.clip;
  const take = Math.min(need, player.reserve);
  player.clip += take;
  player.reserve -= take;
  player.reloading = false;
  player.reloadT = 0;
  weapon.finishReload();
  syncHud();
}

function useBandage() {
  if (state !== 'playing' || !player.alive || player.bandageLock > 0) return;
  if (player.bandages <= 0) { hud.hint('绷带已用完', 1300); return; }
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
  // Sum of uniforms approximates a soft gaussian distribution inside the cone.
  const gx = (Math.random() + Math.random() + Math.random() - 1.5) * 1.3;
  const gy = (Math.random() + Math.random() + Math.random() - 1.5) * 1.3;
  return new THREE.Vector3(gx * spread, gy * spread, -1).normalize().applyQuaternion(camera.quaternion);
}

function fireWeapon({ exact = false } = {}) {
  if (state !== 'playing' || !player.alive) return null;
  if (player.reloading) return null;
  if (player.fireCooldown > 0) return null;
  if (player.clip <= 0) {
    audio.dryFire();
    player.fireCooldown = 0.28;
    hud.hint('弹仓已空 — 按 R 装填', 1500);
    return null;
  }
  player.clip -= 1;
  player.shots += 1;
  player.fireCooldown = 0.24;
  audio.shot();
  weapon.fire();
  if (typeof enemies.alert === 'function') enemies.alert(player.position, 55);

  const planarSpeed = Math.hypot(player.velocity.x, player.velocity.z);
  const speedFactor = Math.min(1, planarSpeed / 5.2);
  const spread = player.ads
    ? 0.0011 + speedFactor * 0.0018 + (player.crouch ? -0.0004 : 0)
    : 0.0055 + speedFactor * 0.0085 + (player.crouch ? -0.002 : 0);
  const dir = makeShotDirection(spread, exact);
  const origin = camera.position.clone();
  const maxDist = 150;

  const eHit = enemies.raycast(origin, dir, maxDist);
  const wHit = world.raycast(origin, dir, maxDist);
  const useEnemy = eHit && (!wHit || eHit.distance < wHit.distance - 0.02);
  let end = origin.clone().addScaledVector(dir, 70);
  const muzzle = new THREE.Vector3();
  weapon.getMuzzleWorldPosition(muzzle);
  if (useEnemy) {
    end.copy(eHit.point);
    player.hits += 1;
    if (eHit.part === 'head') player.headshots += 1;
    const result = enemies.applyDamage(eHit.enemy, eHit.damage, eHit.part, eHit.point, { direction: dir });
    const killed = !!(result && (result.killed || result === true));
    impacts.spawn(eHit.point, { kind: 'flesh', count: 7, speed: 1.8, life: 0.42 });
    audio.impact('flesh');
    audio.hitMarker(killed, eHit.part === 'head');
    hud.hitmarker(killed, eHit.part === 'head');
  } else if (wHit) {
    end.copy(wHit.point);
    const kind = /tank|metal|bell|rail|pipe/i.test(wHit.tag || '') ? 'metal' : 'dirt';
    impacts.spawn(end, { kind, count: 8, speed: 1.8 });
    audio.impact(kind);
    if (kind === 'metal') tracers.spawn(end, end.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2, 0.5 + Math.random(), (Math.random() - 0.5) * 1.2)), { life: 0.1, color: 0xffc56f });
  } else {
    end = origin.clone().addScaledVector(dir, 90);
  }
  tracers.spawn(muzzle, end, { life: 0.075, color: 0xffe4a6, opacity: 0.9 });

  // camera recoil (weapon module handles the gun kick)
  player.recoilPitch += (player.ads ? 0.0086 : 0.0135) + Math.random() * 0.0035;
  player.recoilYaw += (Math.random() - 0.5) * 0.008;
  player.shake = Math.max(player.shake, 0.24);

  if (player.clip === 0) hud.hint('弹仓已空 — 按 R 装填', 2200);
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
  audio.playerHit();
  hud.damageFlash(Math.min(1, 0.35 + amount / 13));
  if (gradePass) gradePass.uniforms.damage.value = Math.min(1.3, gradePass.uniforms.damage.value + 0.75 + amount / 30);
  if (player.health <= 0) killPlayer();
  syncHud();
}

// ------------------------------------------------------------------ mission events
function spawnEnemy(pt, opts) {
  if (!pt) return null;
  return enemies.spawn({ x: pt.x, z: pt.z }, opts);
}

function startClearPhase() {
  const names = ['RIFLEMAN', 'RIFLEMAN', 'SCOUT', 'RIFLEMAN'];
  spawnPoints.initial.forEach((pt, i) => spawnEnemy(pt, { role: 'clear', name: names[i % names.length], advanceTo: null }));
}

function advanceToRidge() {
  if (mission.phase !== 'clear') return;
  mission.phase = 'ridge';
  mission.capture = 0;
  world.setZoneActive(true, 'ridge');
  spawnPoints.ridge.forEach((pt, i) => spawnEnemy(pt, { role: 'ridge', name: i === 0 ? 'RIDGE GUARD' : 'SCOUT', advanceTo: null }));
  audio.radio();
  hud.notify('LOWER VILLAGE CLEARED', 'TAKE THE CHURCH RIDGE · HOLD THE ZONE', 'success', 3200);
  syncHud();
}

function startHoldPhase() {
  if (mission.phase === 'hold' || mission.phase === 'victory') return;
  mission.phase = 'hold';
  mission.holdTime = mission.holdTotal;
  mission.waveIndex = 0;
  mission.capture = 100;
  world.setZoneActive(true, 'hold');
  audio.radio();
  hud.notify('RIDGE SECURED', 'HOLD UNTIL RELIEF ARRIVES', 'success', 3000);
  syncHud();
}

function spawnHoldWave(index) {
  const wave = spawnPoints.holdWaves[index];
  if (!wave) return;
  const names = ['GRENADIER', 'RIFLEMAN', 'SCOUT'];
  const slots = [
    { x: -1.7, z: zone.z + 0.7 }, { x: 1.8, z: zone.z + 1.0 }, { x: -0.4, z: zone.z - 0.3 },
  ];
  wave.forEach((pt, i) => {
    const dest = slots[i % slots.length];
    spawnEnemy(pt, { role: 'hold', name: names[i % names.length], advanceTo: { x: dest.x, z: dest.z } });
  });
  mission.waveIndex = index + 1;
}

function handleEnemyKilled(enemy, info = {}) {
  if (state !== 'playing' && state !== 'victory') return;
  const part = info.part || 'body';
  const points = part === 'head' ? 150 : 100;
  player.kills += 1;
  player.score += points;
  player.hits += 0; // already counted on the shot
  mission.kills += 1;
  if (mission.phase === 'clear') mission.clearKills += 1;

  const dist = Math.round(camera.position.distanceTo(enemy.position));
  const title = part === 'head' ? 'HEADSHOT · ENEMY NEUTRALIZED' : 'ENEMY NEUTRALIZED';
  hud.report(title, `M1 GARAND · ${dist} M · +${points} REQ`, 'kill');

  if (mission.phase === 'clear' && mission.clearKills >= mission.clearTotal) advanceToRidge();
  syncHud();
}

function handleEnemyFired(evt) {
  if (!evt) return;
  const { from, to, hit, blocked } = evt;
  if (from && to) tracers.spawn(from, to, { life: 0.13, color: 0xffb568, opacity: 0.72 });
  if (to && (blocked || (!hit && to.y < 0.35))) {
    impacts.spawn(to, { kind: 'dirt', count: 5, speed: 1.1, life: 0.38 });
  }
  if (blocked && to) audio.impact('dirt');
}

function updateMission(dt) {
  mission.elapsed += dt;
  const dx = player.position.x - zone.x;
  const dz = player.position.z - zone.z;
  const distZone = Math.hypot(dx, dz);
  mission.inZone = distZone <= zone.radius;
  mission.contested = enemies.aliveInZone > 0;

  if (mission.phase === 'ridge') {
    if (mission.inZone && !mission.contested) {
      mission.capture += (100 / mission.captureTime) * dt;
      if (mission.capture >= 100) {
        mission.capture = 100;
        startHoldPhase();
      }
    }
  } else if (mission.phase === 'hold') {
    if (mission.inZone && !mission.contested) {
      mission.holdTime = Math.max(0, mission.holdTime - dt);
    }
    const elapsed = mission.holdTotal - mission.holdTime;
    // Two counter-attack waves: first after 5 s, second after 16 s.
    if (elapsed >= 5 && mission.waveIndex === 0) spawnHoldWave(0);
    if (elapsed >= 16 && mission.waveIndex === 1) spawnHoldWave(1);
    if (mission.holdTime <= 0) endVictory();
  }
}

function collectStats() {
  const shots = Math.max(1, player.shots);
  const accuracy = Math.round((player.hits / shots) * 100);
  return {
    kills: player.kills,
    score: player.score,
    accuracy: `${Math.min(100, accuracy)}%`,
    elapsed: formatTime(mission.elapsed),
    headshots: player.headshots,
    shots: player.shots,
    hits: player.hits,
  };
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function endVictory() {
  if (state !== 'playing') return;
  state = 'victory';
  mission.phase = 'victory';
  world.setZoneActive(false);
  player.ads = false;
  hud.updateTags([]);
  hud.updateWorldMarker(null);
  weapon.setVisible(false);
  audio.victory();
  if (document.pointerLockElement === canvas) {
    try { document.exitPointerLock(); } catch (e) {}
  }
  lockAcquired = false;
  hud.setMode('victory', { stats: collectStats() });
  syncHud();
}

function killPlayer() {
  if (state !== 'playing') return;
  state = 'dead';
  player.alive = false;
  player.ads = false;
  player.health = 0;
  world.setZoneActive(false);
  hud.updateTags([]);
  hud.updateWorldMarker(null);
  weapon.setVisible(false);
  audio.death();
  if (document.pointerLockElement === canvas) {
    try { document.exitPointerLock(); } catch (e) {}
  }
  lockAcquired = false;
  hud.setMode('dead', { stats: collectStats() });
  syncHud();
}

// ------------------------------------------------------------------ HUD sync
function syncHud() {
  if (!mission) return;
  hud.updateVitals({ health: Math.round(player.health), maxHealth: player.maxHealth, bandages: player.bandages, pulse: player.alive ? Math.round(94 + Math.min(30, player.shake * 30) + (1 - player.health / 100) * 18) : 0 });
  hud.updateAmmo({ clip: player.clip, clipSize: player.clipSize, reserve: player.reserve, reloading: player.reloading, reloadProgress: player.reloading ? Math.min(1, player.reloadT / player.reloadTime) : 0 });
  hud.updateSquad({ playerHealth: Math.round(player.health) });
  hud.updateMission({
    phase: mission.phase,
    killed: Math.min(mission.kills, mission.clearTotal), // village quota shown in the mission strip; total kills live in stats
    clearTotal: mission.clearTotal,
    capture: Math.min(100, mission.capture),
    holdTime: Math.max(0, mission.holdTime),
    holdTotal: mission.holdTotal,
    contested: mission.contested,
    inZone: mission.inZone,
    aliveHostiles: enemies.aliveCount,
    wave: mission.waveIndex,
    elapsed: mission.elapsed,
  });
  lastHudHealth = player.health;
  lastHudClip = player.clip;
}

const _proj = new THREE.Vector3();
function worldToVirtual(v) {
  _proj.copy(v).project(camera);
  if (_proj.z < -1 || _proj.z > 1) return null;
  if (Math.abs(_proj.x) > 1.18 || Math.abs(_proj.y) > 1.22) return null;
  return { x: (_proj.x * 0.5 + 0.5) * VIRTUAL_W, y: (-_proj.y * 0.5 + 0.5) * VIRTUAL_H };
}

function updateWorldHud() {
  hud.updateCompass(currentBearing());

  // enemy tags
  const tags = [];
  if (state === 'playing' && player.alive) {
    for (const e of enemies.list) {
      if (!e.alive) continue;
      const pos = (e.headPosition || e.position).clone();
      pos.y += 0.34;
      const dist = camera.position.distanceTo(e.position);
      if (dist > 60) continue;
      const p = worldToVirtual(pos);
      if (!p) continue;
      tags.push({ id: e.id, x: p.x, y: p.y, distance: Math.round(dist), hp: e.hp, maxHp: e.maxHp || 100, name: e.name || 'RIFLEMAN', state: e.state || 'ALERT' });
    }
    tags.sort((a, b) => a.distance - b.distance);
    // Keep clustered nameplates readable: nudge overlapping tags upward.
    const placed = [];
    for (const tag of tags) {
      let guard = 0;
      while (placed.some((p) => Math.abs(p.x - tag.x) < 178 && Math.abs(p.y - tag.y) < 58) && guard < 5) {
        tag.y -= 62;
        guard += 1;
      }
      placed.push(tag);
    }
  }
  hud.updateTags(tags);

  // capture-zone world marker
  let marker = null;
  if (state === 'playing' && (mission.phase === 'ridge' || mission.phase === 'hold')) {
    const wp = worldToVirtual(new THREE.Vector3(zone.x, 1.45, zone.z));
    if (wp) {
      marker = {
        x: wp.x, y: wp.y,
        distance: Math.round(Math.hypot(player.position.x - zone.x, player.position.z - zone.z)),
        label: mission.phase === 'ridge' ? 'CHURCH RIDGE' : 'HOLD ZONE',
        state: mission.contested ? 'contested' : 'active',
      };
    }
  }
  hud.updateWorldMarker(marker);
}

// ------------------------------------------------------------------ lifecycle
function clearInputs() {
  for (const k of Object.keys(keys)) keys[k] = false;
  player.ads = false;
}

function resetRun(spawn = true) {
  clearInputs();
  player.position.set(0, 0, 27.5);
  player.eye.set(0, 1.68, 27.5);
  player.velocity.set(0, 0, 0);
  player.yaw = 0.0;
  player.pitch = -0.03;
  player.fov = 70;
  player.roll = 0;
  player.rollTarget = 0;
  player.crouch = false;
  player.crouchBlend = 0;
  player.sprinting = false;
  player.ads = false;
  player.alive = true;
  player.health = 100;
  player.maxHealth = 100;
  player.bandages = 2;
  player.lastDamage = -99;
  player.bobT = 0;
  player.stepDist = 0;
  player.recoilPitch = 0;
  player.recoilYaw = 0;
  player.shake = 0;
  player.reloading = false;
  player.reloadT = 0;
  player.reloadTime = 1.9;
  player.clip = 8;
  player.clipSize = 8;
  player.reserve = 48;
  player.fireCooldown = 0;
  player.bandageLock = 0;
  player.shots = 0;
  player.hits = 0;
  player.headshots = 0;
  player.kills = 0;
  player.score = 0;
  player.lookDX = 0;
  player.lookDY = 0;
  mission = makeMission(spawnPoints.initial.length);
  enemies.reset();
  tracers.clear();
  impacts.clear();
  world.reset();
  world.setZoneActive(false);
  if (gradePass) { gradePass.uniforms.damage.value = 0; gradePass.uniforms.hitFlash.value = 0; }
  if (spawn) startClearPhase();
  applyCameraPose(0);
  syncHud();
  hud.updateTags([]);
  hud.updateWorldMarker(null);
}

function requestPointerLock() {
  try {
    const p = canvas.requestPointerLock();
    if (p && typeof p.catch === 'function') p.catch(onLockError);
  } catch (err) {
    onLockError();
  }
}

let pauseTipHTML = '';
let pauseTipTimer = 0;
function restorePauseTip() {
  const tip = document.querySelector('#screen-pause .result-tip');
  if (tip && pauseTipHTML) {
    tip.innerHTML = pauseTipHTML;
    tip.classList.remove('is-warning');
  }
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
  // Chrome briefly refuses pointer lock after Esc. Stay paused and keep the
  // overlay up so the next click can retry; only pointerlockchange unlocks play.
  if (state === 'paused') { showPauseLockTip(); return; }
  if (state === 'playing') hud.hint('鼠标未锁定 — 点击画面重新捕获', 2000);
}

function handleDeploy() {
  audio.init();
  audio.ui('deploy');
  resetRun(true);
  state = 'playing';
  weapon.setVisible(true);
  hud.setMode('playing');
  lockAcquired = false;
  requestPointerLock();
  hud.notify('OPERATION IRONVEIL', 'CLEAR THE LOWER VILLAGE · KEEP MOVING', 'info', 2800);
}

function handleResume() {
  if (state !== 'paused') return;
  audio.init();
  audio.ui('click');
  // Do not leave the pause screen until the browser confirms the lock.
  requestPointerLock();
}

function handleRestart() {
  audio.init();
  audio.ui('deploy');
  resetRun(true);
  state = 'playing';
  weapon.setVisible(true);
  hud.setMode('playing');
  lockAcquired = false;
  requestPointerLock();
}

function pauseGame() {
  if (state !== 'playing') return;
  state = 'paused';
  clearInputs();
  lockAcquired = false;
  restorePauseTip();
  if (document.pointerLockElement === canvas) {
    try { document.exitPointerLock(); } catch (e) {}
  }
  hud.setMode('paused', { stats: collectStats() });
}

hud.bindHandlers({ onDeploy: handleDeploy, onResume: handleResume, onRestart: handleRestart });

// ------------------------------------------------------------------ events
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
    if (state === 'paused') {
      state = 'playing';
      weapon.setVisible(true);
      hud.setMode('playing');
      restorePauseTip();
    }
  } else {
    if (lockAcquired && state === 'playing') {
      lockAcquired = false;
      pauseGame();
    }
  }
});
document.addEventListener('pointerlockerror', onLockError);

document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas || state !== 'playing') return;
  const sens = (player.ads && !player.reloading ? 0.00145 : 0.00215);
  const mx = e.movementX || 0, my = e.movementY || 0;
  player.yaw -= mx * sens;
  player.pitch -= my * sens;
  player.pitch = Math.max(-1.18, Math.min(1.18, player.pitch));
  player.lookDX += mx;
  player.lookDY += my;
});

document.addEventListener('mousedown', (e) => {
  if (state !== 'playing') return;
  if (document.pointerLockElement && e.target !== canvas) return;
  if (e.button === 0) {
    if (document.pointerLockElement === canvas) fireWeapon();
  } else if (e.button === 2) {
    if (!player.reloading && !player.sprinting) player.ads = true;
  }
});
document.addEventListener('mouseup', (e) => {
  if (e.button === 2) player.ads = false;
});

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
  if (mod) return; // leave Ctrl+C / Cmd+R / Alt+Tab etc. to the browser
  if (c === 'Space') e.preventDefault();
  if (e.repeat) return;
  if (c === 'KeyR') startReload();
  else if (c === 'KeyQ') useBandage();
  else if (c === 'KeyC') player.crouch = !player.crouch;
  else if (c === 'Space') fireWeapon();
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
  if (composer) {
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
  }
  if (bloomPass) bloomPass.setSize(w, h);
}
window.addEventListener('resize', onResize);

// ------------------------------------------------------------------ game update loop
function updateGame(dt) {
  updatePlayer(dt);
  enemies.update(dt, time);
  updateMission(dt);
  tracers.update(dt);
  impacts.update(dt);
  world.update(dt, time, player.position);

  // periodic / reactive HUD sync
  hudTimer -= dt;
  if (hudTimer <= 0 || Math.abs(player.health - lastHudHealth) > 0.4 || player.clip !== lastHudClip) {
    hudTimer = 0.09;
    syncHud();
  }
  updateWorldHud();
  if (gradePass) {
    gradePass.uniforms.damage.value *= Math.exp(-3.2 * dt);
    gradePass.uniforms.hitFlash.value *= Math.exp(-9 * dt);
  }
}

function updateIdle(dt) {
  // Keep the battlefield alive behind menus and result screens without simulating combat.
  if (state === 'menu') {
    player.eye.set(player.position.x, 1.68, player.position.z);
    player.yaw = Math.sin(time * 0.11) * 0.028;
    player.pitch = -0.035;
    player.fov = 61;
    player.recoilPitch = 0; player.recoilYaw = 0; player.shake = 0;
    weapon.setVisible(false);
    camera.position.copy(player.eye);
    camera.rotation.set(player.pitch, player.yaw, 0);
    camera.fov = 61;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    world.update(dt, time, player.position);
  } else {
    world.update(dt * 0.35, time, player.position);
  }
  tracers.update(dt);
  impacts.update(dt);
  if (gradePass) gradePass.uniforms.damage.value *= Math.exp(-4 * dt);
}

let lastNow = performance.now();
let frameCount = 0;
function frame(now) {
  requestAnimationFrame(frame);
  let dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
  lastNow = now;
  frameCount += 1;
  time += dt;
  if (state === 'playing') updateGame(dt);
  else updateIdle(dt);
  if (gradePass) gradePass.uniforms.time.value = time;
  if (composer) composer.render(dt);
  else renderer.render(scene, camera);
}

// ------------------------------------------------------------------ boot
resetRun(false);
pauseTipHTML = (document.querySelector('#screen-pause .result-tip') || {}).innerHTML || '';
state = 'menu';
weapon.setVisible(false);
hud.setMode('menu');
hud.setMuted(false);
applyCameraPose(0);
camera.position.copy(player.eye);
camera.updateMatrixWorld(true);
requestAnimationFrame(frame);

// ------------------------------------------------------------------ debug / test API
if (DEBUG) {
  window.__TL = {
    get state() { return state; },
    get time() { return time; },
    get frameCount() { return frameCount; },
    get player() { return player; },
    get mission() { return mission; },
    get enemyList() { return enemies.list; },
    get worldInfo() { return { zone, limits, spawnPoints, colliderCount: world.colliders.length }; },
    get stats() { return collectStats(); },
    start() {
      audio.init();
      resetRun(true);
      state = 'playing';
      weapon.setVisible(true);
      hud.setMode('playing');
      syncHud();
      return true;
    },
    pause() { pauseGame(); },
    resume() { handleResume(); },
    restart() { resetRun(true); state = 'playing'; weapon.setVisible(true); hud.setMode('playing'); syncHud(); },
    fire(exact = false) { return fireWeapon({ exact: !!exact }); },
    reload() { startReload(); },
    heal() { useBandage(); },
    hurt(amount = 20) { damagePlayer(Math.max(0, Number(amount) || 0), null); return { health: player.health, state }; },
    setInvulnerable(v) { debugInvulnerable = !!v; },
    setAds(v) { player.ads = !!v; },
    keys,
    teleport(x, z, yaw = player.yaw, pitch = player.pitch) {
      player.position.set(x, 0, z);
      player.velocity.set(0, 0, 0);
      player.yaw = yaw; player.pitch = pitch;
      player.eye.set(x, 1.68, z);
      applyCameraPose(0);
    },
    lookAt(x, y, z) {
      const ex = player.eye.x, ey = player.eye.y, ez = player.eye.z;
      const dx = x - ex, dy = y - ey, dz = z - ez;
      player.yaw = Math.atan2(-dx, -dz);
      player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
      player.recoilPitch = 0; player.recoilYaw = 0;
      applyCameraPose(0);
    },
    aimAtEnemy(id = null, head = false) {
      const list = enemies.list.filter((e) => e.alive);
      if (!list.length) return false;
      // Prefer an enemy with a clear line of fire so tests exercise hitscan, not cover.
      const candidates = list.map((e) => {
        const p = (head && e.headPosition ? e.headPosition : e.position).clone();
        if (!head) p.y += 0.2;
        const dir = p.clone().sub(camera.position);
        const dist = dir.length();
        dir.normalize();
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
      for (const e of list) {
        const p = (e.position || camera.position).clone();
        enemies.applyDamage(e, 999, 'body', p, { direction: new THREE.Vector3(0, 0, -1) });
      }
      return list.length;
    },
    step(seconds = 0.1) {
      let left = Math.min(120, Math.max(0, Number(seconds) || 0));
      const dt = 1 / 30;
      while (left > 0.0001 && state === 'playing') {
        const d = Math.min(dt, left);
        time += d;
        updateGame(d);
        left -= d;
      }
      syncHud();
      return state;
    },
    enemyInfo() {
      return enemies.list.map((e) => ({ id: e.id, name: e.name, alive: e.alive, hp: e.hp, state: e.state, x: e.position.x, z: e.position.z, dist: Math.round(camera.position.distanceTo(e.position)) }));
    },
    sync() { syncHud(); updateWorldHud(); },
  };
}
