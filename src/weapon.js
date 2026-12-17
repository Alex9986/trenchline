// TRENCHLINE v0.2 — three-slot first-person arsenal (owner: weapon)
// ---------------------------------------------------------------------------
// Public API (see docs/CONTRACTS_V2.md §2):
//   createWeapon(camera, { lowQuality } = {}) -> {
//     group, getActive(), setActive(type, { instant } = {}),           // 'rifle' | 'pistol' | 'kukri'
//     update(dt, state), fire(), melee(comboIndex = 0),
//     startReload(duration), finishReload(), get isReloadingVisual,
//     getMuzzleWorldPosition(target), setVisible(visible),
//   }
// state: { time, speed, ads, lookDX, lookDY, reloading, reloadProgress, sprinting, grounded, vy, switching, switchProgress }
//
// Everything is procedural (Three.js geometry + CanvasTexture). Three model sets always exist
// under `group` (camera child); only the active set is visible. Materials / textures are shared,
// each set is merged into ≤ 12 meshes. FX (flash sprites, point light, smoke, casings, trail)
// are pooled and live in camera-space `group`/`fxRoot`, so a weapon switch never teleports them.
//
// Poses are weapon-local (camera looks down -Z). Each set root is a child of `group`:
//   rifle  (M1 Garand) : hip (0.29, -0.285, -0.495) euler (0.045, 0.155, -0.115) | ADS (0, -0.075, -0.27)  [FOV 50]
//   pistol (M1911)     : hip (0.205, -0.175, -0.40) euler (0.03, 0.12, -0.08)   | ADS (0, -0.031, -0.30)  [FOV 58]
//   kukri               : hip (0.31, -0.215, -0.45) euler (0.05, 0.32, 0.24)    | no ADS (FOV 72)
// ---------------------------------------------------------------------------

import * as THREE from 'three';

/* ========================================================================== */
/* Constants & tiny math helpers                                              */
/* ========================================================================== */

const PI = Math.PI;
const SWITCH_TIME = 0.32;          // weapon raise duration (setActive)
const KUKRI_SWING_TIME = 0.38;     // one slash (combo 0 / 1)
const FLASH_DURATION = 0.06;       // muzzle flash lifetime
const CASING_GRAVITY = 5.2;
const CASING_LIFE = 0.8;

// rifle (M1 Garand) geometry constants
const R_SIGHT_Y = 0.075;           // iron sight line above bore
const R_MUZZLE_Z = -0.665;

// pistol (M1911) geometry constants
const P_SIGHT_Y = 0.031;           // front sight top above bore
const P_MUZZLE_Z = -0.158;

// kukri blade tip (local, +Y up, flat in XY)
const K_TIP = new THREE.Vector3(-0.090, 0.330, 0.0);

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const easeInOutCubic = (t) => {
  t = clamp(t, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
const rand = (a, b) => a + Math.random() * (b - a);
const finite = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);

// Per-weapon pose tables (weapon-local).  `ads*` is where the sights sit on the camera -Z axis.
const POSE = {
  rifle: {
    hipPos: [0.30, -0.275, -0.47], hipRot: [0.045, 0.155, -0.115],
    adsPos: [0.0, -R_SIGHT_Y, -0.27], adsRot: [0.0, 0.0, 0.0],
    sprintPos: [0.05, -0.05, 0.02], sprintRot: [-0.16, 0.20, 0.34],
    reloadPos: [-0.03, -0.05, 0.028], reloadRot: [-0.20, 0.16, 0.50],
    bob: 1.0, sway: 1.0, breath: 1.0, switchDrop: 0.30,
  },
  pistol: {
    hipPos: [0.205, -0.175, -0.40], hipRot: [0.03, 0.12, -0.08],
    adsPos: [0.0, -P_SIGHT_Y, -0.285], adsRot: [0.0, 0.0, 0.0],
    sprintPos: [0.045, -0.055, 0.02], sprintRot: [-0.14, 0.22, 0.30],
    // reload: lift the pistol toward the centre, roll it so the mag well faces the camera-left
    reloadPos: [-0.07, 0.125, 0.035], reloadRot: [0.03, 0.22, 0.62],
    bob: 0.8, sway: 0.9, breath: 1.0, switchDrop: 0.30,
  },
  kukri: {
    hipPos: [0.305, -0.185, -0.47], hipRot: [0.06, 0.32, 0.42],
    adsPos: [0.305, -0.185, -0.47], adsRot: [0.06, 0.32, 0.42],
    sprintPos: [0.04, -0.07, 0.03], sprintRot: [-0.12, 0.22, 0.35],
    reloadPos: [0, 0, 0], reloadRot: [0, 0, 0],
    bob: 1.05, sway: 1.0, breath: 1.0, switchDrop: 0.32,
  },
};

// Kukri swing key poses are offsets from the idle pose. [px,py,pz, rx,ry,rz]
const SWING_KEYS = [
  { // combo 0: forehand — wind up high-right, slash diagonally down-left
    windup: [0.05, 0.03, 0.03, 0.04, -0.24, -0.58],
    strike: [-0.17, -0.10, -0.10, -0.02, 0.30, 0.98],
  },
  { // combo 1: backhand — dip low-left, rip diagonally up-right
    windup: [-0.07, -0.075, 0.00, 0.05, 0.34, 0.50],
    strike: [0.085, 0.055, -0.07, -0.09, -0.30, -0.80],
  },
];

// Recoil spring params (position / rotation). Same springs drive rifle & pistol with different impulses.
const RECOIL_K = 175;
const RECOIL_C = 21;
const RECOIL_RK = 150;
const RECOIL_RC = 18.5;

/* ========================================================================== */
/* Procedural canvas textures                                                 */
/* ========================================================================== */

function createCanvasTexture(width, height, draw, { repeat = true, colorSpace = THREE.SRGBColorSpace } = {}) {
  if (typeof document === 'undefined' || !document.createElement) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = colorSpace;
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = 2;
  tex.needsUpdate = true;
  return tex;
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function drawWood(ctx, w, h) {
  const rnd = makeRng(0x51a7c0de);
  // warm walnut base with a soft sheen band across the grain
  const base = ctx.createLinearGradient(0, 0, w, 0);
  base.addColorStop(0.0, '#4c321c');
  base.addColorStop(0.2, '#6d4a2a');
  base.addColorStop(0.44, '#895d37');
  base.addColorStop(0.64, '#825733');
  base.addColorStop(0.84, '#654327');
  base.addColorStop(1.0, '#452d1a');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  // long wavy grain running along the stock (vertical = along local Z)
  for (let i = 0; i < 170; i++) {
    const x0 = rnd() * w;
    const amp = 1.5 + rnd() * (w * 0.035);
    const freq = 0.006 + rnd() * 0.024;
    const phase = rnd() * 6.283;
    const dark = rnd() < 0.6;
    ctx.strokeStyle = dark
      ? `rgba(36,20,9,${(0.08 + rnd() * 0.26).toFixed(3)})`
      : `rgba(226,180,126,${(0.04 + rnd() * 0.15).toFixed(3)})`;
    ctx.lineWidth = 0.4 + rnd() * (rnd() < 0.85 ? 1.6 : 3.2);
    ctx.beginPath();
    for (let y = -8; y <= h + 8; y += 6) {
      const x = x0 + Math.sin(y * freq + phase) * amp + (rnd() - 0.5) * 1.6;
      if (y === -8) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // open pores / flecks
  for (let i = 0; i < 420; i++) {
    ctx.fillStyle = rnd() < 0.6 ? 'rgba(28,15,7,0.34)' : 'rgba(224,176,118,0.2)';
    ctx.fillRect(rnd() * w, rnd() * h, 0.8 + rnd() * 1.4, 2 + rnd() * 7);
  }
  // a few knots with rings
  for (let k = 0; k < 3; k++) {
    const kx = 26 + rnd() * (w - 52);
    const ky = 50 + rnd() * (h - 100);
    const kr = 9 + rnd() * 11;
    const rg = ctx.createRadialGradient(kx, ky, 1, kx, ky, kr * 1.5);
    rg.addColorStop(0, 'rgba(26,14,7,0.72)');
    rg.addColorStop(0.35, 'rgba(58,34,16,0.42)');
    rg.addColorStop(1, 'rgba(72,42,19,0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(kx, ky, kr * 0.62, kr * 1.7, 0.2, 0, 6.283);
    ctx.fill();
    ctx.strokeStyle = 'rgba(30,17,8,0.28)';
    ctx.lineWidth = 1;
    for (let r = 0.4; r < 1.4; r += 0.32) {
      ctx.beginPath();
      ctx.ellipse(kx, ky, kr * 0.62 * r, kr * 1.7 * r, 0.2, 0, 6.283);
      ctx.stroke();
    }
  }
  // vertical wear highlights / soft sheen bands
  for (let i = 0; i < 9; i++) {
    const x = rnd() * w;
    const ww = 8 + rnd() * 20;
    const lg = ctx.createLinearGradient(x - ww, 0, x + ww, 0);
    lg.addColorStop(0, 'rgba(255,222,176,0)');
    lg.addColorStop(0.5, `rgba(255,222,176,${(0.03 + rnd() * 0.055).toFixed(3)})`);
    lg.addColorStop(1, 'rgba(255,222,176,0)');
    ctx.fillStyle = lg;
    ctx.fillRect(x - ww, 0, ww * 2, h);
  }
  // darker worn edges along the stock's length
  const edgeL = ctx.createLinearGradient(0, 0, w * 0.16, 0);
  edgeL.addColorStop(0, 'rgba(18,10,5,0.42)');
  edgeL.addColorStop(1, 'rgba(18,10,5,0)');
  ctx.fillStyle = edgeL; ctx.fillRect(0, 0, w * 0.16, h);
  const edgeR = ctx.createLinearGradient(w, 0, w * 0.84, 0);
  edgeR.addColorStop(0, 'rgba(18,10,5,0.42)');
  edgeR.addColorStop(1, 'rgba(18,10,5,0)');
  ctx.fillStyle = edgeR; ctx.fillRect(w * 0.84, 0, w * 0.16, h);
}

function drawWoodBump(ctx, w, h) {
  const rnd = makeRng(0x51a7c0de); // same seed → same grain layout as drawWood
  ctx.fillStyle = '#8a8a8a';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 170; i++) {
    const x0 = rnd() * w;
    const amp = 1.5 + rnd() * (w * 0.035);
    const freq = 0.006 + rnd() * 0.024;
    const phase = rnd() * 6.283;
    const dark = rnd() < 0.6;
    ctx.strokeStyle = dark ? `rgba(30,30,30,${(0.12 + rnd() * 0.3).toFixed(3)})` : `rgba(210,210,210,${(0.08 + rnd() * 0.2).toFixed(3)})`;
    ctx.lineWidth = 0.4 + rnd() * (rnd() < 0.85 ? 1.6 : 3.2);
    ctx.beginPath();
    for (let y = -8; y <= h + 8; y += 6) {
      const x = x0 + Math.sin(y * freq + phase) * amp + (rnd() - 0.5) * 1.6;
      if (y === -8) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 420; i++) {
    ctx.fillStyle = rnd() < 0.6 ? 'rgba(20,20,20,0.42)' : 'rgba(220,220,220,0.22)';
    ctx.fillRect(rnd() * w, rnd() * h, 0.8 + rnd() * 1.4, 2 + rnd() * 7);
  }
}

function drawLeather(ctx, w, h) {
  const rnd = makeRng(0x0badf00d);
  const base = ctx.createLinearGradient(0, 0, w, h);
  base.addColorStop(0, '#9c7d56');
  base.addColorStop(0.45, '#866746');
  base.addColorStop(1, '#6b4f35');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 46; i++) {
    const x = rnd() * w, y = rnd() * h, r = 3 + rnd() * 14;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    const light = rnd() < 0.5;
    rg.addColorStop(0, light ? `rgba(216,188,146,${(0.10 + rnd() * 0.16).toFixed(3)})` : `rgba(50,32,18,${(0.12 + rnd() * 0.2).toFixed(3)})`);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
  }
  for (let i = 0; i < 280; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(46,28,15,0.24)' : 'rgba(228,198,152,0.17)';
    ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 1.6, 1 + rnd() * 2.6);
  }
  // stitched seam bands
  for (const fy of [0.3, 0.72]) {
    ctx.strokeStyle = 'rgba(52,33,18,0.55)';
    ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.moveTo(0, h * fy); ctx.lineTo(w, h * fy); ctx.stroke();
    ctx.strokeStyle = 'rgba(226,198,152,0.35)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(0, h * fy + 4); ctx.lineTo(w, h * fy + 4); ctx.stroke();
    ctx.setLineDash([]);
  }
}

function drawCloth(ctx, w, h) {
  const rnd = makeRng(0x0c0ffee1);
  const base = ctx.createLinearGradient(0, 0, w, h);
  base.addColorStop(0, '#7c7f53');
  base.addColorStop(0.5, '#696e49');
  base.addColorStop(1, '#585e3d');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 3) {
    ctx.fillStyle = `rgba(28,32,17,${(0.10 + rnd() * 0.12).toFixed(3)})`;
    ctx.fillRect(0, y, w, 1);
  }
  for (let x = 0; x < w; x += 4) {
    ctx.fillStyle = `rgba(190,196,150,${(0.04 + rnd() * 0.07).toFixed(3)})`;
    ctx.fillRect(x, 0, 1, h);
  }
  for (let i = 0; i < 16; i++) {
    const x = rnd() * w, y = rnd() * h, r = 8 + rnd() * 20;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    const light = rnd() < 0.45;
    rg.addColorStop(0, light ? 'rgba(198,198,150,0.13)' : 'rgba(22,26,14,0.20)');
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
  }
}

/** Brushed/parkerised steel roughness map (greyscale, green channel used). */
function drawMetalRough(ctx, w, h) {
  const rnd = makeRng(0x5ee1a11);
  ctx.fillStyle = '#9a9a9a';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 160; i++) {
    const y = rnd() * h;
    const light = rnd() < 0.5;
    ctx.strokeStyle = light ? `rgba(230,230,230,${(0.05 + rnd() * 0.16).toFixed(3)})` : `rgba(40,40,40,${(0.05 + rnd() * 0.18).toFixed(3)})`;
    ctx.lineWidth = 0.5 + rnd() * 1.8;
    ctx.beginPath();
    const x0 = rnd() * w, len = 20 + rnd() * w;
    ctx.moveTo(x0, y);
    ctx.lineTo(x0 + len, y + (rnd() - 0.5) * 3);
    ctx.stroke();
  }
  for (let i = 0; i < 700; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(30,30,30,0.25)' : 'rgba(235,235,235,0.16)';
    ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 2, 1 + rnd() * 2);
  }
  // worn lighter patches
  for (let i = 0; i < 12; i++) {
    const x = rnd() * w, y = rnd() * h, r = 8 + rnd() * 24;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, 'rgba(235,235,235,0.22)');
    rg.addColorStop(1, 'rgba(235,235,235,0)');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
  }
}

/** Checkered walnut grip panel for the M1911. */
function drawGripCheckering(ctx, w, h) {
  const rnd = makeRng(0x1911a1);
  const base = ctx.createLinearGradient(0, 0, w, h);
  base.addColorStop(0, '#6b4728');
  base.addColorStop(0.5, '#7d5530');
  base.addColorStop(1, '#5a3a20');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  // border groove
  ctx.strokeStyle = 'rgba(28,16,8,0.7)';
  ctx.lineWidth = 5;
  ctx.strokeRect(9, 9, w - 18, h - 18);
  ctx.strokeStyle = 'rgba(224,178,116,0.28)';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(13, 13, w - 26, h - 26);
  // diamond checkering inside
  ctx.save();
  ctx.beginPath(); ctx.rect(17, 17, w - 34, h - 34); ctx.clip();
  ctx.strokeStyle = 'rgba(26,14,7,0.58)';
  ctx.lineWidth = 2.2;
  for (let d = -h; d < w + h; d += 9) {
    ctx.beginPath(); ctx.moveTo(d, 0); ctx.lineTo(d + h, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(d, h); ctx.lineTo(d + h, 0); ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(226,180,120,0.22)';
  ctx.lineWidth = 0.8;
  for (let d = -h; d < w + h; d += 9) {
    ctx.beginPath(); ctx.moveTo(d + 2, 0); ctx.lineTo(d + h + 2, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(d + 2, h); ctx.lineTo(d + h + 2, 0); ctx.stroke();
  }
  ctx.restore();
  // grain streaks over the checkering
  for (let i = 0; i < 26; i++) {
    ctx.strokeStyle = rnd() < 0.6 ? 'rgba(30,17,8,0.22)' : 'rgba(230,190,134,0.12)';
    ctx.lineWidth = 0.8 + rnd() * 1.4;
    const x = rnd() * w;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.bezierCurveTo(x + 4, h * 0.3, x - 4, h * 0.7, x + 2, h); ctx.stroke();
  }
}

/** Forged steel blade: forged dark spine → brushed fuller → temper line → bright edge. UV: u across (spine→edge), v along. */
function drawBlade(ctx, w, h) {
  const rnd = makeRng(0xb1ade5);
  const base = ctx.createLinearGradient(0, 0, w, 0);
  base.addColorStop(0.0, '#5a5f63');
  base.addColorStop(0.12, '#7b8084');
  base.addColorStop(0.36, '#a3a6a4');
  base.addColorStop(0.6, '#b6b6ae');
  base.addColorStop(0.72, '#c9c5b6');
  base.addColorStop(0.84, '#aeaca2');
  base.addColorStop(1.0, '#8a8a84');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  // longitudinal brushed streaks
  for (let i = 0; i < 150; i++) {
    const x0 = rnd() * w;
    const light = rnd() < 0.45;
    ctx.strokeStyle = light ? `rgba(226,226,214,${(0.05 + rnd() * 0.15).toFixed(3)})` : `rgba(18,20,22,${(0.05 + rnd() * 0.2).toFixed(3)})`;
    ctx.lineWidth = 0.4 + rnd() * 1.5;
    ctx.beginPath();
    for (let y = -4; y <= h + 4; y += 14) {
      const x = x0 + Math.sin(y * 0.02 + i) * 2.4 + (rnd() - 0.5) * 1.2;
      if (y === -4) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // dark forging scale band near the spine
  for (let i = 0; i < 90; i++) {
    const x = rnd() * w * 0.22;
    const y = rnd() * h;
    const r = 3 + rnd() * 9;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, `rgba(14,16,18,${(0.12 + rnd() * 0.22).toFixed(3)})`);
    rg.addColorStop(1, 'rgba(14,16,18,0)');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
  }
  // wavy temper (hamon) line + lighter hardened band toward the edge
  for (let pass = 0; pass < 3; pass++) {
    ctx.beginPath();
    for (let y = -6; y <= h + 6; y += 5) {
      const x = w * (0.67 + 0.035 * Math.sin(y * 0.055 + pass * 2.1) + 0.018 * Math.sin(y * 0.13 + pass)) + pass * 2.2;
      if (y === -6) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = pass === 0 ? 'rgba(236,234,218,0.4)' : pass === 1 ? 'rgba(20,22,24,0.32)' : 'rgba(240,238,224,0.22)';
    ctx.lineWidth = pass === 0 ? 2.6 : 1.2;
    ctx.stroke();
  }
  const hard = ctx.createLinearGradient(w * 0.7, 0, w, 0);
  hard.addColorStop(0, 'rgba(236,234,220,0)');
  hard.addColorStop(0.55, 'rgba(236,234,220,0.16)');
  hard.addColorStop(1, 'rgba(236,234,220,0.05)');
  ctx.fillStyle = hard;
  ctx.fillRect(w * 0.7, 0, w * 0.3, h);
  // fine cross scratches
  for (let i = 0; i < 40; i++) {
    ctx.strokeStyle = `rgba(232,230,214,${(0.05 + rnd() * 0.14).toFixed(3)})`;
    ctx.lineWidth = 0.6 + rnd() * 0.8;
    const x = rnd() * w, y = rnd() * h, l = 8 + rnd() * 46;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rnd() - 0.5) * 16 + l * 0.3, y + l);
    ctx.stroke();
  }
}

/** Stamped receiver roll-mark for the M1 (light lettering on transparent). */
function drawMarking(ctx, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(225,214,188,0.9)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 34px Georgia, "Times New Roman", serif';
  ctx.fillText('U.S. RIFLE', w / 2, h * 0.24);
  ctx.font = '700 30px Georgia, "Times New Roman", serif';
  ctx.fillText('CAL. .30 M1', w / 2, h * 0.53);
  ctx.font = '600 19px Georgia, "Times New Roman", serif';
  ctx.fillText('SPRINGFIELD  ·  1943', w / 2, h * 0.79);
  // slightly chipped ink
  const rnd = makeRng(0x0ddba11);
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 160; i++) {
    ctx.fillStyle = `rgba(0,0,0,${(0.3 + rnd() * 0.5).toFixed(2)})`;
    ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 3, 1 + rnd() * 2);
  }
  ctx.globalCompositeOperation = 'source-over';
}

/* ---------- FX textures ---------- */

function drawGlow(ctx, w, h) {
  const c = w / 2;
  const g = ctx.createRadialGradient(c, c, 0, c, c, c);
  g.addColorStop(0.0, 'rgba(255,255,250,1)');
  g.addColorStop(0.14, 'rgba(255,248,214,0.98)');
  g.addColorStop(0.32, 'rgba(255,214,120,0.72)');
  g.addColorStop(0.58, 'rgba(255,158,58,0.32)');
  g.addColorStop(0.82, 'rgba(255,110,30,0.08)');
  g.addColorStop(1.0, 'rgba(255,90,20,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawStar(ctx, w, h) {
  const c = w / 2;
  ctx.translate(c, c);
  const core = ctx.createRadialGradient(0, 0, 0, 0, 0, c * 0.42);
  core.addColorStop(0, 'rgba(255,255,250,1)');
  core.addColorStop(0.4, 'rgba(255,240,188,0.92)');
  core.addColorStop(1, 'rgba(255,178,76,0)');
  ctx.fillStyle = core;
  ctx.beginPath(); ctx.arc(0, 0, c * 0.42, 0, 6.283); ctx.fill();
  const LONG = [60, 42, 57, 39, 54, 45, 58, 36];
  for (let i = 0; i < LONG.length; i++) {
    const ang = (i / LONG.length) * 6.283 + (i % 2 ? 0.17 : -0.04);
    const len = (LONG[i] / 64) * c;
    const wid = i % 2 === 0 ? c * 0.075 : c * 0.05;
    ctx.save();
    ctx.rotate(ang);
    const lg = ctx.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0, 'rgba(255,252,228,0.98)');
    lg.addColorStop(0.28, 'rgba(255,224,140,0.86)');
    lg.addColorStop(0.62, 'rgba(255,166,64,0.42)');
    lg.addColorStop(1, 'rgba(255,120,30,0)');
    ctx.fillStyle = lg;
    ctx.beginPath(); ctx.moveTo(0, -wid); ctx.lineTo(len, 0); ctx.lineTo(0, wid); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * 6.283 + 0.11;
    const len = (22 + ((i * 37) % 17)) / 64 * c;
    ctx.save();
    ctx.rotate(ang);
    const lg = ctx.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0, 'rgba(255,236,170,0.8)');
    lg.addColorStop(1, 'rgba(255,140,40,0)');
    ctx.fillStyle = lg;
    ctx.beginPath(); ctx.moveTo(0, -c * 0.028); ctx.lineTo(len, 0); ctx.lineTo(0, c * 0.028); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
}

function drawSmoke(ctx, w, h) {
  const blobs = [
    [0.50, 0.50, 0.40, 0.44], [0.36, 0.42, 0.28, 0.34], [0.64, 0.40, 0.28, 0.36],
    [0.42, 0.63, 0.27, 0.32], [0.66, 0.60, 0.27, 0.34], [0.50, 0.33, 0.23, 0.3],
    [0.30, 0.55, 0.21, 0.26], [0.71, 0.50, 0.2, 0.24], [0.52, 0.71, 0.2, 0.24],
  ];
  for (const [bx, by, br, alpha] of blobs) {
    const x = bx * w, y = by * h, r = br * w;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(236,229,212,${alpha})`);
    g.addColorStop(0.55, `rgba(204,196,178,${(alpha * 0.55).toFixed(3)})`);
    g.addColorStop(1, 'rgba(180,172,154,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
  }
}

/* ========================================================================== */
/* Geometry helpers                                                           */
/* ========================================================================== */

const _v0 = new THREE.Vector3();

/** Collects transformed geometries and welds them into a single mesh. */
class Batch {
  constructor() {
    this.items = [];
  }

  add(geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ')),
      new THREE.Vector3(sx, sy, sz),
    );
    this.items.push({ geo, m });
    return this;
  }

  addMatrix(geo, m) {
    this.items.push({ geo, m });
    return this;
  }

  build(material, name = '') {
    let total = 0;
    const chunks = [];
    for (const it of this.items) {
      const g = it.geo.index ? it.geo.toNonIndexed() : it.geo.clone();
      g.applyMatrix4(it.m);
      if (!g.attributes.normal) g.computeVertexNormals();
      chunks.push(g);
      total += g.attributes.position.count;
    }
    const pos = new Float32Array(total * 3);
    const nor = new Float32Array(total * 3);
    const uv = new Float32Array(total * 2);
    let o = 0;
    for (const g of chunks) {
      pos.set(g.attributes.position.array, o * 3);
      nor.set(g.attributes.normal.array, o * 3);
      if (g.attributes.uv) uv.set(g.attributes.uv.array, o * 2);
      o += g.attributes.position.count;
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    out.computeBoundingSphere();
    const mesh = new THREE.Mesh(out, material);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
  }
}

function box(batch, w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
  batch.add(new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz);
}

/** Cylinder whose long axis runs along local X. */
function cylX(batch, r1, r2, len, seg, x, y, z) {
  batch.add(new THREE.CylinderGeometry(r1, r2, len, seg, 1), x, y, z, 0, 0, PI / 2);
}

/** Cylinder whose long axis runs along local Z. */
function cylZ(batch, r1, r2, len, seg, x, y, z) {
  batch.add(new THREE.CylinderGeometry(r1, r2, len, seg, 1), x, y, z, PI / 2, 0, 0);
}

/** Cylinder whose long axis runs along local Y. */
function cylY(batch, r1, r2, len, seg, x, y, z, rx = 0, rz = 0) {
  batch.add(new THREE.CylinderGeometry(r1, r2, len, seg, 1), x, y, z, rx, 0, rz);
}

function sphere(batch, r, x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0, ws = 8, hs = 6) {
  batch.add(new THREE.SphereGeometry(r, ws, hs), x, y, z, rx, ry, rz, sx, sy, sz);
}

/** Add a capsule spanning local points a -> b without scaling its radius. */
function addCapsule(batch, r, a, b, seg = 7, capSeg = 3) {
  _v0.subVectors(b, a);
  const len = _v0.length();
  if (len < 1e-6) return;
  _v0.multiplyScalar(1 / len);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), _v0);
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
  batch.addMatrix(new THREE.CapsuleGeometry(r, len, capSeg, seg), m);
}

/**
 * Lofted, chamfered-octagon cross-section along Z. Sections go rear (+z) -> front (-z).
 * Each section: { z, w, top, bottom, c }. UV: u around, v along the length (wood grain).
 */
function loftGeometry(sections, uRepeat = 1.5, vScale = 3.0) {
  const RING = 8;
  const positions = [];
  const uvs = [];
  const indices = [];
  const z0 = sections[0].z;
  const rings = [];
  for (let si = 0; si < sections.length; si++) {
    const s = sections[si];
    const w = s.w;
    const top = s.top;
    const bottom = s.bottom;
    const c = (s.c === undefined ? 0.5 : s.c) * Math.min(w, (top - bottom) * 0.5);
    const ring = [
      [-w + c, top], [w - c, top], [w, top - c], [w, bottom + c],
      [w - c, bottom], [-w + c, bottom], [-w, bottom + c], [-w, top - c],
    ];
    const base = positions.length / 3;
    const v = (z0 - s.z) * vScale;
    for (let j = 0; j <= RING; j++) {
      const p = ring[j % RING];
      positions.push(p[0], p[1], s.z);
      uvs.push((j / RING) * uRepeat, v);
    }
    rings.push(base);
  }
  for (let si = 0; si < sections.length - 1; si++) {
    const a = rings[si];
    const b = rings[si + 1];
    for (let j = 0; j < RING; j++) {
      const a0 = a + j, a1 = a + j + 1, b0 = b + j, b1 = b + j + 1;
      indices.push(a0, a1, b1, a0, b1, b0);
    }
  }
  // rear cap (+z) and front cap (-z)
  {
    const first = sections[0];
    const base = positions.length / 3;
    positions.push(0, (first.top + first.bottom) * 0.5, first.z);
    uvs.push(0.5, 0);
    for (let j = 0; j < RING; j++) indices.push(base, rings[0] + j + 1, rings[0] + j);
  }
  {
    const last = sections[sections.length - 1];
    const base = positions.length / 3;
    positions.push(0, (last.top + last.bottom) * 0.5, last.z);
    uvs.push(0.5, (z0 - last.z) * vScale);
    const rb = rings[rings.length - 1];
    for (let j = 0; j < RING; j++) indices.push(base, rb + j, rb + j + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/** Rounded tube swept along a polyline (sleeves, cuffs, slings). */
function tubeGeometry(points, radii, radialSegments = 10, uRepeat = 1.6, vScale = 2.4) {
  const n = points.length;
  const SEG = radialSegments;
  const positions = [];
  const uvs = [];
  const indices = [];
  const T = new THREE.Vector3();
  const N = new THREE.Vector3();
  const B = new THREE.Vector3();
  const P = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const alt = new THREE.Vector3(1, 0, 0);
  let arc = 0;
  for (let i = 0; i < n; i++) {
    const cur = points[i];
    if (i > 0) arc += cur.distanceTo(points[i - 1]);
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(n - 1, i + 1)];
    T.subVectors(b, a).normalize();
    const ref = Math.abs(T.y) > 0.9 ? alt : up;
    N.crossVectors(ref, T).normalize();
    B.crossVectors(T, N).normalize();
    const r = radii[Math.min(i, radii.length - 1)];
    for (let j = 0; j <= SEG; j++) {
      const ang = (j / SEG) * PI * 2;
      const cx = Math.cos(ang) * r;
      const sx = Math.sin(ang) * r;
      P.copy(cur).addScaledVector(N, cx).addScaledVector(B, sx);
      positions.push(P.x, P.y, P.z);
      uvs.push((j / SEG) * uRepeat, arc * vScale);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < SEG; j++) {
      const a0 = i * (SEG + 1) + j;
      const a1 = a0 + 1;
      const b0 = a0 + SEG + 1;
      const b1 = b0 + 1;
      indices.push(a0, a1, b1, a0, b1, b0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/* ---------- Kukri blade ---------- */

// Blade sections from base (guardless) to tip: [spineX, spineY, edgeX, edgeY].
// The blade sweeps toward the edge (left) so the tip hooks forward, kukri-style.
const K_BLADE = [
  [0.0140, 0.000, -0.0150, 0.000],
  [0.0152, 0.028, -0.0170, 0.034],
  [0.0162, 0.060, -0.0196, 0.069],
  [0.0168, 0.096, -0.0238, 0.108],
  [0.0166, 0.132, -0.0290, 0.147],
  [0.0152, 0.168, -0.0358, 0.185],
  [0.0116, 0.202, -0.0452, 0.221],
  [0.0050, 0.234, -0.0578, 0.254],
  [-0.0068, 0.262, -0.0724, 0.283],
  [-0.0180, 0.281, -0.0820, 0.298],
  [-0.0390, 0.301, -0.0910, 0.316],
  [-0.0620, 0.316, -0.0920, 0.325],
  [-0.0840, 0.330, -0.0840, 0.330],
];

/**
 * Builds the kukri blade as two non-indexed geometries:
 *   body : flat faces + spine (blade texture, forged steel)
 *   edge : the last ~32 % of the blade width (polished bright bevel)
 * Cross-section: a(+z, spine)  b(+z, bevel shoulder)  c(0, edge)  d(-z, bevel shoulder)  e(-z, spine).
 */
function buildKukriBlade() {
  const RING = 5;
  const n = K_BLADE.length;
  const rings = [];
  for (let i = 0; i < n; i++) {
    const [sx, sy, ex, ey] = K_BLADE[i];
    const t = i / (n - 1);
    const th = lerp(0.0108, 0.0016, Math.pow(t, 0.8));
    const vx = ex - sx, vy = ey - sy;
    const a = [sx + vx * 0.02, sy + vy * 0.02, th * 0.5];
    const b = [sx + vx * 0.68, sy + vy * 0.68, th * 0.42];
    const c = [ex, ey, 0];
    const d = [sx + vx * 0.68, sy + vy * 0.68, -th * 0.42];
    const e = [sx + vx * 0.02, sy + vy * 0.02, -th * 0.5];
    rings.push([a, b, c, d, e]);
  }
  function tri(outPos, outUv, outNor, p0, p1, p2, u0, u1, u2) {
    outPos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    outUv.push(u0[0], u0[1], u1[0], u1[1], u2[0], u2[1]);
  }
  function quad(outPos, outUv, outNor, A, B, C, D, uA, uB, uC, uD) {
    tri(outPos, outUv, outNor, A, B, C, uA, uB, uC);
    tri(outPos, outUv, outNor, A, C, D, uA, uC, uD);
  }
  const bodyPos = [], bodyUv = [], bodyNor = [];
  const edgePos = [], edgeUv = [], edgeNor = [];
  for (let i = 0; i < n - 1; i++) {
    const A = rings[i], B = rings[i + 1];
    const v0 = i / (n - 1), v1 = (i + 1) / (n - 1);
    // body: front flat (a-b) and back flat (d-e). The narrow spine bevel goes into the bright mesh.
    quad(bodyPos, bodyUv, bodyNor, A[0], A[1], B[1], B[0], [0, v0], [1, v0], [1, v1], [0, v1]);
    quad(bodyPos, bodyUv, bodyNor, A[3], A[4], B[4], B[3], [1, v0], [0, v0], [0, v1], [1, v1]);
    quad(edgePos, edgeUv, edgeNor, A[4], A[0], B[0], B[4], [0.9, v0], [0.9, v1], [0.9, v1], [0.9, v0]);
    // edge bevel: front (b-c) and back (c-d)
    quad(edgePos, edgeUv, edgeNor, A[1], A[2], B[2], B[1], [0, v0], [1, v0], [1, v1], [0, v1]);
    quad(edgePos, edgeUv, edgeNor, A[2], A[3], B[3], B[2], [0, v0], [1, v0], [1, v1], [0, v1]);
  }
  // base cap (t=0): fan around section 0 (hidden by the guard, but keeps the mesh watertight)
  {
    const R = rings[0];
    const ctr = [(R[0][0] + R[2][0]) * 0.5, (R[0][1] + R[2][1]) * 0.5, 0];
    for (let j = 0; j < RING - 1; j++) {
      const triP = j === 1 ? edgePos : bodyPos, triU = j === 1 ? edgeUv : bodyUv, triN = j === 1 ? edgeNor : bodyNor;
      tri(triP, triU, triN, ctr, R[j + 1], R[j], [0.5, 0], [0.5, 0], [0.5, 0]);
    }
  }
  function finish(pos, uv) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
  return { body: finish(bodyPos, bodyUv), edge: finish(edgePos, edgeUv) };
}

/* ========================================================================== */
/* Shared materials & textures                                                */
/* ========================================================================== */

function createMaterials() {
  const woodMap = createCanvasTexture(256, 512, drawWood, { repeat: true });
  const woodBump = createCanvasTexture(256, 512, drawWoodBump, { repeat: true, colorSpace: THREE.NoColorSpace });
  const leatherMap = createCanvasTexture(128, 128, drawLeather, { repeat: true });
  const clothMap = createCanvasTexture(128, 128, drawCloth, { repeat: true });
  const metalRough = createCanvasTexture(128, 128, drawMetalRough, { repeat: true, colorSpace: THREE.NoColorSpace });
  const gripMap = createCanvasTexture(128, 128, drawGripCheckering, { repeat: false });
  const bladeMap = createCanvasTexture(128, 512, drawBlade, { repeat: false });
  const markingMap = createCanvasTexture(256, 96, drawMarking, { repeat: false });
  const glowTex = createCanvasTexture(128, 128, drawGlow, { repeat: false });
  const starTex = createCanvasTexture(128, 128, drawStar, { repeat: false });
  const smokeTex = createCanvasTexture(96, 96, drawSmoke, { repeat: false });

  const woodMat = new THREE.MeshStandardMaterial({
    map: woodMap,
    bumpMap: woodBump,
    bumpScale: 0.0022,
    color: woodMap ? 0xffffff : 0x8a5a30,
    roughness: 0.72,
    metalness: 0.02,
    flatShading: true,
    emissive: 0x1c1109,
    emissiveIntensity: 0.24,
  });

  const handleWoodMat = new THREE.MeshStandardMaterial({
    map: woodMap,
    bumpMap: woodBump,
    bumpScale: 0.0016,
    color: woodMap ? 0xd9c3ac : 0x6f4a2a,
    roughness: 0.66,
    metalness: 0.02,
    flatShading: true,
    emissive: 0x1b110a,
    emissiveIntensity: 0.25,
  });

  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x676d6e,
    roughnessMap: metalRough,
    roughness: 0.94,
    metalness: 0.42,
    flatShading: true,
    emissive: 0x0c0e0f,
    emissiveIntensity: 0.35,
  });

  const slideMat = new THREE.MeshStandardMaterial({
    color: 0x8d9294,
    roughnessMap: metalRough,
    roughness: 0.62,
    metalness: 0.56,
    flatShading: true,
    emissive: 0x121415,
    emissiveIntensity: 0.38,
  });

  const brightSteelMat = new THREE.MeshStandardMaterial({
    color: 0xa6a9a4,
    roughness: 0.36,
    metalness: 0.55,
    flatShading: true,
    emissive: 0x141514,
    emissiveIntensity: 0.35,
  });

  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x0d0c0b,
    roughness: 0.86,
    metalness: 0.25,
    flatShading: true,
  });

  const gloveMat = new THREE.MeshStandardMaterial({
    map: leatherMap,
    color: leatherMap ? 0xffffff : 0x8f6e48,
    roughness: 0.86,
    metalness: 0.0,
    flatShading: true,
    emissive: 0x1a1109,
    emissiveIntensity: 0.3,
  });

  const gloveDarkMat = new THREE.MeshStandardMaterial({
    color: 0x4e3823,
    roughness: 0.9,
    metalness: 0.0,
    flatShading: true,
    emissive: 0x0d0905,
    emissiveIntensity: 0.25,
  });

  const strapMat = new THREE.MeshStandardMaterial({
    map: leatherMap,
    color: leatherMap ? 0x9b8062 : 0x6d5438,
    roughness: 0.88,
    metalness: 0.0,
    flatShading: true,
    emissive: 0x120d08,
    emissiveIntensity: 0.22,
  });

  const sleeveMat = new THREE.MeshStandardMaterial({
    map: clothMap,
    color: clothMap ? 0xffffff : 0x5c6140,
    roughness: 0.95,
    metalness: 0.0,
    flatShading: true,
    emissive: 0x11130b,
    emissiveIntensity: 0.32,
  });

  const cuffMat = new THREE.MeshStandardMaterial({
    color: 0x4d5334,
    roughness: 0.95,
    metalness: 0.0,
    flatShading: true,
    emissive: 0x0d0f08,
    emissiveIntensity: 0.3,
  });

  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xd9b25a,
    roughness: 0.3,
    metalness: 0.72,
    flatShading: true,
    emissive: 0x3a2a0c,
    emissiveIntensity: 0.4,
  });

  const gripMat = new THREE.MeshStandardMaterial({
    map: gripMap,
    color: gripMap ? 0xffffff : 0x6f4a2a,
    roughness: 0.7,
    metalness: 0.02,
    flatShading: true,
    emissive: 0x1a110a,
    emissiveIntensity: 0.24,
  });

  const bladeMat = new THREE.MeshStandardMaterial({
    map: bladeMap,
    bumpMap: bladeMap,
    bumpScale: 0.0014,
    color: bladeMap ? 0xffffff : 0x8a8e8c,
    roughness: 0.46,
    metalness: 0.30,
    flatShading: true,
    side: THREE.DoubleSide,
    emissive: 0x262a2e,
    emissiveIntensity: 0.6,
  });

  const edgeMat = new THREE.MeshStandardMaterial({
    color: 0xf4ecd6,
    roughness: 0.22,
    metalness: 0.5,
    flatShading: true,
    side: THREE.DoubleSide,
    emissive: 0x5a5138,
    emissiveIntensity: 0.9,
  });

  const markingMat = new THREE.MeshStandardMaterial({
    map: markingMap,
    color: 0xd8d0bc,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    roughness: 0.55,
    metalness: 0.2,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  return {
    woodMat, handleWoodMat, steelMat, slideMat, brightSteelMat, darkMat,
    gloveMat, gloveDarkMat, strapMat, sleeveMat, cuffMat, brassMat,
    gripMat, bladeMat, edgeMat, markingMat,
    fx: { glowTex, starTex, smokeTex },
  };
}

/* ========================================================================== */
/* M1 Garand — v0.2 (reworked support hand, richer wood / metal details)       */
/* ========================================================================== */

function createRifle(mats) {
  const root = new THREE.Group();
  root.name = 'weapon-rifle';

  const steel = new Batch();
  const bright = new Batch();
  const wood = new Batch();
  const dark = new Batch();
  const brass = new Batch();
  const glove = new Batch();
  const gloveDark = new Batch();
  const strap = new Batch();
  const sleeve = new Batch();
  const cuff = new Batch();

  /* ---------------- wooden buttstock + wrist ---------------- */
  wood.add(loftGeometry([
    { z: 0.208, w: 0.0285, top: 0.032, bottom: -0.100, c: 0.55 },
    { z: 0.196, w: 0.0300, top: 0.033, bottom: -0.102, c: 0.55 },
    { z: 0.160, w: 0.0295, top: 0.032, bottom: -0.095, c: 0.55 },
    { z: 0.110, w: 0.0270, top: 0.029, bottom: -0.080, c: 0.55 },
    { z: 0.065, w: 0.0240, top: 0.024, bottom: -0.058, c: 0.55 },
    { z: 0.030, w: 0.0220, top: 0.019, bottom: -0.044, c: 0.55 },
    { z: -0.010, w: 0.0215, top: 0.017, bottom: -0.040, c: 0.5 },
  ]));

  /* ---------------- lower forend ---------------- */
  wood.add(loftGeometry([
    { z: -0.070, w: 0.0270, top: 0.019, bottom: -0.052, c: 0.5 },
    { z: -0.110, w: 0.0275, top: 0.021, bottom: -0.051, c: 0.5 },
    { z: -0.200, w: 0.0270, top: 0.023, bottom: -0.050, c: 0.5 },
    { z: -0.330, w: 0.0255, top: 0.024, bottom: -0.046, c: 0.5 },
    { z: -0.450, w: 0.0240, top: 0.025, bottom: -0.040, c: 0.5 },
    { z: -0.485, w: 0.0225, top: 0.024, bottom: -0.035, c: 0.5 },
    { z: -0.497, w: 0.0200, top: 0.022, bottom: -0.031, c: 0.5 },
  ]));

  /* ---------------- upper handguard ---------------- */
  wood.add(loftGeometry([
    { z: -0.125, w: 0.0205, top: 0.044, bottom: 0.018, c: 0.6 },
    { z: -0.160, w: 0.0220, top: 0.058, bottom: 0.019, c: 0.6 },
    { z: -0.210, w: 0.0228, top: 0.062, bottom: 0.020, c: 0.6 },
    { z: -0.320, w: 0.0228, top: 0.063, bottom: 0.020, c: 0.6 },
    { z: -0.420, w: 0.0218, top: 0.061, bottom: 0.020, c: 0.6 },
    { z: -0.475, w: 0.0200, top: 0.057, bottom: 0.020, c: 0.6 },
    { z: -0.490, w: 0.0180, top: 0.051, bottom: 0.021, c: 0.6 },
  ]));

  /* ---------------- steel bands around the wood ---------------- */
  steel.add(loftGeometry([
    { z: -0.116, w: 0.0300, top: 0.052, bottom: -0.056, c: 0.55 },
    { z: -0.136, w: 0.0300, top: 0.052, bottom: -0.056, c: 0.55 },
  ]));
  steel.add(loftGeometry([
    { z: -0.472, w: 0.0260, top: 0.066, bottom: -0.042, c: 0.55 },
    { z: -0.492, w: 0.0250, top: 0.062, bottom: -0.039, c: 0.55 },
  ]));
  // band screws / springs (camera-facing side)
  cylX(steel, 0.0034, 0.0034, 0.006, 8, -0.0312, -0.030, -0.126);
  cylX(steel, 0.0034, 0.0034, 0.006, 8, -0.0272, -0.008, -0.482);

  /* ---------------- receiver ---------------- */
  box(steel, 0.052, 0.060, 0.175, 0, 0.012, -0.040);             // main receiver body
  box(steel, 0.008, 0.010, 0.142, -0.0205, 0.046, -0.020);       // left bolt rail
  box(steel, 0.008, 0.010, 0.142, 0.0205, 0.046, -0.020);        // right bolt rail
  box(steel, 0.006, 0.036, 0.105, -0.0275, 0.012, -0.050);       // left side plate (camera-facing)
  box(steel, 0.007, 0.018, 0.022, -0.0305, -0.002, -0.095);      // clip latch
  box(steel, 0.028, 0.008, 0.070, 0, 0.028, 0.068, 0.12, 0, 0);  // rear tang into the wrist
  box(steel, 0.010, 0.008, 0.012, -0.0310, 0.034, 0.020);        // bolt release nub
  // receiver pins on the camera-facing side
  cylX(steel, 0.0036, 0.0036, 0.006, 8, -0.0306, 0.024, -0.094);
  cylX(bright, 0.0036, 0.0036, 0.007, 8, -0.0308, -0.002, -0.096);
  cylX(steel, 0.0036, 0.0036, 0.006, 8, -0.0306, 0.022, 0.012);
  // ejection port (dark slot on the top right of the receiver)
  box(dark, 0.018, 0.004, 0.060, 0.009, 0.0445, -0.026);

  /* ---------------- barrel, gas cylinder, muzzle ---------------- */
  cylZ(steel, 0.0105, 0.0105, 0.55, 12, 0, 0, -0.390);
  cylZ(steel, 0.0128, 0.0132, 0.022, 12, 0, 0, -0.654);          // muzzle collar
  cylZ(bright, 0.0129, 0.0129, 0.004, 12, 0, 0, -0.6655);        // muzzle crown ring
  cylZ(steel, 0.0155, 0.0155, 0.19, 10, 0, -0.024, -0.535);      // gas cylinder
  cylZ(steel, 0.0175, 0.0175, 0.024, 10, 0, -0.024, -0.636);     // gas plug
  box(steel, 0.008, 0.008, 0.012, 0, -0.043, -0.628);            // gas plug lock
  box(steel, 0.014, 0.016, 0.044, 0, -0.048, -0.596);            // bayonet lug
  box(steel, 0.020, 0.008, 0.020, 0, -0.057, -0.588);            // bayonet lug lip
  // stacking swivel under the gas cylinder
  box(steel, 0.010, 0.010, 0.016, 0, -0.043, -0.548);
  steel.add(new THREE.TorusGeometry(0.008, 0.002, 5, 10), 0, -0.054, -0.548, 0, PI / 2, 0);

  /* ---------------- front sight (blade + protective ears) ---------------- */
  box(steel, 0.030, 0.058, 0.028, 0, 0.016, -0.614);
  box(bright, 0.007, 0.034, 0.012, 0, 0.059, -0.614);            // blade top at 0.076
  box(steel, 0.006, 0.042, 0.020, -0.0165, 0.057, -0.614, 0, 0, 0.10);
  box(steel, 0.006, 0.042, 0.020, 0.0165, 0.057, -0.614, 0, 0, -0.10);
  cylX(steel, 0.003, 0.003, 0.034, 8, 0, 0.010, -0.614);         // sight base cross pin

  /* ---------------- rear aperture sight ---------------- */
  box(steel, 0.046, 0.010, 0.062, 0, 0.054, -0.086);
  box(steel, 0.030, 0.012, 0.014, 0, 0.056, -0.100);
  steel.add(new THREE.TorusGeometry(0.013, 0.003, 6, 16), 0, R_SIGHT_Y, -0.100);
  box(steel, 0.006, 0.042, 0.024, -0.0285, 0.072, -0.098, 0, 0, 0.06);
  box(steel, 0.006, 0.042, 0.024, 0.0285, 0.072, -0.098, 0, 0, -0.06);
  cylX(steel, 0.010, 0.010, 0.034, 10, 0, 0.059, -0.064);        // elevation drum
  cylX(bright, 0.0085, 0.0085, 0.012, 10, -0.0245, 0.059, -0.064);
  cylX(bright, 0.0085, 0.0085, 0.012, 10, 0.0245, 0.059, -0.064);
  box(steel, 0.008, 0.008, 0.008, -0.024, 0.050, -0.066);        // pinion housing

  /* ---------------- trigger group + magazine housing ---------------- */
  box(steel, 0.021, 0.005, 0.090, 0, -0.083, -0.010);
  box(steel, 0.021, 0.038, 0.006, 0, -0.064, -0.055);
  box(steel, 0.021, 0.038, 0.006, 0, -0.064, 0.035);
  box(bright, 0.006, 0.026, 0.007, 0, -0.061, -0.018, 0.28, 0, 0);
  box(steel, 0.038, 0.026, 0.038, 0, -0.049, -0.086);
  box(steel, 0.042, 0.006, 0.044, 0, -0.063, -0.086);
  box(steel, 0.012, 0.006, 0.024, 0, -0.066, -0.086);

  /* ---------------- sling swivels + buttplate + stock hardware ---------------- */
  box(steel, 0.012, 0.010, 0.020, 0, -0.045, -0.482);
  steel.add(new THREE.TorusGeometry(0.010, 0.0022, 5, 10), 0, -0.056, -0.482, 0, PI / 2, 0);
  box(steel, 0.012, 0.012, 0.020, 0, -0.094, 0.150);
  steel.add(new THREE.TorusGeometry(0.011, 0.0022, 5, 10), 0, -0.110, 0.150, 0, PI / 2, 0);
  box(steel, 0.059, 0.134, 0.008, 0, -0.034, 0.2125);
  cylZ(bright, 0.004, 0.004, 0.006, 8, 0, 0.008, 0.217);
  cylZ(bright, 0.004, 0.004, 0.006, 8, 0, -0.076, 0.217);
  // stock cross-bolt & brass wrist pin (the rivet-like details visible from the left)
  cylX(bright, 0.0042, 0.0042, 0.060, 8, 0, -0.032, 0.092);
  cylX(brass, 0.0036, 0.0036, 0.049, 8, 0, -0.008, 0.058);
  // brass escutcheon / sling keeper on the stock's left side
  box(brass, 0.003, 0.012, 0.020, -0.0288, -0.100, 0.150);

  /* ---------------- leather sling hanging from the swivels ---------------- */
  strap.add(tubeGeometry([
    new THREE.Vector3(0.000, -0.064, -0.484),
    new THREE.Vector3(-0.012, -0.098, -0.470),
    new THREE.Vector3(-0.032, -0.136, -0.430),
    new THREE.Vector3(-0.048, -0.156, -0.360),
    new THREE.Vector3(-0.056, -0.164, -0.270),
    new THREE.Vector3(-0.055, -0.158, -0.170),
    new THREE.Vector3(-0.046, -0.142, -0.060),
    new THREE.Vector3(-0.030, -0.124, 0.045),
    new THREE.Vector3(-0.012, -0.110, 0.125),
    new THREE.Vector3(0.000, -0.106, 0.152),
  ], [0.0068, 0.0074, 0.0078, 0.0080, 0.0082, 0.0082, 0.0080, 0.0076, 0.0072, 0.0068], 6, 1.2, 2.2));
  // brass sling buckle / keeper
  box(brass, 0.022, 0.020, 0.012, -0.056, -0.164, -0.270, 0.15, 0, 0.12);
  box(brass, 0.014, 0.012, 0.008, -0.032, -0.140, -0.100, 0.25, 0, 0.1);

  /* ---------------- gloved left hand: palm under the forend, thumb left, fingers around the right ---------------- */
  // palm cradling the lower forend from below / left (leather back-of-hand stays visible)
  glove.add(new THREE.SphereGeometry(0.5, 10, 7), -0.018, -0.066, -0.414, 0.05, 0.04, 0.16, 0.090, 0.050, 0.124);
  // heel / back of the hand toward the camera-left
  glove.add(new THREE.SphereGeometry(0.5, 9, 6), -0.050, -0.074, -0.398, 0.10, 0.05, 0.30, 0.072, 0.056, 0.118);
  // wrist stub running into the cuff
  addCapsule(glove, 0.036, new THREE.Vector3(-0.050, -0.082, -0.352), new THREE.Vector3(-0.032, -0.094, -0.312));
  // thumb laid along the camera-side (left) wall of the forend, pointing toward the muzzle
  {
    const t0 = new THREE.Vector3(-0.056, -0.064, -0.392);
    const t1 = new THREE.Vector3(-0.048, -0.038, -0.404);
    const t2 = new THREE.Vector3(-0.040, -0.010, -0.418);
    const t3 = new THREE.Vector3(-0.032, 0.006, -0.434);
    addCapsule(glove, 0.0150, t0, t1);
    addCapsule(glove, 0.0136, t1, t2);
    addCapsule(glove, 0.0114, t2, t3);
    sphere(glove, 0.0144, t1.x, t1.y, t1.z, 1, 1, 1, 0, 0, 0, 8, 6);
    sphere(glove, 0.0124, t2.x, t2.y, t2.z, 1, 1, 1, 0, 0, 0, 8, 6);
  }
  // four fingers wrap around the right side of the lower forend
  {
    const fz = [-0.458, -0.428, -0.398, -0.368];
    const fr = [0.0116, 0.0122, 0.0116, 0.0104];
    for (let f = 0; f < 4; f++) {
      const z = fz[f], r = fr[f];
      const short = f === 3 ? 0.007 : 0;
      const p0 = new THREE.Vector3(0.010, -0.068, z);
      const p1 = new THREE.Vector3(0.034, -0.048, z);
      const p2 = new THREE.Vector3(0.040, -0.020, z);
      const p3 = new THREE.Vector3(0.032, 0.008 - short, z);
      addCapsule(glove, r, p0, p1);
      addCapsule(glove, r * 0.97, p1, p2);
      addCapsule(glove, r * 0.88, p2, p3);
      sphere(glove, r * 1.04, p1.x, p1.y, p1.z, 1, 1, 1, 0, 0, 0, 8, 6);
      sphere(glove, r * 0.96, p2.x, p2.y, p2.z, 1, 1, 1, 0, 0, 0, 8, 6);
    }
  }
  // dark leather wrist band (where the glove meets the cuff)
  gloveDark.add(tubeGeometry([
    new THREE.Vector3(-0.053, -0.079, -0.356),
    new THREE.Vector3(-0.045, -0.088, -0.340),
    new THREE.Vector3(-0.037, -0.096, -0.324),
  ], [0.0395, 0.0415, 0.0425], 10, 1.2, 1.5));
  // dark knuckle pad on the back of the hand (subtle seam detail)
  gloveDark.add(new THREE.SphereGeometry(0.5, 8, 5), -0.070, -0.072, -0.414, 0.10, 0.05, 0.30, 0.020, 0.044, 0.088);

  /* ---------------- olive sleeve + cuff, exiting bottom-right (starts behind the hand) ---------------- */
  sleeve.add(tubeGeometry([
    new THREE.Vector3(-0.030, -0.090, -0.310),
    new THREE.Vector3(-0.004, -0.100, -0.288),
    new THREE.Vector3(0.036, -0.118, -0.256),
    new THREE.Vector3(0.086, -0.142, -0.214),
    new THREE.Vector3(0.145, -0.172, -0.164),
    new THREE.Vector3(0.208, -0.206, -0.108),
    new THREE.Vector3(0.272, -0.244, -0.048),
    new THREE.Vector3(0.336, -0.286, 0.018),
    new THREE.Vector3(0.400, -0.330, 0.090),
  ], [0.038, 0.043, 0.041, 0.049, 0.046, 0.053, 0.051, 0.058, 0.063], 10, 1.6, 2.6));
  cuff.add(tubeGeometry([
    new THREE.Vector3(-0.052, -0.072, -0.338),
    new THREE.Vector3(-0.042, -0.082, -0.316),
    new THREE.Vector3(-0.030, -0.092, -0.294),
    new THREE.Vector3(-0.016, -0.102, -0.272),
  ], [0.043, 0.046, 0.048, 0.049], 10, 1.2, 2.0));
  // rolled hem at the cuff opening
  cuff.add(tubeGeometry([
    new THREE.Vector3(-0.018, -0.100, -0.274),
    new THREE.Vector3(-0.004, -0.110, -0.256),
  ], [0.0505, 0.053], 10, 1.0, 2.0));

  /* ---------------- assemble merged static meshes ---------------- */
  const markingGeo = new THREE.PlaneGeometry(0.050, 0.0165);
  const marking = new THREE.Mesh(markingGeo, mats.markingMat);
  marking.name = 'weapon-rifle-marking';
  marking.position.set(-0.03105, 0.0185, -0.066);
  marking.rotation.y = -PI / 2;
  marking.renderOrder = 2;
  marking.frustumCulled = false;
  root.add(marking);

  root.add(wood.build(mats.woodMat, 'weapon-rifle-wood'));
  root.add(steel.build(mats.steelMat, 'weapon-rifle-steel'));
  root.add(bright.build(mats.brightSteelMat, 'weapon-rifle-bright'));
  root.add(dark.build(mats.darkMat, 'weapon-rifle-dark'));
  root.add(brass.build(mats.brassMat, 'weapon-rifle-brass'));
  root.add(strap.build(mats.strapMat, 'weapon-rifle-sling'));
  root.add(glove.build(mats.gloveMat, 'weapon-rifle-glove'));
  root.add(gloveDark.build(mats.gloveDarkMat, 'weapon-rifle-glove-dark'));
  root.add(sleeve.build(mats.sleeveMat, 'weapon-rifle-sleeve'));
  root.add(cuff.build(mats.cuffMat, 'weapon-rifle-cuff'));

  /* ---------------- dynamic bolt group (bolt + charging handle + op-rod) ---------------- */
  const boltGroup = new THREE.Group();
  boltGroup.name = 'weapon-rifle-bolt';
  const bolt = new Batch();
  cylZ(bolt, 0.010, 0.010, 0.100, 10, 0, 0.047, -0.020);
  box(bolt, 0.016, 0.010, 0.032, 0, 0.056, 0.000);
  box(bolt, 0.036, 0.010, 0.020, -0.033, 0.024, -0.024);
  cylX(bolt, 0.0115, 0.0115, 0.030, 10, -0.060, 0.024, -0.024);
  sphere(bolt, 0.0128, -0.076, 0.024, -0.024, 1, 1, 1.2, 0, 0, 0, 10, 7);
  cylZ(bolt, 0.0055, 0.0055, 0.40, 8, -0.036, 0.004, -0.250);
  box(bolt, 0.012, 0.012, 0.024, -0.036, 0.004, -0.445);
  boltGroup.add(bolt.build(mats.brightSteelMat, 'weapon-rifle-bolt-mesh'));
  root.add(boltGroup);

  /* ---------------- reload-only en-bloc clip ---------------- */
  const clipGroup = new THREE.Group();
  clipGroup.name = 'weapon-rifle-clip';
  clipGroup.position.set(0, 0.072, -0.022);
  clipGroup.visible = false;
  const clipSteel = new Batch();
  const clipBrass = new Batch();
  box(clipSteel, 0.032, 0.026, 0.060, 0, 0, 0);
  box(clipSteel, 0.005, 0.032, 0.064, -0.0185, 0, 0);
  box(clipSteel, 0.005, 0.032, 0.064, 0.0185, 0, 0);
  box(clipSteel, 0.038, 0.004, 0.006, 0, 0.014, 0.030);
  cylZ(clipBrass, 0.0072, 0.0072, 0.012, 8, -0.0085, 0.0, 0.031);
  cylZ(clipBrass, 0.0072, 0.0072, 0.012, 8, 0.0085, 0.0, 0.031);
  clipGroup.add(clipSteel.build(mats.steelMat, 'weapon-rifle-clip-steel'));
  clipGroup.add(clipBrass.build(mats.brassMat, 'weapon-rifle-clip-brass'));
  root.add(clipGroup);

  const muzzleAnchor = new THREE.Object3D();
  muzzleAnchor.name = 'weapon-rifle-muzzle';
  muzzleAnchor.position.set(0, 0.0, R_MUZZLE_Z - 0.003);
  root.add(muzzleAnchor);

  return {
    key: 'rifle', root, muzzleAnchor, boltGroup, clipGroup,
    ejectOffset: new THREE.Vector3(0.038, 0.054, 0.583), // ejection port relative to the muzzle (gun-local)
    flashBase: { halo: 0.72, star: 0.60, core: 0.22, peak: 24 },
  };
}

/* ========================================================================== */
/* M1911 — steel slide, both hands, working slide / magazine / hammer          */
/* ========================================================================== */

function mountBatch(parent, batch, mat, name) {
  if (!batch.items.length) return null;
  const mesh = batch.build(mat, name);
  parent.add(mesh);
  return mesh;
}

function createPistol(mats) {
  const root = new THREE.Group();
  root.name = 'weapon-pistol';

  const steel = new Batch();       // frame, barrel, small controls
  const bright = new Batch();      // trigger, pins, screws
  const dark = new Batch();        // bore, seams
  const brass = new Batch();       // grip screws / lanyard loop
  const grip = new Batch();        // checkered walnut panels
  const glove = new Batch();
  const gloveDark = new Batch();
  const sleeve = new Batch();
  const cuff = new Batch();

  /* ---------------- static frame + barrel ---------------- */
  // grip frame core (raked back 19°)
  box(steel, 0.024, 0.104, 0.050, 0, -0.077, 0.042, -0.33, 0, 0);
  // frame body / dust cover under the slide
  box(steel, 0.025, 0.022, 0.160, 0, -0.020, -0.048);
  box(steel, 0.020, 0.012, 0.070, 0, -0.025, -0.104);
  box(steel, 0.012, 0.006, 0.040, 0, -0.033, -0.100);            // accessory rail
  cylZ(steel, 0.0062, 0.0062, 0.020, 8, 0, -0.024, -0.140);       // recoil spring plug
  box(steel, 0.0025, 0.006, 0.100, -0.0128, -0.009, -0.040);      // frame rails
  box(steel, 0.0025, 0.006, 0.100, 0.0128, -0.009, -0.040);
  // rear tang + beavertail
  box(steel, 0.018, 0.007, 0.030, 0, 0.002, 0.042, 0.12, 0, 0);
  // barrel (visible through the port when the slide is back)
  cylZ(steel, 0.0072, 0.0072, 0.142, 10, 0, 0.002, -0.082);
  cylZ(bright, 0.0078, 0.0078, 0.008, 10, 0, 0.002, -0.154);      // crown ring
  cylZ(dark, 0.0042, 0.0042, 0.003, 8, 0, 0.002, -0.1585);        // bore
  // trigger guard
  box(steel, 0.012, 0.004, 0.062, 0, -0.060, -0.012);
  box(steel, 0.012, 0.024, 0.006, 0, -0.048, -0.042);
  box(steel, 0.012, 0.012, 0.006, 0, -0.055, 0.018, 0.5, 0, 0);
  // trigger (curved blade + shoe)
  box(bright, 0.006, 0.024, 0.007, 0, -0.047, -0.012, 0.28, 0, 0);
  box(bright, 0.005, 0.007, 0.010, 0, -0.038, -0.016, 0.28, 0, 0);
  // left-side controls (camera-facing): slide stop, thumb safety, mag release
  cylX(bright, 0.0040, 0.0040, 0.006, 8, -0.0148, -0.020, -0.062);
  box(bright, 0.0032, 0.008, 0.038, -0.0152, -0.012, -0.048, 0.0, 0, 0);
  box(bright, 0.0034, 0.012, 0.024, -0.0156, 0.006, 0.006, -0.35, 0, 0);
  cylX(bright, 0.0042, 0.0042, 0.006, 8, -0.0158, 0.006, 0.018);
  box(bright, 0.0034, 0.007, 0.012, -0.0148, -0.030, 0.000);
  // grip panel (checkered walnut, sits proud of the steel frame; back/front straps remain steel)
  grip.add(new THREE.BoxGeometry(0.032, 0.076, 0.040), 0, -0.078, 0.041, -0.33, 0, 0);
  // grip screws (brass) through the panel - ends visible on the camera side
  cylX(brass, 0.0034, 0.0034, 0.037, 10, 0, -0.054, 0.034);
  cylX(brass, 0.0034, 0.0034, 0.037, 10, 0, -0.100, 0.050);
  // lanyard loop at the butt
  brass.add(new THREE.TorusGeometry(0.008, 0.0022, 5, 10), 0, -0.137, 0.066, 0.3, 0.2, 0);
  // dark magazine well mouth
  box(dark, 0.018, 0.006, 0.030, 0, -0.130, 0.060, -0.33, 0, 0);

  /* ---------------- the slide (dynamic group) ---------------- */
  const slideGroup = new THREE.Group();
  slideGroup.name = 'weapon-pistol-slide';
  const sSteel = new Batch();
  const sBright = new Batch();
  const sDark = new Batch();
  sSteel.add(loftGeometry([
    { z: 0.020, w: 0.0125, top: 0.0175, bottom: -0.0120, c: 0.5 },
    { z: -0.050, w: 0.0130, top: 0.0180, bottom: -0.0120, c: 0.5 },
    { z: -0.132, w: 0.0130, top: 0.0180, bottom: -0.0120, c: 0.5 },
    { z: -0.150, w: 0.0118, top: 0.0160, bottom: -0.0100, c: 0.55 },
  ]));
  // rear + front cocking serrations on both sides
  for (let i = 0; i < 6; i++) {
    const z = -0.014 + i * 0.0052;
    box(sSteel, 0.0016, 0.021, 0.0026, -0.0133, 0.003, z);
    box(sSteel, 0.0016, 0.021, 0.0026, 0.0133, 0.003, z);
  }
  for (let i = 0; i < 5; i++) {
    const z = -0.108 - i * 0.0050;
    box(sSteel, 0.0016, 0.019, 0.0024, -0.0133, 0.003, z);
    box(sSteel, 0.0016, 0.019, 0.0024, 0.0133, 0.003, z);
  }
  // rear sight: base + two posts with a notch (gap 8.8 mm, post tops at y=0.034)
  box(sSteel, 0.020, 0.003, 0.016, 0, 0.0195, 0.010);
  box(sSteel, 0.0038, 0.0155, 0.010, -0.0064, 0.0262, 0.010);
  box(sSteel, 0.0038, 0.0155, 0.010, 0.0064, 0.0262, 0.010);
  // front sight: base + bright blade (top at y=0.031)
  box(sSteel, 0.009, 0.003, 0.016, 0, 0.0195, -0.140);
  box(sBright, 0.0040, 0.0100, 0.0080, 0, 0.0260, -0.140);
  // ejection port (dark) + extractor line on the right side of the slide
  box(sDark, 0.0115, 0.0024, 0.030, 0.0062, 0.0181, -0.022);
  box(sBright, 0.0016, 0.004, 0.030, 0.0132, 0.008, -0.030);
  // front sight/bushing collar at the muzzle end
  cylZ(sBright, 0.0078, 0.0078, 0.006, 10, 0, 0.002, -0.1525);
  slideGroup.add(sSteel.build(mats.slideMat, 'weapon-pistol-slide-steel'));
  slideGroup.add(sBright.build(mats.brightSteelMat, 'weapon-pistol-slide-bright'));
  slideGroup.add(sDark.build(mats.darkMat, 'weapon-pistol-slide-dark'));
  root.add(slideGroup);

  /* ---------------- hammer (dynamic, cocked when ready) ---------------- */
  const hammerGroup = new THREE.Group();
  hammerGroup.name = 'weapon-pistol-hammer';
  hammerGroup.position.set(0, -0.008, 0.030);
  const hammer = new Batch();
  box(hammer, 0.0064, 0.020, 0.0085, 0, 0.012, 0.004, 0.18, 0, 0);
  box(hammer, 0.0085, 0.0060, 0.018, 0, 0.023, 0.013, 0.45, 0, 0);
  cylX(hammer, 0.0032, 0.0032, 0.010, 8, 0, 0.001, 0.000);
  hammerGroup.add(hammer.build(mats.brightSteelMat, 'weapon-pistol-hammer-mesh'));
  hammerGroup.rotation.x = 0.52;
  root.add(hammerGroup);

  /* ---------------- magazine (dynamic, drops during reload) ---------------- */
  const magGroup = new THREE.Group();
  magGroup.name = 'weapon-pistol-mag';
  const mSteel = new Batch();
  const mBrass = new Batch();
  box(mSteel, 0.021, 0.092, 0.036, 0, -0.072, 0.044, -0.33, 0, 0);
  box(mSteel, 0.028, 0.008, 0.052, 0, -0.124, 0.061, -0.33, 0, 0);
  box(mSteel, 0.028, 0.007, 0.014, 0, -0.118, 0.078, -0.33, 0, 0);
  cylZ(mBrass, 0.0046, 0.0046, 0.028, 8, -0.0056, -0.029, 0.034);
  cylZ(mBrass, 0.0046, 0.0046, 0.028, 8, 0.0056, -0.029, 0.034);
  magGroup.add(mSteel.build(mats.steelMat, 'weapon-pistol-mag-steel'));
  magGroup.add(mBrass.build(mats.brassMat, 'weapon-pistol-mag-brass'));
  root.add(magGroup);

  /* ---------------- both hands ---------------- */
  // RIGHT hand: palm on the right side of the grip, fingers wrapping the front strap, index along the frame
  glove.add(new THREE.SphereGeometry(0.5, 10, 7), 0.033, -0.082, 0.050, 0.12, 0.05, 0.18, 0.054, 0.078, 0.064);
  glove.add(new THREE.SphereGeometry(0.5, 9, 6), 0.032, -0.052, 0.056, 0.12, 0, 0.2, 0.050, 0.036, 0.046);
  addCapsule(glove, 0.032, new THREE.Vector3(0.043, -0.100, 0.072), new THREE.Vector3(0.060, -0.114, 0.086));
  {
    // right index finger along the trigger guard
    const a = new THREE.Vector3(0.031, -0.046, 0.052);
    const b = new THREE.Vector3(0.027, -0.040, 0.024);
    const c = new THREE.Vector3(0.018, -0.038, 0.002);
    const d = new THREE.Vector3(0.011, -0.042, -0.010);
    addCapsule(glove, 0.0108, a, b);
    addCapsule(glove, 0.0098, b, c);
    addCapsule(glove, 0.0086, c, d);
    sphere(glove, 0.0100, b.x, b.y, b.z, 1, 1, 1, 0, 0, 0, 8, 6);
    sphere(glove, 0.0092, c.x, c.y, c.z, 1, 1, 1, 0, 0, 0, 8, 6);
    // three fingers wrapping the front strap
    const ys = [-0.059, -0.079, -0.098];
    const rs = [0.0110, 0.0108, 0.0100];
    for (let f = 0; f < 3; f++) {
      const y = ys[f], r = rs[f];
      const p0 = new THREE.Vector3(0.034, y, 0.052);
      const p1 = new THREE.Vector3(0.022, y - 0.004, 0.078);
      const p2 = new THREE.Vector3(-0.002, y - 0.006, 0.086);
      const p3 = new THREE.Vector3(-0.017, y - 0.006, 0.074);
      addCapsule(glove, r, p0, p1);
      addCapsule(glove, r * 0.97, p1, p2);
      addCapsule(glove, r * 0.88, p2, p3);
      sphere(glove, r * 1.04, p1.x, p1.y, p1.z, 1, 1, 1, 0, 0, 0, 8, 6);
      sphere(glove, r * 0.95, p2.x, p2.y, p2.z, 1, 1, 1, 0, 0, 0, 8, 6);
    }
    // right thumb forward along the left side of the frame
    const t0 = new THREE.Vector3(0.028, -0.034, 0.040);
    const t1 = new THREE.Vector3(0.010, -0.024, 0.020);
    const t2 = new THREE.Vector3(-0.012, -0.020, 0.004);
    const t3 = new THREE.Vector3(-0.023, -0.020, -0.008);
    addCapsule(glove, 0.0124, t0, t1);
    addCapsule(glove, 0.0114, t1, t2);
    addCapsule(glove, 0.0098, t2, t3);
    sphere(glove, 0.0122, t1.x, t1.y, t1.z, 1, 1, 1, 0, 0, 0, 8, 6);
    sphere(glove, 0.0106, t2.x, t2.y, t2.z, 1, 1, 1, 0, 0, 0, 8, 6);
  }
  // LEFT hand: palm cupping the left side, fingers over the right hand's fingers, thumb along the frame
  glove.add(new THREE.SphereGeometry(0.5, 10, 7), -0.034, -0.084, 0.052, -0.12, 0, -0.18, 0.052, 0.076, 0.062);
  glove.add(new THREE.SphereGeometry(0.5, 9, 6), -0.038, -0.054, 0.060, -0.12, 0, -0.2, 0.046, 0.034, 0.044);
  addCapsule(glove, 0.031, new THREE.Vector3(-0.050, -0.100, 0.068), new THREE.Vector3(-0.062, -0.114, 0.082));
  {
    const ys = [-0.050, -0.068, -0.086, -0.103];
    const rs = [0.0114, 0.0110, 0.0104, 0.0096];
    for (let f = 0; f < 4; f++) {
      const y = ys[f], r = rs[f];
      const p0 = new THREE.Vector3(-0.038, y, 0.050);
      const p1 = new THREE.Vector3(-0.024, y - 0.006, 0.086);
      const p2 = new THREE.Vector3(0.000, y - 0.008, 0.094);
      const p3 = new THREE.Vector3(0.020, y - 0.006, 0.084);
      addCapsule(glove, r, p0, p1);
      addCapsule(glove, r * 0.97, p1, p2);
      addCapsule(glove, r * 0.88, p2, p3);
      sphere(glove, r * 1.04, p1.x, p1.y, p1.z, 1, 1, 1, 0, 0, 0, 8, 6);
      sphere(glove, r * 0.95, p2.x, p2.y, p2.z, 1, 1, 1, 0, 0, 0, 8, 6);
    }
    // left thumb along the frame (camera side), pointing forward under the slide
    const t0 = new THREE.Vector3(-0.036, -0.044, 0.042);
    const t1 = new THREE.Vector3(-0.031, -0.024, 0.014);
    const t2 = new THREE.Vector3(-0.025, -0.018, -0.014);
    const t3 = new THREE.Vector3(-0.021, -0.018, -0.030);
    addCapsule(glove, 0.0126, t0, t1);
    addCapsule(glove, 0.0116, t1, t2);
    addCapsule(glove, 0.0098, t2, t3);
    sphere(glove, 0.0124, t1.x, t1.y, t1.z, 1, 1, 1, 0, 0, 0, 8, 6);
    sphere(glove, 0.0106, t2.x, t2.y, t2.z, 1, 1, 1, 0, 0, 0, 8, 6);
  }
  // wrist bands / seams (darker leather)
  gloveDark.add(tubeGeometry([
    new THREE.Vector3(0.046, -0.100, 0.074), new THREE.Vector3(0.056, -0.112, 0.086),
  ], [0.038, 0.040], 10, 1.2, 1.5));
  gloveDark.add(tubeGeometry([
    new THREE.Vector3(-0.054, -0.101, 0.071), new THREE.Vector3(-0.063, -0.113, 0.083),
  ], [0.037, 0.039], 10, 1.2, 1.5));
  // subtle dark knuckle pads on the backs of both hands (low-profile, flush with the gloves)
  gloveDark.add(new THREE.SphereGeometry(0.5, 8, 5), -0.0595, -0.072, 0.062, -0.2, 0.1, -0.2, 0.014, 0.040, 0.058);
  gloveDark.add(new THREE.SphereGeometry(0.5, 8, 5), 0.0605, -0.072, 0.054, 0.15, -0.1, 0.15, 0.014, 0.040, 0.058);

  /* ---------------- sleeves: right → bottom-right, left → bottom-left ---------------- */
  sleeve.add(tubeGeometry([
    new THREE.Vector3(0.050, -0.104, 0.080),
    new THREE.Vector3(0.075, -0.132, 0.100),
    new THREE.Vector3(0.102, -0.168, 0.118),
    new THREE.Vector3(0.132, -0.212, 0.132),
    new THREE.Vector3(0.165, -0.262, 0.142),
    new THREE.Vector3(0.200, -0.318, 0.150),
  ], [0.036, 0.042, 0.040, 0.048, 0.046, 0.053], 10, 1.6, 2.6));
  sleeve.add(tubeGeometry([
    new THREE.Vector3(-0.056, -0.104, 0.076),
    new THREE.Vector3(-0.078, -0.130, 0.096),
    new THREE.Vector3(-0.100, -0.168, 0.114),
    new THREE.Vector3(-0.124, -0.214, 0.130),
    new THREE.Vector3(-0.148, -0.268, 0.142),
    new THREE.Vector3(-0.172, -0.330, 0.152),
  ], [0.035, 0.041, 0.039, 0.047, 0.045, 0.052], 10, 1.6, 2.6));
  cuff.add(tubeGeometry([
    new THREE.Vector3(0.044, -0.092, 0.072), new THREE.Vector3(0.052, -0.104, 0.082),
    new THREE.Vector3(0.062, -0.116, 0.092), new THREE.Vector3(0.074, -0.130, 0.102),
  ], [0.041, 0.043, 0.045, 0.046], 10, 1.2, 2.0));
  cuff.add(tubeGeometry([
    new THREE.Vector3(-0.050, -0.092, 0.068), new THREE.Vector3(-0.058, -0.104, 0.078),
    new THREE.Vector3(-0.068, -0.116, 0.088), new THREE.Vector3(-0.080, -0.130, 0.098),
  ], [0.040, 0.042, 0.044, 0.045], 10, 1.2, 2.0));

  /* ---------------- assemble ---------------- */
  mountBatch(root, steel, mats.steelMat, 'weapon-pistol-steel');
  mountBatch(root, bright, mats.brightSteelMat, 'weapon-pistol-bright');
  mountBatch(root, dark, mats.darkMat, 'weapon-pistol-dark');
  mountBatch(root, brass, mats.brassMat, 'weapon-pistol-brass');
  mountBatch(root, grip, mats.gripMat, 'weapon-pistol-grip');
  mountBatch(root, glove, mats.gloveMat, 'weapon-pistol-glove');
  mountBatch(root, gloveDark, mats.gloveDarkMat, 'weapon-pistol-glove-dark');
  mountBatch(root, sleeve, mats.sleeveMat, 'weapon-pistol-sleeve');
  mountBatch(root, cuff, mats.cuffMat, 'weapon-pistol-cuff');

  const muzzleAnchor = new THREE.Object3D();
  muzzleAnchor.name = 'weapon-pistol-muzzle';
  muzzleAnchor.position.set(0, 0.002, P_MUZZLE_Z);
  root.add(muzzleAnchor);

  return {
    key: 'pistol', root, muzzleAnchor, slideGroup, magGroup, hammerGroup,
    ejectOffset: new THREE.Vector3(0.014, 0.030, 0.138), // ejection port relative to muzzle (gun-local)
    flashBase: { halo: 0.44, star: 0.36, core: 0.15, peak: 12 },
  };
}

/* ========================================================================== */
/* Kukri — forward-curved blade, brass guard, checkered wooden grip            */
/* ========================================================================== */

function createKukri(mats) {
  const root = new THREE.Group();
  root.name = 'weapon-kukri';

  const wood = new Batch();
  const brass = new Batch();
  const glove = new Batch();
  const gloveDark = new Batch();
  const sleeve = new Batch();
  const cuff = new Batch();

  /* ---------------- blade: forged body + polished edge bevel ---------------- */
  const bladeGeo = buildKukriBlade();
  const bladeMesh = new THREE.Mesh(bladeGeo.body, mats.bladeMat);
  bladeMesh.name = 'weapon-kukri-blade';
  bladeMesh.frustumCulled = false;
  const edgeMesh = new THREE.Mesh(bladeGeo.edge, mats.edgeMat);
  edgeMesh.name = 'weapon-kukri-edge';
  edgeMesh.frustumCulled = false;
  root.add(bladeMesh, edgeMesh);

  /* ---------------- wooden handle (loft along Z, rotated to +Y) ---------------- */
  wood.add(loftGeometry([
    { z: -0.065, w: 0.0166, top: 0.0152, bottom: -0.0152, c: 0.6 },
    { z: -0.052, w: 0.0160, top: 0.0156, bottom: -0.0156, c: 0.6 },
    { z: -0.020, w: 0.0148, top: 0.0150, bottom: -0.0150, c: 0.6 },
    { z: 0.020, w: 0.0152, top: 0.0158, bottom: -0.0158, c: 0.6 },
    { z: 0.052, w: 0.0163, top: 0.0172, bottom: -0.0172, c: 0.6 },
    { z: 0.066, w: 0.0170, top: 0.0180, bottom: -0.0180, c: 0.6 },
  ], 1.4, 4.6), 0, -0.088, 0, -PI / 2, 0, 0);

  /* ---------------- brass furniture: pommel, ferrule, guard, bolster, rivets ---------------- */
  box(brass, 0.036, 0.009, 0.036, 0, -0.157, 0);                // pommel cap
  box(brass, 0.028, 0.006, 0.028, 0, -0.164, 0);                // pommel button
  brass.add(new THREE.TorusGeometry(0.008, 0.0018, 5, 10), 0, -0.172, 0);
  box(brass, 0.038, 0.009, 0.038, 0, -0.028, 0);                // ferrule
  box(brass, 0.064, 0.012, 0.024, 0, -0.018, 0);                // guard bar
  cylZ(brass, 0.0078, 0.0078, 0.024, 8, -0.030, -0.018, 0);     // guard quillon ends
  cylZ(brass, 0.0078, 0.0078, 0.024, 8, 0.030, -0.018, 0);
  box(brass, 0.030, 0.014, 0.026, 0, -0.006, 0);                // blade bolster
  box(brass, 0.036, 0.005, 0.030, 0, 0.003, 0);
  // handle rivets (run through the grip, heads visible on both sides)
  cylZ(brass, 0.0038, 0.0038, 0.039, 8, 0, -0.058, 0);
  cylZ(brass, 0.0038, 0.0038, 0.040, 8, 0, -0.086, 0);
  cylZ(brass, 0.0038, 0.0038, 0.040, 8, 0, -0.114, 0);

  /* ---------------- right hand gripping the handle (fingers across the front) ---------------- */
  glove.add(new THREE.SphereGeometry(0.5, 10, 7), 0.022, -0.095, 0.024, 0.10, 0.10, -0.12, 0.058, 0.076, 0.060);
  glove.add(new THREE.SphereGeometry(0.5, 9, 6), 0.023, -0.062, 0.030, 0.10, 0.05, -0.1, 0.048, 0.040, 0.044);
  addCapsule(glove, 0.031, new THREE.Vector3(0.034, -0.126, 0.038), new THREE.Vector3(0.050, -0.152, 0.062));
  {
    const ys = [-0.060, -0.078, -0.096, -0.114];
    const rs = [0.0112, 0.0116, 0.0112, 0.0102];
    for (let f = 0; f < 4; f++) {
      const y = ys[f], r = rs[f];
      const p0 = new THREE.Vector3(0.024, y, 0.014);
      const p1 = new THREE.Vector3(0.012, y, 0.034);
      const p2 = new THREE.Vector3(-0.010, y - 0.002, 0.034);
      const p3 = new THREE.Vector3(-0.026, y - 0.004, 0.022);
      addCapsule(glove, r, p0, p1);
      addCapsule(glove, r * 0.97, p1, p2);
      addCapsule(glove, r * 0.88, p2, p3);
      sphere(glove, r * 1.04, p1.x, p1.y, p1.z, 1, 1, 1, 0, 0, 0, 8, 6);
      sphere(glove, r * 0.96, p2.x, p2.y, p2.z, 1, 1, 1, 0, 0, 0, 8, 6);
    }
    // thumb wrapping the near/left side of the grip
    const t0 = new THREE.Vector3(0.020, -0.070, 0.024);
    const t1 = new THREE.Vector3(0.002, -0.056, 0.034);
    const t2 = new THREE.Vector3(-0.017, -0.050, 0.028);
    addCapsule(glove, 0.0128, t0, t1);
    addCapsule(glove, 0.0112, t1, t2);
    sphere(glove, 0.0126, t1.x, t1.y, t1.z, 1, 1, 1, 0, 0, 0, 8, 6);
  }
  // dark leather wrist band
  gloveDark.add(tubeGeometry([
    new THREE.Vector3(0.038, -0.128, 0.044), new THREE.Vector3(0.050, -0.148, 0.060),
  ], [0.037, 0.039], 10, 1.2, 1.5));
  gloveDark.add(new THREE.SphereGeometry(0.5, 8, 5), 0.060, -0.098, 0.038, 0.15, 0.1, -0.25, 0.014, 0.040, 0.066);

  /* ---------------- olive sleeve exiting bottom-right ---------------- */
  sleeve.add(tubeGeometry([
    new THREE.Vector3(0.044, -0.138, 0.050),
    new THREE.Vector3(0.064, -0.166, 0.074),
    new THREE.Vector3(0.088, -0.202, 0.102),
    new THREE.Vector3(0.116, -0.248, 0.136),
    new THREE.Vector3(0.148, -0.300, 0.174),
    new THREE.Vector3(0.184, -0.356, 0.216),
    new THREE.Vector3(0.224, -0.414, 0.262),
    new THREE.Vector3(0.268, -0.474, 0.312),
  ], [0.036, 0.042, 0.040, 0.048, 0.046, 0.053, 0.050, 0.057], 10, 1.6, 2.6));
  cuff.add(tubeGeometry([
    new THREE.Vector3(0.034, -0.128, 0.040), new THREE.Vector3(0.042, -0.140, 0.048),
    new THREE.Vector3(0.052, -0.154, 0.060), new THREE.Vector3(0.064, -0.170, 0.074),
  ], [0.041, 0.043, 0.045, 0.046], 10, 1.2, 2.0));
  cuff.add(tubeGeometry([
    new THREE.Vector3(0.064, -0.168, 0.072), new THREE.Vector3(0.078, -0.186, 0.086),
  ], [0.048, 0.050], 10, 1.0, 2.0));

  /* ---------------- assemble ---------------- */
  mountBatch(root, wood, mats.handleWoodMat, 'weapon-kukri-handle');
  mountBatch(root, brass, mats.brassMat, 'weapon-kukri-brass');
  mountBatch(root, glove, mats.gloveMat, 'weapon-kukri-glove');
  mountBatch(root, gloveDark, mats.gloveDarkMat, 'weapon-kukri-glove-dark');
  mountBatch(root, sleeve, mats.sleeveMat, 'weapon-kukri-sleeve');
  mountBatch(root, cuff, mats.cuffMat, 'weapon-kukri-cuff');

  const tipAnchor = new THREE.Object3D();
  tipAnchor.name = 'weapon-kukri-tip';
  tipAnchor.position.copy(K_TIP);
  root.add(tipAnchor);

  return { key: 'kukri', root, tipAnchor };
}

/* ========================================================================== */
/* Shared FX: muzzle flash sprites + point light, pooled smoke & brass casings */
/* ========================================================================== */

function makeCasingGeometry() {
  const profile = [
    [0.0, 0.0], [0.0054, 0.0], [0.0059, 0.0015], [0.0055, 0.004],
    [0.0052, 0.0065], [0.0052, 0.025], [0.0046, 0.030], [0.0043, 0.038],
    [0.0041, 0.040], [0.0, 0.040],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const geo = new THREE.LatheGeometry(profile, 8);
  geo.computeVertexNormals();
  return geo;
}

function createFx(group, mats, lowQuality) {
  const { glowTex, starTex, smokeTex } = mats.fx;

  /* ---------- muzzle flash: 3 additive sprites + point light at the active muzzle ---------- */
  const fxRoot = new THREE.Group();
  fxRoot.name = 'weapon-fx';
  group.add(fxRoot);
  const flashRoot = new THREE.Group();
  flashRoot.position.set(0, 0.003, -0.02);
  fxRoot.add(flashRoot);

  function makeFlashSprite(map, color, size, order) {
    const material = new THREE.SpriteMaterial({
      map, color, blending: THREE.AdditiveBlending, transparent: true,
      depthWrite: false, depthTest: true, opacity: 0, toneMapped: false, fog: false,
    });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(size, size, 1);
    sprite.renderOrder = order;
    sprite.visible = false;
    sprite.frustumCulled = false;
    flashRoot.add(sprite);
    return sprite;
  }
  const halo = makeFlashSprite(glowTex, 0xff8a2c, 0.72, 20);
  const star = makeFlashSprite(starTex, 0xffffff, 0.60, 21);
  const core = makeFlashSprite(glowTex, 0xfff4d2, 0.22, 22);

  const light = new THREE.PointLight(0xffb060, 0, 9, 2);
  light.name = 'weapon-muzzle-light';
  light.position.set(0, 0.01, -0.03);
  light.visible = false;
  light.castShadow = false;
  fxRoot.add(light);

  let flashT = 0;
  let flashScale = 1;
  let flashBase = { halo: 0.72, star: 0.60, core: 0.22, peak: 24 };

  function applyFlash(f) {
    if (f <= 0) {
      halo.visible = star.visible = core.visible = false;
      light.intensity = 0;
      light.visible = false;
      return;
    }
    const grow = 0.72 + 0.55 * (1 - f);
    halo.visible = star.visible = core.visible = true;
    halo.scale.set(flashBase.halo * grow * flashScale, flashBase.halo * grow * flashScale, 1);
    star.scale.set(flashBase.star * grow * flashScale, flashBase.star * grow * flashScale, 1);
    core.scale.set(flashBase.core * grow * flashScale, flashBase.core * grow * flashScale, 1);
    halo.material.opacity = Math.pow(f, 2.0) * 0.85;
    star.material.opacity = Math.pow(f, 1.25);
    core.material.opacity = Math.pow(f, 0.9);
    const peak = lowQuality ? flashBase.peak * 0.45 : flashBase.peak;
    light.intensity = peak * Math.pow(f, 1.9);
    light.visible = true;
  }

  function resetFlash() {
    flashT = 0;
    applyFlash(0);
  }

  /* ---------- muzzle smoke pool (group-space, so switches never teleport it) ---------- */
  const smokeCount = lowQuality ? 4 : 8;
  const smokeColors = [0xd8d0bc, 0xc9c0aa, 0xbfb49c, 0xe2dac6, 0xaca38f];
  const smokePool = [];
  for (let i = 0; i < smokeCount; i++) {
    const mat = new THREE.SpriteMaterial({
      map: smokeTex, color: 0xc9c0aa, transparent: true, opacity: 0,
      blending: THREE.NormalBlending, depthWrite: false, depthTest: true,
      toneMapped: true, fog: false, rotation: 0,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.visible = false;
    sprite.renderOrder = 10;
    sprite.frustumCulled = false;
    group.add(sprite);
    smokePool.push({
      sprite, mat, active: false, delay: 0, age: 0, life: 1,
      pos: new THREE.Vector3(), vel: new THREE.Vector3(),
      s0: 0.06, s1: 0.3, o0: 0.3, spin: 0, spin0: 0,
    });
  }
  let smokeCursor = 0;

  function spawnSmoke(origin, quat, cfg) {
    const count = cfg.count;
    const sc = cfg.scale;
    const spd = cfg.speed;
    const lifeK = cfg.lifeScale || 1;
    for (let i = 0; i < count; i++) {
      let slot = null;
      for (let k = 0; k < smokePool.length; k++) {
        const cand = smokePool[(smokeCursor + k) % smokePool.length];
        if (!cand.active) {
          slot = cand;
          smokeCursor = (smokeCursor + k + 1) % smokePool.length;
          break;
        }
      }
      if (!slot) {
        slot = smokePool[smokeCursor];
        smokeCursor = (smokeCursor + 1) % smokePool.length;
      }
      slot.active = true;
      slot.age = 0;
      slot.delay = i * 0.022 + Math.random() * 0.012;
      slot.life = (0.58 + Math.random() * 0.4) * lifeK;
      _v0.set(rand(-0.5, 0.5) * 0.022 * sc, (0.004 + Math.random() * 0.014) * sc, -0.035 - i * 0.016 * sc).applyQuaternion(quat);
      slot.pos.copy(origin).add(_v0);
      _v0.set((Math.random() - 0.3) * 0.16 * spd, (0.05 + Math.random() * 0.12) * spd, -(0.26 + Math.random() * 0.34) * spd).applyQuaternion(quat);
      slot.vel.copy(_v0);
      slot.s0 = (0.06 + Math.random() * 0.04) * sc;
      slot.s1 = (0.26 + Math.random() * 0.16) * sc;
      slot.o0 = 0.2 + Math.random() * 0.14;
      slot.spin = (Math.random() - 0.5) * 1.6;
      slot.spin0 = Math.random() * PI * 2;
      slot.mat.color.setHex(smokeColors[(Math.random() * smokeColors.length) | 0]);
      slot.mat.rotation = slot.spin0;
      slot.mat.opacity = 0;
      slot.sprite.position.copy(slot.pos);
      slot.sprite.scale.set(slot.s0, slot.s0, 1);
      slot.sprite.visible = false;
    }
  }

  /* ---------- brass casing pool (group-space free-flight + gravity) ---------- */
  const casingGeo = makeCasingGeometry();
  const casingMat = new THREE.MeshStandardMaterial({
    color: 0xd7b05a, roughness: 0.3, metalness: 0.72, flatShading: true,
    emissive: 0x3a2a0c, emissiveIntensity: 0.42,
  });
  const casingCount = lowQuality ? 3 : 6;
  const casings = [];
  for (let i = 0; i < casingCount; i++) {
    const mesh = new THREE.Mesh(casingGeo, casingMat);
    mesh.name = 'weapon-casing';
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    group.add(mesh);
    casings.push({
      mesh, active: false, age: 0, life: 0.8, baseScale: 1,
      pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: new THREE.Vector3(),
    });
  }

  function spawnCasing(origin, quat, ejectLocal, cfg) {
    let slot = null;
    for (const c of casings) {
      if (!c.active) { slot = c; break; }
    }
    if (!slot) {
      slot = casings[0];
      for (const c of casings) if (c.age > slot.age) slot = c;
    }
    slot.active = true;
    slot.age = 0;
    slot.life = cfg.life;
    slot.baseScale = cfg.scale;
    _v0.copy(ejectLocal);
    _v0.x += (Math.random() - 0.5) * 0.008;
    _v0.y += (Math.random() - 0.5) * 0.008;
    _v0.applyQuaternion(quat);
    slot.pos.copy(origin).add(_v0);
    const small = cfg.scale < 0.8;
    _v0.set(
      (small ? 0.26 : 0.20) + Math.random() * 0.32,
      (small ? 0.86 : 0.95) + Math.random() * 0.38,
      (small ? 0.08 : 0.10) + Math.random() * (small ? 0.18 : 0.24),
    ).applyQuaternion(quat);
    slot.vel.copy(_v0);
    slot.spin.set((Math.random() - 0.5) * 22, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 18);
    slot.mesh.position.copy(slot.pos);
    slot.mesh.rotation.set(Math.random() * 6.283, Math.random() * 6.283, Math.random() * 6.283);
    slot.mesh.scale.setScalar(slot.baseScale);
    slot.mesh.visible = true;
  }

  /* ---------- one shot: aim flash at the active muzzle, spawn smoke + casing ---------- */
  function shot({ origin, quat, eject, flash, smoke, casing }) {
    fxRoot.position.copy(origin);
    fxRoot.quaternion.copy(quat);
    flashBase = flash;
    flashT = FLASH_DURATION;
    flashScale = 0.86 + Math.random() * 0.34;
    star.material.rotation = Math.random() * PI * 2;
    core.material.rotation = Math.random() * PI * 2;
    halo.material.rotation = 0;
    flashRoot.position.set(rand(-0.5, 0.5) * 0.012, 0.003 + rand(-0.5, 0.5) * 0.008, -0.02);
    applyFlash(1);
    if (smoke && smoke.count > 0) spawnSmoke(origin, quat, smoke);
    if (casing) spawnCasing(origin, quat, eject, casing);
  }

  function update(dt) {
    if (flashT > 0) {
      flashT = Math.max(0, flashT - dt);
      applyFlash(flashT / FLASH_DURATION);
    }
    for (const puff of smokePool) {
      if (!puff.active) continue;
      if (puff.delay > 0) {
        puff.delay -= dt;
        if (puff.delay > 0) continue;
      }
      puff.age += dt;
      const t = puff.age / puff.life;
      if (t >= 1) {
        puff.active = false;
        puff.sprite.visible = false;
        continue;
      }
      const drag = Math.exp(-1.7 * dt);
      puff.vel.x *= drag;
      puff.vel.z *= drag;
      puff.vel.y += 0.04 * dt;
      puff.pos.addScaledVector(puff.vel, dt);
      const grow = 1 - Math.pow(1 - t, 2.4);
      const sc = lerp(puff.s0, puff.s1, grow);
      puff.sprite.position.copy(puff.pos);
      puff.sprite.scale.set(sc, sc, 1);
      puff.sprite.visible = true;
      puff.mat.rotation = puff.spin0 + puff.spin * puff.age;
      puff.mat.opacity = puff.o0 * Math.min(1, t / 0.1) * Math.pow(1 - t, 1.6);
    }
    for (const c of casings) {
      if (!c.active) continue;
      c.age += dt;
      if (c.age >= c.life) {
        c.active = false;
        c.mesh.visible = false;
        continue;
      }
      c.vel.y -= CASING_GRAVITY * dt;
      c.pos.addScaledVector(c.vel, dt);
      c.mesh.position.copy(c.pos);
      c.mesh.rotation.x += c.spin.x * dt;
      c.mesh.rotation.y += c.spin.y * dt;
      c.mesh.rotation.z += c.spin.z * dt;
      const fade = 1 - smoothstep(c.life - 0.09, c.life, c.age);
      c.mesh.scale.setScalar(Math.max(0.01, fade) * c.baseScale);
    }
  }

  return { shot, update, resetFlash };
}

/* ========================================================================== */
/* Kukri slash trail (group-space ribbon, warm-white additive, short)          */
/* ========================================================================== */

const K_MID = new THREE.Vector3(-0.062, 0.302, 0.0);
const TRAIL_MAX = 36;
const TRAIL_LIFE = 0.10;

function createTrail(group) {
  const verts = (TRAIL_MAX - 1) * 6;
  const pos = new Float32Array(verts * 3);
  const col = new Float32Array(verts * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setDrawRange(0, 0);
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending,
    depthWrite: false, depthTest: true, side: THREE.DoubleSide, toneMapped: false, fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'weapon-kukri-trail';
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 14;
  group.add(mesh);
  const samples = [];

  function clear() {
    samples.length = 0;
    mesh.visible = false;
    geo.setDrawRange(0, 0);
  }

  function push(tip, inner) {
    samples.push({ tip: tip.clone(), inner: inner.clone(), age: 0 });
    if (samples.length > TRAIL_MAX) samples.shift();
  }

  function update(dt) {
    for (const s of samples) s.age += dt;
    while (samples.length && samples[0].age > TRAIL_LIFE) samples.shift();
    const n = samples.length;
    if (n < 2) {
      mesh.visible = false;
      geo.setDrawRange(0, 0);
      return;
    }
    let o = 0;
    for (let i = 0; i < n - 1; i++) {
      const a = samples[i], b = samples[i + 1];
      const fa = Math.pow(clamp(1 - a.age / TRAIL_LIFE, 0, 1), 1.5);
      const fb = Math.pow(clamp(1 - b.age / TRAIL_LIFE, 0, 1), 1.5);
      // two triangles: (tipA, innerA, innerB) + (tipA, innerB, tipB)
      const quad = [
        [a.tip, fa], [a.inner, fa * 0.3], [b.inner, fb * 0.3],
        [a.tip, fa], [b.inner, fb * 0.3], [b.tip, fb],
      ];
      for (const [p, k] of quad) {
        pos[o * 3] = p.x; pos[o * 3 + 1] = p.y; pos[o * 3 + 2] = p.z;
        const kk = k * 0.42;
        col[o * 3] = kk; col[o * 3 + 1] = kk * 0.9; col[o * 3 + 2] = kk * 0.72;
        o++;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.setDrawRange(0, o);
    mesh.visible = true;
  }

  return { push, update, clear, mesh };
}

/* ========================================================================== */
/* Public factory — three weapon slots                                        */
/* ========================================================================== */

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

function swingOffsets(combo, s) {
  const key = SWING_KEYS[combo === 1 ? 1 : 0];
  const w = smoothstep(0, 0.22, s);
  const k = smoothstep(0.22, 0.56, s);
  const rec = 1 - smoothstep(0.68, 1.0, s);
  const out = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 6; i++) out[i] = (key.windup[i] * w * (1 - k) + key.strike[i] * k) * rec;
  return out;
}

export function createWeapon(camera, options = {}) {
  if (!camera || !camera.isObject3D || typeof camera.add !== 'function') {
    throw new TypeError('createWeapon(camera, options): camera must be a THREE.Object3D (e.g. PerspectiveCamera)');
  }
  const lowQuality = !!(options && options.lowQuality);

  const group = new THREE.Group();
  group.name = 'trenchline-weapon';
  camera.add(group);

  const mats = createMaterials();
  const rifle = createRifle(mats);
  const pistol = createPistol(mats);
  const kukri = createKukri(mats);
  const sets = { rifle, pistol, kukri };
  const SLOT_ORDER = ['rifle', 'pistol', 'kukri'];
  group.add(rifle.root, pistol.root, kukri.root);

  const fx = createFx(group, mats, lowQuality);
  const trail = createTrail(group);

  /* ------------------------------------------------------------------ */
  /* animation state                                                     */
  /* ------------------------------------------------------------------ */
  let activeSlot = 'rifle';
  let clock = 0;
  let adsBlend = 0;
  let sprintBlend = 0;
  let dipBlend = 0;

  let reloadingInternal = false;   // driven by startReload(duration)
  let reloadingExternal = false;   // driven by state.reloading + state.reloadProgress
  let reloadDuration = 1.9;
  let reloadElapsed = 0;

  let switchingInternal = false;   // setActive(type) → 0.32 s raise
  let switchingExternal = false;   // driven by state.switching + state.switchProgress
  let switchElapsed = SWITCH_TIME;

  let swayX = 0;
  let swayY = 0;

  const recPos = new THREE.Vector3();
  const recPosVel = new THREE.Vector3();
  const recRot = new THREE.Vector3();
  const recRotVel = new THREE.Vector3();

  let rifleBoltT = 0;
  let rifleBoltOffset = 0;
  let pistolSlideT = 0;
  let pistolSlideOffset = 0;
  let hammerDownT = 0;

  let landY = 0;
  let landVel = 0;
  let airY = 0;
  let prevGrounded = true;
  let prevVy = 0;

  const kukriSwing = { active: false, t: 0, dur: KUKRI_SWING_TIME, combo: 0 };
  let kukriComboNext = 0;

  /* ------------------------------------------------------------------ */
  /* slot management                                                     */
  /* ------------------------------------------------------------------ */
  function applyVisibility() {
    for (const key of SLOT_ORDER) sets[key].root.visible = (key === activeSlot);
  }

  function resetWeaponParts() {
    rifleBoltT = 0;
    rifleBoltOffset = 0;
    rifle.boltGroup.position.z = 0;
    rifle.clipGroup.visible = false;
    pistolSlideT = 0;
    pistolSlideOffset = 0;
    pistol.slideGroup.position.z = 0;
    hammerDownT = 0;
    pistol.magGroup.position.y = 0;
    pistol.magGroup.visible = true;
    pistol.hammerGroup.rotation.x = 0.52;
    kukriSwing.active = false;
    kukriSwing.t = 0;
    trail.clear();
  }

  function setActive(type, opts = {}) {
    if (!sets[type]) return activeSlot;
    const instant = !!(opts && opts.instant);
    // Re-selecting the same slot while idle is a no-op (avoids restarting a raise in progress).
    if (type === activeSlot && !instant && !switchingInternal && !switchingExternal) return activeSlot;
    activeSlot = type;
    applyVisibility();
    // the (new) weapon always arrives clean: no inherited aim / recoil / reload dip / sway
    adsBlend = 0;
    dipBlend = 0;
    recPos.set(0, 0, 0); recPosVel.set(0, 0, 0);
    recRot.set(0, 0, 0); recRotVel.set(0, 0, 0);
    swayX = 0; swayY = 0;
    airY = 0; landY = 0; landVel = 0;
    reloadingInternal = false;
    reloadingExternal = false;
    reloadElapsed = reloadDuration;
    kukriComboNext = 0;
    resetWeaponParts();
    fx.resetFlash();
    if (instant) {
      switchingInternal = false;
      switchingExternal = false;
      switchElapsed = SWITCH_TIME;
      update(0, {});
    } else {
      switchingInternal = true;
      switchingExternal = false;
      switchElapsed = 0;
      update(0, { switching: true, switchProgress: 0 });
    }
    return activeSlot;
  }

  function getActive() {
    return activeSlot;
  }

  /* ------------------------------------------------------------------ */
  /* reload (visual only)                                                */
  /* ------------------------------------------------------------------ */
  function startReload(duration) {
    if (activeSlot === 'kukri') return;
    reloadDuration = Number.isFinite(duration) ? clamp(duration, 0.3, 8) : 1.9;
    reloadElapsed = 0;
    reloadingInternal = true;
    reloadingExternal = false;
  }

  function finishReload() {
    reloadingInternal = false;
    reloadingExternal = false;
    reloadElapsed = reloadDuration;
  }

  /* ------------------------------------------------------------------ */
  /* fire() — guns: recoil + flash + smoke + casing; kukri: slash        */
  /* ------------------------------------------------------------------ */
  function triggerSwing(idx) {
    if (activeSlot !== 'kukri') return false;
    const explicit = idx === 0 || idx === 1;
    if (kukriSwing.active && !explicit && kukriSwing.t < 0.20) return false; // ignore mashing during wind-up
    const combo = explicit ? idx : kukriComboNext;
    kukriSwing.active = true;
    kukriSwing.t = 0;
    kukriSwing.dur = KUKRI_SWING_TIME;
    kukriSwing.combo = combo;
    kukriComboNext = 1 - combo;
    return true;
  }

  function melee(comboIndex = 0) {
    if (activeSlot !== 'kukri') return false;
    return triggerSwing(comboIndex === 1 ? 1 : 0);
  }

  function fire() {
    if (!group.visible) return false;
    if (activeSlot === 'kukri') return triggerSwing(undefined);
    const cur = sets[activeSlot];
    const adsK = 1 - 0.25 * adsBlend;
    // muzzle in group (≈camera) space from the current pose of the active weapon root
    _v1.copy(cur.muzzleAnchor.position).applyQuaternion(cur.root.quaternion).add(cur.root.position);
    const quat = cur.root.quaternion;
    if (activeSlot === 'rifle') {
      recPosVel.z += 1.30 * adsK;
      recPosVel.y += 0.40 * adsK;
      recPosVel.x += rand(-0.16, 0.16) * adsK;
      recRotVel.x += 1.70 * adsK;
      recRotVel.y += rand(-0.36, 0.36);
      recRotVel.z += rand(-0.55, 0.55);
      rifleBoltT = 0.15;
      fx.shot({
        origin: _v1, quat,
        eject: cur.ejectOffset,
        flash: cur.flashBase,
        smoke: { count: lowQuality ? 2 : 4, scale: 1.0, speed: 1.0, lifeScale: 1.0 },
        casing: { scale: 1.0, life: 0.8 },
      });
    } else {
      recPosVel.z += 0.95 * adsK;
      recPosVel.y += 0.28 * adsK;
      recPosVel.x += rand(-0.10, 0.10) * adsK;
      recRotVel.x += 1.45 * adsK;
      recRotVel.y += rand(-0.28, 0.28);
      recRotVel.z += rand(-0.42, 0.42);
      pistolSlideT = 0.135;
      hammerDownT = 0.045;
      fx.shot({
        origin: _v1, quat,
        eject: cur.ejectOffset,
        flash: cur.flashBase,
        smoke: { count: lowQuality ? 1 : 2, scale: 0.58, speed: 0.55, lifeScale: 0.72 },
        casing: { scale: 0.62, life: 0.7 },
      });
    }
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* update(dt, state)                                                   */
  /* ------------------------------------------------------------------ */
  function update(dt, state) {
    const s = state || {};
    dt = Number.isFinite(dt) ? clamp(dt, 0, 0.05) : 0.016;
    clock += dt;
    const time = Number.isFinite(s.time) ? s.time : clock;
    const p = POSE[activeSlot];
    const isKukri = activeSlot === 'kukri';
    const isPistol = activeSlot === 'pistol';

    /* ---- blend inputs ---- */
    const adsRaw = clamp(typeof s.ads === 'boolean' ? (s.ads ? 1 : 0) : finite(s.ads, 0), 0, 1);
    const sprintTarget = s.sprinting ? 1 : 0;
    sprintBlend = damp(sprintBlend, sprintTarget, 8, dt);
    if (Math.abs(sprintBlend - sprintTarget) < 0.001) sprintBlend = sprintTarget;

    /* ---- weapon raise: state.switching/switchProgress overrides the internal 0.32 s timer ---- */
    let swU = 1;
    let switchingNow = false;
    if (s.switching && Number.isFinite(s.switchProgress)) {
      swU = clamp(s.switchProgress, 0, 1);
      switchingExternal = swU < 1;
      switchingInternal = switchingExternal;
      switchElapsed = swU * SWITCH_TIME;
      switchingNow = switchingExternal;
    } else {
      switchingExternal = false;
      if (switchingInternal) {
        switchElapsed += dt;
        swU = clamp(switchElapsed / SWITCH_TIME, 0, 1);
        switchingNow = switchElapsed < SWITCH_TIME;
        if (!switchingNow) switchingInternal = false;
      } else {
        swU = 1;
      }
    }
    const sw = 1 - easeOutCubic(swU);   // 1 = still lowered, 0 = settled

    /* ---- ADS blend (kukri never ADS; suppressed until the raise has finished) ---- */
    const adsTarget = isKukri ? 0 : adsRaw * (switchingNow ? 0 : 1);
    adsBlend = damp(adsBlend, adsTarget, 13.5, dt);
    if (Math.abs(adsBlend - adsTarget) < 0.0006) adsBlend = adsTarget;

    /* ---- reload progress: external state wins, internal timer otherwise ---- */
    const extReload = !!(s.reloading && Number.isFinite(s.reloadProgress) && !isKukri);
    let rp = 0;
    let reloadActive = false;
    if (extReload) {
      rp = clamp(s.reloadProgress, 0, 1);
      reloadElapsed = rp * reloadDuration;
      reloadActive = rp < 1;
      reloadingExternal = reloadActive;
      if (!reloadActive) reloadingInternal = false;
    } else {
      reloadingExternal = false;
      if (reloadingInternal && !isKukri) {
        reloadElapsed += dt;
        rp = clamp(reloadElapsed / reloadDuration, 0, 1);
        reloadActive = reloadElapsed < reloadDuration;
        if (!reloadActive) reloadingInternal = false;
      } else if (isKukri) {
        reloadingInternal = false;
      }
    }
    const dipTarget = reloadActive
      ? smoothstep(0, isPistol ? 0.12 : 0.22, rp) * (1 - smoothstep(isPistol ? 0.86 : 0.80, 1, rp))
      : 0;
    dipBlend = damp(dipBlend, dipTarget, 16, dt);
    if (dipTarget === 0 && dipBlend < 0.0005) dipBlend = 0;

    /* ---- mouse-look lag (lookDX / lookDY are per-frame pixel deltas) ---- */
    const lookDX = finite(s.lookDX, 0);
    const lookDY = finite(s.lookDY, 0);
    const swayDecay = Math.exp(-9.5 * dt);
    swayX = clamp(swayX * swayDecay - clamp(lookDX, -90, 90) * 0.00065, -0.038, 0.038);
    swayY = clamp(swayY * swayDecay + clamp(lookDY, -90, 90) * 0.00055, -0.032, 0.032);

    /* ---- recoil springs (sub-stepped) ---- */
    if (dt > 0) {
      const sub = Math.max(1, Math.ceil(dt / 0.008));
      const h = dt / sub;
      for (let i = 0; i < sub; i++) {
        recPosVel.x += (-RECOIL_K * recPos.x - RECOIL_C * recPosVel.x) * h; recPos.x += recPosVel.x * h;
        recPosVel.y += (-RECOIL_K * recPos.y - RECOIL_C * recPosVel.y) * h; recPos.y += recPosVel.y * h;
        recPosVel.z += (-RECOIL_K * recPos.z - RECOIL_C * recPosVel.z) * h; recPos.z += recPosVel.z * h;
        recRotVel.x += (-RECOIL_RK * recRot.x - RECOIL_RC * recRotVel.x) * h; recRot.x += recRotVel.x * h;
        recRotVel.y += (-RECOIL_RK * recRot.y - RECOIL_RC * recRotVel.y) * h; recRot.y += recRotVel.y * h;
        recRotVel.z += (-RECOIL_RK * recRot.z - RECOIL_RC * recRotVel.z) * h; recRot.z += recRotVel.z * h;
      }
      recPos.x = clamp(recPos.x, -0.09, 0.09);
      recPos.y = clamp(recPos.y, -0.05, 0.07);
      recPos.z = clamp(recPos.z, -0.04, 0.085);
      recRot.x = clamp(recRot.x, -0.07, 0.13);
      recRot.y = clamp(recRot.y, -0.08, 0.08);
      recRot.z = clamp(recRot.z, -0.10, 0.10);
    }

    /* ---- jump / landing inertia (state.grounded, state.vy) ---- */
    const grounded = s.grounded === undefined ? true : !!s.grounded;
    const vy = finite(s.vy, 0);
    if (!grounded) {
      airY = damp(airY, clamp(-vy * 0.0032, -0.022, 0.018), 10, dt);
    } else {
      airY = damp(airY, 0, 12, dt);
      if (!prevGrounded && prevVy < -2.5) landVel -= clamp(-prevVy * 0.006, 0.0, 0.05);
    }
    if (dt > 0) {
      landVel += (-220 * landY - 20 * landVel) * dt;
      landY += landVel * dt;
      landY = clamp(landY, -0.05, 0.03);
    }
    prevGrounded = grounded;
    prevVy = vy;

    /* ---- per-weapon mechanical parts ---- */
    if (activeSlot === 'rifle') {
      // bolt: fire cycle + reload pull / hold / snap
      let boltTarget = 0;
      if (rifleBoltT > 0) {
        rifleBoltT = Math.max(0, rifleBoltT - dt);
        const u = 1 - rifleBoltT / 0.15;
        const shape = u < 0.32 ? u / 0.32 : 1 - smoothstep(0.32, 1, u);
        boltTarget = shape * 0.062;
      }
      if (reloadActive) {
        const pull = smoothstep(0.30, 0.42, rp) * (1 - smoothstep(0.58, 0.66, rp));
        boltTarget = Math.max(boltTarget, pull * 0.070);
      }
      rifleBoltOffset = damp(rifleBoltOffset, boltTarget, 42, dt);
      if (rifleBoltOffset < 0.00005 && boltTarget === 0) rifleBoltOffset = 0;
      rifle.boltGroup.position.z = rifleBoltOffset;
      // en-bloc clip: descends into the receiver, then pushes in
      let clipShow = false;
      if (reloadActive && rp > 0.09 && rp < 0.445) {
        clipShow = true;
        let off;
        if (rp < 0.24) off = lerp(0.135, 0.0, smoothstep(0.09, 0.24, rp));
        else if (rp < 0.345) off = 0;
        else off = lerp(0, -0.052, smoothstep(0.345, 0.445, rp));
        rifle.clipGroup.position.set(0, 0.072 + off, -0.022);
      }
      rifle.clipGroup.visible = clipShow;
    } else if (activeSlot === 'pistol') {
      // slide: fire cycle (0.135 s) + reload lock-back (0.10–0.215 → 0.84–0.925)
      let slideTarget = 0;
      if (pistolSlideT > 0) {
        pistolSlideT = Math.max(0, pistolSlideT - dt);
        const u = 1 - pistolSlideT / 0.135;
        const shape = u < 0.30 ? u / 0.30 : 1 - smoothstep(0.30, 1, u);
        slideTarget = shape * 0.036;
      }
      if (reloadActive) {
        const lock = smoothstep(0.10, 0.215, rp) * (1 - smoothstep(0.84, 0.925, rp));
        slideTarget = Math.max(slideTarget, lock * 0.036);
      }
      pistolSlideOffset = damp(pistolSlideOffset, slideTarget, 55, dt);
      if (pistolSlideOffset < 0.00005 && slideTarget === 0) pistolSlideOffset = 0;
      pistol.slideGroup.position.z = pistolSlideOffset;
      // hammer: drops for 20 ms on firing, otherwise cocked
      if (hammerDownT > 0) hammerDownT = Math.max(0, hammerDownT - dt);
      const cocked = hammerDownT > 0 ? 0 : 0.52;
      pistol.hammerGroup.rotation.x = damp(pistol.hammerGroup.rotation.x, cocked, 70, dt);
      // magazine: drops out (0.22–0.42), hidden (0.42–0.52), new mag rises (0.52–0.72) and seats
      let magOff = 0;
      let magShow = true;
      if (reloadActive) {
        if (rp < 0.22) {
          magOff = 0;
        } else if (rp < 0.42) {
          magOff = -0.11 * smoothstep(0.22, 0.40, rp);
        } else if (rp < 0.52) {
          magShow = false;
          magOff = -0.11;
        } else {
          magOff = -0.11 * (1 - smoothstep(0.52, 0.72, rp));
        }
      }
      pistol.magGroup.visible = magShow;
      pistol.magGroup.position.y = magOff;
    }

    /* ---- kukri swing clock ---- */
    let swing = null;
    if (isKukri) {
      if (kukriSwing.active) {
        kukriSwing.t += dt;
        if (kukriSwing.t >= kukriSwing.dur) {
          kukriSwing.t = kukriSwing.dur;
          kukriSwing.active = false;
        }
      }
      if (kukriSwing.active) swing = swingOffsets(kukriSwing.combo, kukriSwing.t / kukriSwing.dur);
    }

    /* ---- compose pose: hip ↔ ADS, sprint, reload dip, raise, bob, breath, sway, recoil, swing ---- */
    let px = lerp(p.hipPos[0], p.adsPos[0], adsBlend);
    let py = lerp(p.hipPos[1], p.adsPos[1], adsBlend);
    let pz = lerp(p.hipPos[2], p.adsPos[2], adsBlend);
    let rx = lerp(p.hipRot[0], p.adsRot[0], adsBlend);
    let ry = lerp(p.hipRot[1], p.adsRot[1], adsBlend);
    let rz = lerp(p.hipRot[2], p.adsRot[2], adsBlend);

    // sprint: lower & cant the weapon across the body
    const sp = sprintBlend * (1 - 0.9 * adsBlend) * (1 - 0.3 * dipBlend);
    px += p.sprintPos[0] * sp; py += p.sprintPos[1] * sp; pz += p.sprintPos[2] * sp;
    rx += p.sprintRot[0] * sp; ry += p.sprintRot[1] * sp; rz += p.sprintRot[2] * sp;
    const sprintBounce = Math.sin(time * 13.0) * 0.007 * sp;

    // reload: dip & tilt (rifle rolls toward the camera for clip insertion; pistol rolls for the mag swap)
    const d = dipBlend;
    const wobAmp = isPistol ? 0.7 : 1.0;
    const wob = reloadActive ? Math.sin(rp * PI * (isPistol ? 4.0 : 5.0)) * d * wobAmp : 0;
    px += p.reloadPos[0] * d;
    py += p.reloadPos[1] * d + Math.sin(rp * PI * 4.0) * 0.004 * d * wobAmp;
    pz += p.reloadPos[2] * d;
    rx += p.reloadRot[0] * d + wob * 0.012;
    ry += p.reloadRot[1] * d;
    rz += p.reloadRot[2] * d + wob * 0.035;

    // weapon raise from below (0.32 s)
    px += 0.02 * sw; py += -p.switchDrop * sw; pz += 0.05 * sw;
    rx += -0.42 * sw; ry += 0.10 * sw; rz += 0.16 * sw;

    // movement bob, idle breathing, mouse-look lag
    const speed = clamp(finite(s.speed, 0), 0, 10);
    const moveAmp = clamp(speed / 4.4, 0, 1.45);
    const loco = Math.max(moveAmp, sprintBlend * 0.8);
    const swingCalm = isKukri && kukriSwing.active ? 0.35 : 1;
    const bobScale = loco * p.bob * (1 - 0.72 * adsBlend) * (1 - 0.55 * dipBlend) * swingCalm;
    const phase = time * (7.6 + 0.8 * Math.min(loco, 1.5));
    const bobX = Math.sin(phase) * 0.0125 * bobScale;
    const bobY = Math.sin(phase * 2 + 0.6) * 0.0082 * bobScale;
    const bobRX = Math.sin(phase * 2 + 0.2) * 0.010 * bobScale;
    const bobRY = Math.sin(phase) * 0.014 * bobScale;
    const bobRZ = Math.sin(phase + 0.4) * 0.022 * bobScale;

    const breathScale = p.breath * (1 - 0.3 * Math.min(1, loco)) * (1 - 0.25 * dipBlend) * (1 - 0.86 * adsBlend) * swingCalm;
    const brX = Math.sin(time * 0.9) * 0.0018 * breathScale;
    const brY = Math.sin(time * 1.55 + 0.5) * 0.0032 * breathScale;
    const brRX = Math.sin(time * 1.55 + 1.1) * 0.0035 * breathScale;
    const brRZ = Math.sin(time * 0.8 + 0.3) * 0.0055 * breathScale;

    const swP = p.sway * (1 - 0.68 * adsBlend) * swingCalm;
    px += bobX + brX + swayX * 0.85 * swP;
    py += bobY + brY + sprintBounce + swayY * 0.8 * swP + airY + landY;
    rx += bobRX + brRX + swayY * 1.35 * swP + airY * 0.6 - landY * 1.6;
    ry += bobRY + swayX * 1.55 * swP;
    rz += bobRZ + brRZ - swayX * 0.85 * swP;

    // recoil kick
    px += recPos.x; py += recPos.y; pz += recPos.z;
    rx += recRot.x; ry += recRot.y; rz += recRot.z;

    // kukri slash offsets
    if (swing) {
      px += swing[0]; py += swing[1]; pz += swing[2];
      rx += swing[3]; ry += swing[4]; rz += swing[5];
    }

    const root = sets[activeSlot].root;
    root.position.set(px, py, pz);
    root.rotation.set(rx, ry, rz, 'XYZ');

    /* ---- kukri trail: sample tip + mid-blade in group space while the blade is sweeping ---- */
    if (isKukri && kukriSwing.active) {
      const tt = kukriSwing.t / kukriSwing.dur;
      if (tt > 0.33 && tt < 0.68) {
        const rq = kukri.root.quaternion;
        _v1.copy(K_TIP).applyQuaternion(rq).add(kukri.root.position);
        _v2.copy(K_MID).applyQuaternion(rq).add(kukri.root.position);
        trail.push(_v1, _v2);
      }
    }
    trail.update(dt);
    fx.update(dt);
  }

  /* ------------------------------------------------------------------ */
  /* muzzle / blade-tip world position (current pose, incl. recoil/swing) */
  /* ------------------------------------------------------------------ */
  function getMuzzleWorldPosition(target = new THREE.Vector3()) {
    camera.updateMatrixWorld();
    group.updateWorldMatrix(true, false);
    const set = sets[activeSlot];
    const anchor = activeSlot === 'kukri' ? set.tipAnchor : set.muzzleAnchor;
    return anchor.localToWorld(target);
  }

  function setVisible(visible) {
    group.visible = !!visible;
  }

  /* ---- initial pose for the default (rifle) slot ---- */
  applyVisibility();
  update(0, {});

  return {
    group,
    getActive,
    setActive,
    update,
    fire,
    melee,
    startReload,
    finishReload,
    getMuzzleWorldPosition,
    get isReloadingVisual() {
      return reloadingInternal || reloadingExternal;
    },
    get isSwitchingVisual() {
      return switchingInternal || switchingExternal;
    },
    setVisible,
  };
}
