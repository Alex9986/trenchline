// ============================================================================
// TRENCHLINE — src/world.js
// Procedural, fully code-drawn WWII battlefield: a ruined European street at
// dusk, a burning tank wreck, sandbag barricades, and a clock-tower church.
//
// Contract: buildWorld(scene, renderer, { lowQuality }) -> world API
//   { colliders, limits, zone, spawnPoints, raycast, segmentBlocked,
//     update, setZoneActive, reset }
//
// Everything here is procedural (geometry + CanvasTexture). No external assets,
// no DOM / HUD / camera / input / renderer.clearColor / toneMapping changes.
// ============================================================================
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const TAU = Math.PI * 2;
const LIMITS = Object.freeze({ minX: -7.15, maxX: 7.15, minZ: -61, maxZ: 31.5 });
const ZONE = Object.freeze({ x: 0, z: -45.5, radius: 6.0 });
const FOG_COLOR = 0xcdb18b;
const SUN_DIR = new THREE.Vector3(0.4, 0.265, -0.88).normalize();
const STONE_TILE = 0.3; // texture repeats per metre on world-space stone UVs

// ---------------------------------------------------------------------------
// Deterministic RNG + small math helpers
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let s = seed >>> 0;
  return function rng() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

const _euler = new THREE.Euler();
const _quat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();

/** Compose an instance matrix. Rotations use YXZ order (yaw, then tilt in facade plane). */
function M(px, py, pz, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _euler.set(rx, ry, rz, 'YXZ');
  _quat.setFromEuler(_euler);
  _pos.set(px, py, pz);
  _scl.set(sx, sy, sz);
  return new THREE.Matrix4().compose(_pos, _quat, _scl);
}

/** Scale BoxGeometry UVs so a shared texture tiles at a consistent world size. */
function tileBoxUV(geo, w, h, d, density = STONE_TILE) {
  const uv = geo.attributes.uv;
  const dims = [
    [d, h], [d, h],
    [w, d], [w, d],
    [w, h], [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < 4; i++) {
      const idx = f * 4 + i;
      uv.setXY(idx, uv.getX(idx) * dims[f][0] * density, uv.getY(idx) * dims[f][1] * density);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

// ---------------------------------------------------------------------------
// Canvas texture helpers
// ---------------------------------------------------------------------------
function rr(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function makeCanvasTexture(w, h, draw, { srgb = true, aniso = 4, clamp = false } = {}) {
  // Graceful headless fallback: no DOM -> 1x1 DataTexture so buildWorld can be
  // constructed / unit-tested under Node without a canvas implementation.
  if (typeof document === 'undefined') {
    const data = new Uint8Array([150, 132, 104, 255]);
    const t = new THREE.DataTexture(data, 1, 1);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    t.needsUpdate = true;
    return t;
  }
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  draw(ctx, w, h);
  const t = new THREE.CanvasTexture(cv);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

// ---- cobblestone street ----------------------------------------------------
function drawCobble(ctx, W, H) {
  const rnd = makeRng(731);
  ctx.fillStyle = '#463c31';
  ctx.fillRect(0, 0, W, H);
  let y = -18;
  while (y < H + 24) {
    const rh = 44 + rnd() * 26;
    let x = -34 - rnd() * 55;
    while (x < W + 34) {
      const rw = 50 + rnd() * 54;
      const v = 0.86 + rnd() * 0.34;
      const warm = rnd();
      const r = Math.round(126 * v + warm * 15);
      const g = Math.round(110 * v + warm * 9);
      const b = Math.round(86 * v + warm * 3);
      const pad = 2.2 + rnd() * 1.8;
      rr(ctx, x + pad, y + pad, rw - pad * 2, rh - pad * 2, 4 + rnd() * 6);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fill();
      // worn top light + dark lower lip
      ctx.strokeStyle = 'rgba(240,222,190,0.17)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x + pad + 6, y + pad + 3.5);
      ctx.lineTo(x + rw - pad - 6, y + pad + 3.5);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(20,16,12,0.32)';
      ctx.beginPath();
      ctx.moveTo(x + pad + 6, y + rh - pad - 3);
      ctx.lineTo(x + rw - pad - 6, y + rh - pad - 3);
      ctx.stroke();
      for (let k = 0; k < 5; k++) {
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(28,23,18,0.10)' : 'rgba(232,214,184,0.08)';
        ctx.beginPath();
        ctx.arc(x + 10 + rnd() * (rw - 20), y + 8 + rnd() * (rh - 16), 1.4 + rnd() * 5, 0, TAU);
        ctx.fill();
      }
      x += rw;
    }
    y += rh;
  }
  for (let i = 0; i < 11; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 40 + rnd() * 95;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, `rgba(${rnd() > 0.5 ? '28,23,17' : '176,152,122'},${0.07 + rnd() * 0.11})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  ctx.strokeStyle = 'rgba(22,18,13,0.36)';
  ctx.lineWidth = 1.25;
  for (let i = 0; i < 8; i++) {
    let cx = rnd() * W;
    let cy = rnd() * H;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let k = 0; k < 5; k++) {
      cx += (rnd() - 0.5) * 36;
      cy += 10 + rnd() * 22;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }
}

// ---- ashlar stone walls ----------------------------------------------------
function drawStone(ctx, W, H) {
  const rnd = makeRng(1914);
  ctx.fillStyle = '#4e463a';
  ctx.fillRect(0, 0, W, H);
  let y = -9;
  while (y < H + 12) {
    const rh = 32 + rnd() * 22;
    let x = -rnd() * 84 - 20;
    while (x < W + 20) {
      const rw = 54 + rnd() * 72;
      const v = 0.8 + rnd() * 0.32;
      const r = Math.round(178 * v);
      const g = Math.round(162 * v);
      const b = Math.round(138 * v);
      rr(ctx, x + 3, y + 3, rw - 6, rh - 6, 2 + rnd() * 4);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fill();
      ctx.fillStyle = 'rgba(255,240,214,0.14)';
      ctx.fillRect(x + 5, y + 3, rw - 10, 4);
      ctx.fillStyle = 'rgba(26,22,17,0.24)';
      ctx.fillRect(x + 5, y + rh - 8, rw - 10, 4);
      if (rnd() < 0.5) {
        ctx.fillStyle = 'rgba(42,35,27,0.34)';
        ctx.beginPath();
        ctx.arc(x + rw - 6, y + rh - 6, 5 + rnd() * 8, 0, TAU);
        ctx.fill();
      }
      for (let k = 0; k < 3; k++) {
        ctx.fillStyle = `rgba(42,35,26,${0.05 + rnd() * 0.08})`;
        ctx.beginPath();
        ctx.arc(x + 8 + rnd() * (rw - 16), y + 7 + rnd() * (rh - 14), 1 + rnd() * 3.5, 0, TAU);
        ctx.fill();
      }
      x += rw;
    }
    y += rh;
  }
  // soot / rain streaks
  for (let i = 0; i < 9; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H * 0.35;
    const w = 10 + rnd() * 30;
    const h = 60 + rnd() * 170;
    const gr = ctx.createLinearGradient(0, cy, 0, cy + h);
    gr.addColorStop(0, `rgba(32,28,22,${0.15 + rnd() * 0.13})`);
    gr.addColorStop(1, 'rgba(32,28,22,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx, cy, w, h);
  }
  for (let i = 0; i < 10; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 30 + rnd() * 72;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, `rgba(58,50,38,${0.11 + rnd() * 0.12})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  ctx.strokeStyle = 'rgba(28,24,18,0.4)';
  ctx.lineWidth = 1.3;
  for (let i = 0; i < 7; i++) {
    let cx = rnd() * W;
    let cy = rnd() * H;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let k = 0; k < 6; k++) {
      cx += (rnd() - 0.5) * 42;
      cy += 8 + rnd() * 24;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }
}

// ---- earth / dirt shoulder --------------------------------------------------
function drawEarth(ctx, W, H) {
  const rnd = makeRng(404);
  ctx.fillStyle = '#4b4133';
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 90; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 8 + rnd() * 42;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    const dark = rnd() > 0.5;
    gr.addColorStop(0, dark ? `rgba(30,26,20,${0.18 + rnd() * 0.2})` : `rgba(118,100,76,${0.12 + rnd() * 0.16})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  for (let i = 0; i < 130; i++) {
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(148,128,98,0.3)' : 'rgba(26,22,17,0.35)';
    const r = 1 + rnd() * 3.6;
    ctx.beginPath();
    ctx.ellipse(rnd() * W, rnd() * H, r, r * 0.7, rnd() * 3, 0, TAU);
    ctx.fill();
  }
}

// ---- timber / planks --------------------------------------------------------
function drawWood(ctx, W, H) {
  const rnd = makeRng(88);
  ctx.fillStyle = '#5e4831';
  ctx.fillRect(0, 0, W, H);
  const planks = 5;
  const pw = W / planks;
  for (let i = 0; i < planks; i++) {
    const v = 0.84 + rnd() * 0.32;
    ctx.fillStyle = `rgb(${Math.round(122 * v)},${Math.round(94 * v)},${Math.round(63 * v)})`;
    ctx.fillRect(i * pw + 1, 0, pw - 2, H);
    for (let k = 0; k < 22; k++) {
      const x = i * pw + 2 + rnd() * (pw - 4);
      ctx.strokeStyle = `rgba(${rnd() > 0.5 ? '34,24,15' : '172,134,88'},${0.1 + rnd() * 0.14})`;
      ctx.lineWidth = 0.8 + rnd() * 1.4;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.bezierCurveTo(x + (rnd() - 0.5) * 8, H * 0.33, x + (rnd() - 0.5) * 8, H * 0.66, x + (rnd() - 0.5) * 5, H);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(22,15,9,0.65)';
    ctx.fillRect(i * pw - 1, 0, 2.5, H);
    if (rnd() < 0.7) {
      const kx = i * pw + pw * 0.5 + (rnd() - 0.5) * 14;
      const ky = rnd() * H;
      ctx.strokeStyle = 'rgba(38,27,17,0.55)';
      ctx.lineWidth = 2;
      for (let r = 3; r < 12; r += 3) {
        ctx.beginPath();
        ctx.ellipse(kx, ky, r * 0.6, r, 0, 0, TAU);
        ctx.stroke();
      }
    }
  }
}

// ---- ammunition crates ------------------------------------------------------
function drawCrate(ctx, W, H) {
  const rnd = makeRng(771);
  ctx.fillStyle = '#8d724c';
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 5; i++) {
    const x = (i * W) / 5;
    const v = 0.85 + rnd() * 0.28;
    ctx.fillStyle = `rgb(${Math.round(152 * v)},${Math.round(124 * v)},${Math.round(84 * v)})`;
    ctx.fillRect(x + 1, 0, W / 5 - 2, H);
    for (let k = 0; k < 14; k++) {
      const gx = x + 3 + rnd() * (W / 5 - 6);
      ctx.strokeStyle = `rgba(${rnd() > 0.5 ? '50,36,22' : '202,168,114'},${0.1 + rnd() * 0.14})`;
      ctx.lineWidth = 1 + rnd();
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.bezierCurveTo(gx + (rnd() - 0.5) * 6, H * 0.3, gx + (rnd() - 0.5) * 6, H * 0.7, gx + (rnd() - 0.5) * 4, H);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(36,26,15,0.6)';
    ctx.fillRect(x - 1, 0, 2.5, H);
  }
  ctx.strokeStyle = '#6c5638';
  ctx.lineWidth = 26;
  ctx.strokeRect(13, 13, W - 26, H - 26);
  ctx.strokeStyle = 'rgba(212,182,132,0.22)';
  ctx.lineWidth = 3;
  ctx.strokeRect(25, 25, W - 50, H - 50);
  ctx.save();
  ctx.strokeStyle = '#7a6140';
  ctx.lineWidth = 22;
  ctx.beginPath();
  ctx.moveTo(28, H - 28);
  ctx.lineTo(W - 28, 28);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(30,22,13,0.5)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(28, H - 40);
  ctx.lineTo(W - 40, 28);
  ctx.stroke();
  ctx.restore();
  for (const [x, y] of [[22, 22], [W - 22, 22], [22, H - 22], [W - 22, H - 22], [W / 2, 22], [W / 2, H - 22]]) {
    ctx.fillStyle = '#2e2820';
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(220,200,160,0.35)';
    ctx.beginPath();
    ctx.arc(x - 1, y - 1, 1.5, 0, TAU);
    ctx.fill();
  }
  ctx.save();
  ctx.translate(W / 2, H / 2 - 4);
  ctx.rotate(-0.04);
  ctx.font = 'bold 40px "Arial Narrow", Impact, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(38,29,20,0.72)';
  ctx.fillText('AMMO', 0, 0);
  ctx.font = 'bold 19px "Arial Narrow", Impact, sans-serif';
  ctx.fillText('7.62 MM  ·  144 RDS', 0, 28);
  ctx.restore();
  for (let i = 0; i < 50; i++) {
    ctx.fillStyle = `rgba(30,22,14,${0.05 + rnd() * 0.12})`;
    ctx.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 10, 1 + rnd() * 3);
  }
}

// ---- roof tiles -------------------------------------------------------------
function drawRoof(ctx, W, H) {
  const rnd = makeRng(311);
  ctx.fillStyle = '#2e2a23';
  ctx.fillRect(0, 0, W, H);
  const rows = 9;
  const cols = 8;
  const tw = W / cols;
  const th = H / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = -1; c < cols + 1; c++) {
      const x = c * tw + (r % 2 ? tw * 0.5 : 0);
      const y = r * th;
      const v = 0.8 + rnd() * 0.42;
      ctx.fillStyle = `rgb(${Math.round(84 * v)},${Math.round(73 * v)},${Math.round(58 * v)})`;
      rr(ctx, x + 1, y + 1, tw - 2, th - 1, 3);
      ctx.fill();
      ctx.fillStyle = 'rgba(18,15,12,0.5)';
      ctx.fillRect(x + 1, y + th - 3, tw - 2, 3);
      ctx.fillStyle = 'rgba(206,182,146,0.1)';
      ctx.fillRect(x + 3, y + 2, tw - 8, 2);
    }
  }
  for (let i = 0; i < 14; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 14 + rnd() * 34;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, `rgba(${rnd() > 0.5 ? '82,86,56' : '40,36,28'},${0.12 + rnd() * 0.16})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
}

// ---- tattered crimson cloth -------------------------------------------------
function drawCloth(ctx, W, H) {
  const rnd = makeRng(617);
  ctx.fillStyle = '#7c2a22';
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(40,12,10,0.08)' : 'rgba(212,152,102,0.06)';
    ctx.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 8, 1 + rnd() * 3);
  }
  for (let x = 0; x < W; x += 18) {
    const a = Math.abs(Math.sin(x * 0.11 + rnd() * 0.4));
    const g = ctx.createLinearGradient(x, 0, x + 18, 0);
    g.addColorStop(0, 'rgba(20,6,5,0.34)');
    g.addColorStop(0.5, `rgba(196,96,68,${0.08 + a * 0.13})`);
    g.addColorStop(1, 'rgba(20,6,5,0.3)');
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, 18, H);
  }
  for (let i = 0; i < 14; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 18 + rnd() * 50;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, `rgba(28,14,10,${0.15 + rnd() * 0.22})`);
    g.addColorStop(1, 'rgba(28,14,10,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  ctx.strokeStyle = 'rgba(30,12,10,0.5)';
  ctx.lineWidth = 3;
  ctx.setLineDash([10, 7]);
  ctx.beginPath();
  ctx.moveTo(W * 0.5, 0);
  ctx.lineTo(W * 0.5, H);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.save();
  ctx.translate(W * 0.5, H * 0.46);
  ctx.rotate(-0.08);
  ctx.strokeStyle = 'rgba(226,204,170,0.5)';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(0, 0, 54, 0, TAU);
  ctx.stroke();
  ctx.fillStyle = 'rgba(226,204,170,0.52)';
  ctx.font = 'bold 66px Impact, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('V', 0, 5);
  ctx.restore();
  for (let i = 0; i < 10; i++) {
    ctx.fillStyle = 'rgba(22,14,10,0.36)';
    ctx.beginPath();
    ctx.ellipse(rnd() * W, rnd() * H, 3 + rnd() * 10, 2 + rnd() * 5, rnd() * 3, 0, TAU);
    ctx.fill();
  }
}

// ---- dirt decal (transparent) ----------------------------------------------
function drawDirt(ctx, W, H) {
  const rnd = makeRng(55);
  for (let i = 0; i < 26; i++) {
    const cx = W * 0.5 + (rnd() - 0.5) * W * 0.5;
    const cy = H * 0.5 + (rnd() - 0.5) * H * 0.5;
    const rad = 18 + rnd() * 48;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, `rgba(${58 + ((rnd() * 20) | 0)},${48 + ((rnd() * 16) | 0)},${34 + ((rnd() * 12) | 0)},${0.2 + rnd() * 0.28})`);
    g.addColorStop(1, 'rgba(60,50,36,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  for (let i = 0; i < 160; i++) {
    ctx.fillStyle = `rgba(40,32,22,${0.1 + rnd() * 0.2})`;
    ctx.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 4, 1 + rnd() * 3);
  }
}

// ---- dusk sky (equirect on a sky dome) --------------------------------------
function drawSky(ctx, W, H) {
  const rnd = makeRng(1944);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0.0, '#575143');
  g.addColorStop(0.15, '#756a58');
  g.addColorStop(0.3, '#9c886d');
  g.addColorStop(0.4, '#c2a27c');
  g.addColorStop(0.47, '#deb98c');
  g.addColorStop(0.5, '#eed1a4');
  g.addColorStop(0.54, '#d5b289');
  g.addColorStop(0.66, '#8d7b63');
  g.addColorStop(1.0, '#463f34');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // sun position matches SUN_DIR (azimuth ~24° right of -Z, elevation ~15°)
  const sx = W * 0.571;
  const sy = H * 0.4167;
  const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, W * 0.42);
  glow.addColorStop(0, 'rgba(255,244,212,0.98)');
  glow.addColorStop(0.05, 'rgba(255,226,170,0.88)');
  glow.addColorStop(0.2, 'rgba(248,202,138,0.56)');
  glow.addColorStop(0.5, 'rgba(224,176,116,0.24)');
  glow.addColorStop(0.8, 'rgba(204,154,102,0.08)');
  glow.addColorStop(1, 'rgba(200,150,100,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  const sd = ctx.createRadialGradient(sx, sy, 0, sx, sy, 30);
  sd.addColorStop(0, 'rgba(255,252,238,1)');
  sd.addColorStop(0.42, 'rgba(255,242,206,0.95)');
  sd.addColorStop(1, 'rgba(255,222,156,0)');
  ctx.fillStyle = sd;
  ctx.beginPath();
  ctx.arc(sx, sy, 32, 0, TAU);
  ctx.fill();

  // drifting smoke / cloud bands
  for (let i = 0; i < 40; i++) {
    const y = H * (0.1 + rnd() * 0.33);
    const x = rnd() * W;
    const w = 60 + rnd() * 260;
    const h = 8 + rnd() * 26;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((rnd() - 0.5) * 0.12);
    const cg = ctx.createRadialGradient(0, 0, 0, 0, 0, w);
    const dark = rnd() < 0.55;
    cg.addColorStop(0, dark ? `rgba(56,50,42,${0.1 + rnd() * 0.16})` : `rgba(240,208,166,${0.08 + rnd() * 0.14})`);
    cg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.ellipse(0, 0, w, h, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  const banks = [
    [W * 0.12, H * 0.2, W * 0.26, 0.24],
    [W * 0.9, H * 0.26, W * 0.22, 0.2],
    [W * 0.34, H * 0.12, W * 0.18, 0.18],
    [W * 0.64, H * 0.07, W * 0.2, 0.15],
  ];
  for (const [cx, cy, rad, a] of banks) {
    const sg = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    sg.addColorStop(0, `rgba(46,42,36,${a})`);
    sg.addColorStop(1, 'rgba(46,42,36,0)');
    ctx.fillStyle = sg;
    ctx.fillRect(0, 0, W, H);
  }

  // hazy distant ridge line just above the horizon
  for (let layer = 0; layer < 2; layer++) {
    ctx.beginPath();
    ctx.moveTo(0, H * 0.5 + 2);
    const base = H * (0.478 + layer * 0.012);
    let x = 0;
    while (x <= W) {
      const y = base - Math.sin(x * 0.006 + layer * 2.1) * H * 0.013 - rnd() * H * 0.014;
      ctx.lineTo(x, y);
      x += 16 + rnd() * 26;
    }
    ctx.lineTo(W, H * 0.53);
    ctx.lineTo(0, H * 0.53);
    ctx.closePath();
    ctx.fillStyle = layer === 0 ? 'rgba(120,101,76,0.55)' : 'rgba(86,73,55,0.72)';
    ctx.fill();
  }
  const hz = ctx.createLinearGradient(0, H * 0.44, 0, H * 0.57);
  hz.addColorStop(0, 'rgba(230,194,148,0)');
  hz.addColorStop(0.5, 'rgba(230,194,148,0.34)');
  hz.addColorStop(1, 'rgba(230,194,148,0)');
  ctx.fillStyle = hz;
  ctx.fillRect(0, H * 0.44, W, H * 0.13);
}

// ---- tower clock face -------------------------------------------------------
function drawClock(ctx, W, H) {
  const rnd = makeRng(1259);
  const cx = W / 2;
  const cy = H / 2;
  const R = 122;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, TAU);
  ctx.fillStyle = '#cbb992';
  ctx.fill();
  const g = ctx.createRadialGradient(cx - 25, cy - 30, 10, cx, cy, R);
  g.addColorStop(0, 'rgba(246,232,196,0.65)');
  g.addColorStop(0.7, 'rgba(196,174,130,0.2)');
  g.addColorStop(1, 'rgba(70,58,40,0.55)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#3a3125';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.arc(cx, cy, R - 5, 0, TAU);
  ctx.stroke();
  for (let i = 0; i < 60; i++) {
    const a = (i * TAU) / 60;
    const r0 = i % 5 === 0 ? 96 : 104;
    const r1 = 112;
    ctx.strokeStyle = '#3b3226';
    ctx.lineWidth = i % 5 === 0 ? 4 : 1.8;
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(a) * r0, cy - Math.cos(a) * r0);
    ctx.lineTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1);
    ctx.stroke();
  }
  ctx.fillStyle = '#2f281e';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 25px Georgia, "Times New Roman", serif';
  const nums = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
  for (let i = 0; i < 12; i++) {
    const a = (i * TAU) / 12;
    ctx.save();
    ctx.translate(cx + Math.sin(a) * 82, cy - Math.cos(a) * 82);
    ctx.rotate(a);
    ctx.fillText(nums[i], 0, 0);
    ctx.restore();
  }
  // hands frozen at 5:42 — the dusk of the last offensive
  const hAng = ((5 + 42 / 60) * TAU) / 12;
  const mAng = (42 * TAU) / 60;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#221d16';
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(cx - Math.sin(hAng) * 10, cy + Math.cos(hAng) * 10);
  ctx.lineTo(cx + Math.sin(hAng) * 52, cy - Math.cos(hAng) * 52);
  ctx.stroke();
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(cx - Math.sin(mAng) * 12, cy + Math.cos(mAng) * 12);
  ctx.lineTo(cx + Math.sin(mAng) * 86, cy - Math.cos(mAng) * 86);
  ctx.stroke();
  ctx.fillStyle = '#2a241c';
  ctx.beginPath();
  ctx.arc(cx, cy, 10, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(40,32,22,0.45)';
  ctx.lineWidth = 1.5;
  for (let k = 0; k < 4; k++) {
    let x = cx - 70 + rnd() * 140;
    let y = cy - 70 + rnd() * 140;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let j = 0; j < 4; j++) {
      x += (rnd() - 0.5) * 30;
      y += 10 + rnd() * 20;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 6; i++) {
    const gr = ctx.createRadialGradient(cx + (rnd() - 0.5) * 180, cy + (rnd() - 0.5) * 180, 0, cx, cy, 60);
    gr.addColorStop(0, 'rgba(40,32,22,0.18)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(0, 0, W, H);
  }
}

// ---- rose window ------------------------------------------------------------
function drawRose(ctx, W, H) {
  const cx = W / 2;
  const cy = H / 2;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#17130f';
  ctx.beginPath();
  ctx.arc(cx, cy, 124, 0, TAU);
  ctx.fill();
  const cols = ['#b7803a', '#9a8b46', '#a5522d', '#c49b52', '#6d7a58'];
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a);
    ctx.fillStyle = cols[i % cols.length];
    ctx.beginPath();
    ctx.ellipse(0, -64, 25, 45, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#2a241b';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -64, 9, 0, TAU);
    ctx.fillStyle = '#d8b56c';
    ctx.fill();
    ctx.restore();
  }
  ctx.strokeStyle = '#9c8a6d';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, 111, 0, TAU);
  ctx.stroke();
  ctx.fillStyle = '#b08c4a';
  ctx.beginPath();
  ctx.arc(cx, cy, 20, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#2a241b';
  ctx.lineWidth = 5;
  ctx.stroke();
}

// ---- tall stained-glass window ----------------------------------------------
function drawStained(ctx, W, H) {
  const rnd = makeRng(902);
  ctx.fillStyle = '#17130f';
  ctx.fillRect(0, 0, W, H);
  const cols = ['#c08a3c', '#9c8e44', '#aa5a2d', '#d0aa5e', '#6e7a55', '#b57a35', '#8b7a3c'];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 3; c++) {
      const x = 7 + c * 39;
      const y = 7 + r * 41;
      ctx.fillStyle = cols[Math.floor(rnd() * cols.length)];
      rr(ctx, x, y, 32, 34, 2);
      ctx.fill();
      const g = ctx.createLinearGradient(x, y, x + 32, y + 34);
      g.addColorStop(0, 'rgba(255,236,180,0.35)');
      g.addColorStop(0.6, 'rgba(255,220,150,0.05)');
      g.addColorStop(1, 'rgba(20,12,8,0.35)');
      ctx.fillStyle = g;
      rr(ctx, x, y, 32, 34, 2);
      ctx.fill();
    }
  }
  ctx.strokeStyle = '#17130f';
  ctx.lineWidth = 5;
  ctx.strokeRect(2, 2, W - 4, H - 4);
  ctx.beginPath();
  ctx.moveTo(W / 2, 0);
  ctx.lineTo(W / 2, H);
  ctx.moveTo(0, H * 0.34);
  ctx.lineTo(W, H * 0.34);
  ctx.moveTo(0, H * 0.67);
  ctx.lineTo(W, H * 0.67);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(40,32,22,0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(W / 2, 84, 20, 0, TAU);
  ctx.stroke();
}

// ---- "07" turret / hull stencil ---------------------------------------------
function drawTankMark(ctx, W, H) {
  const rnd = makeRng(70);
  ctx.clearRect(0, 0, W, H);
  ctx.font = '900 128px Impact, "Arial Black", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e8dfc9';
  ctx.fillText('07', W / 2, H / 2 + 8);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillRect(0, H * 0.45, W, 7);
  ctx.fillRect(0, H * 0.64, W, 5);
  for (let i = 0; i < 46; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.25 + rnd() * 0.45})`;
    ctx.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 8, 2 + rnd() * 5);
  }
  ctx.globalCompositeOperation = 'source-over';
}

// ---- particle sprites --------------------------------------------------------
function drawSmoke(ctx, W, H) {
  const rnd = makeRng(42);
  ctx.clearRect(0, 0, W, H);
  for (let i = 0; i < 28; i++) {
    const a = rnd() * TAU;
    const rad0 = rnd() * 32;
    const cx = 64 + Math.cos(a) * rad0;
    const cy = 64 + Math.sin(a) * rad0;
    const rad = 18 + rnd() * 22;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, `rgba(255,255,255,${0.18 + rnd() * 0.16})`);
    g.addColorStop(0.6, 'rgba(255,255,255,0.07)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
}

function drawEmber(ctx, W, H) {
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.22, 'rgba(255,224,170,0.95)');
  g.addColorStop(0.55, 'rgba(255,140,60,0.5)');
  g.addColorStop(1, 'rgba(255,90,20,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
}

function drawAsh(ctx, W, H) {
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 15);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);
}

function drawFlame(ctx, W, H) {
  const rnd = makeRng(303);
  ctx.clearRect(0, 0, W, H);
  // main body
  let g = ctx.createRadialGradient(64, 86, 4, 64, 72, 62);
  g.addColorStop(0, 'rgba(255,250,222,1)');
  g.addColorStop(0.2, 'rgba(255,216,130,0.96)');
  g.addColorStop(0.48, 'rgba(255,138,46,0.72)');
  g.addColorStop(0.8, 'rgba(196,62,18,0.24)');
  g.addColorStop(1, 'rgba(120,30,10,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(64, 78, 50, 58, 0, 0, TAU);
  ctx.fill();
  // licking tongues
  for (let i = 0; i < 9; i++) {
    const cx = 64 + (rnd() - 0.5) * 48;
    const cy = 56 - rnd() * 34;
    const rad = 10 + rnd() * 15;
    const tg = ctx.createRadialGradient(cx, cy + 8, 0, cx, cy, rad);
    tg.addColorStop(0, 'rgba(255,236,170,0.9)');
    tg.addColorStop(0.5, 'rgba(255,146,54,0.55)');
    tg.addColorStop(1, 'rgba(200,60,14,0)');
    ctx.fillStyle = tg;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rad * 0.62, rad * 1.5, (rnd() - 0.5) * 0.5, 0, TAU);
    ctx.fill();
  }
  // dark smoke wisps at the top
  for (let i = 0; i < 5; i++) {
    const cx = 62 + (rnd() - 0.5) * 30;
    const cy = 26 + rnd() * 16;
    const sg = ctx.createRadialGradient(cx, cy, 0, cx, cy, 22);
    sg.addColorStop(0, 'rgba(60,48,36,0.22)');
    sg.addColorStop(1, 'rgba(60,48,36,0)');
    ctx.fillStyle = sg;
    ctx.fillRect(0, 0, W, H);
  }
}

function drawBeam(ctx, W, H) {
  ctx.clearRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.16)');
  g.addColorStop(0.75, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0.95)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // vertical streaks
  const rnd = makeRng(120);
  for (let i = 0; i < 12; i++) {
    const x = rnd() * W;
    const g2 = ctx.createLinearGradient(0, 0, 0, H);
    g2.addColorStop(0, 'rgba(255,255,255,0)');
    g2.addColorStop(0.7, 'rgba(255,255,255,0)');
    g2.addColorStop(1, `rgba(255,255,255,${0.15 + rnd() * 0.2})`);
    ctx.fillStyle = g2;
    ctx.fillRect(x, 0, 1 + rnd() * 2, H);
  }
}

function createTextures(aniso, low) {
  const S = low ? 256 : 512;
  const T = {};
  T.cobble = makeCanvasTexture(S, S, drawCobble, { aniso });
  T.cobble.repeat.set(5, 34);
  T.stone = makeCanvasTexture(S, S, drawStone, { aniso });
  T.stone.repeat.set(STONE_TILE, STONE_TILE);
  T.earth = makeCanvasTexture(256, 256, drawEarth, { aniso });
  T.earth.repeat.set(10, 18);
  T.wood = makeCanvasTexture(256, 256, drawWood, { aniso });
  T.crate = makeCanvasTexture(256, 256, drawCrate, { aniso });
  T.roof = makeCanvasTexture(256, 256, drawRoof, { aniso });
  T.roof.repeat.set(3, 5);
  T.cloth = makeCanvasTexture(256, 256, drawCloth, { aniso });
  T.sky = makeCanvasTexture(1024, 512, drawSky, { aniso: 1, clamp: true });
  T.sky.wrapS = THREE.RepeatWrapping;
  T.sky.wrapT = THREE.ClampToEdgeWrapping;
  T.clock = makeCanvasTexture(256, 256, drawClock, { aniso, clamp: true });
  T.rose = makeCanvasTexture(256, 256, drawRose, { aniso, clamp: true });
  T.stained = makeCanvasTexture(128, 256, drawStained, { aniso, clamp: true });
  T.tankMark = makeCanvasTexture(256, 160, drawTankMark, { aniso, clamp: true });
  T.smoke = makeCanvasTexture(128, 128, drawSmoke, { srgb: false, clamp: true });
  T.flame = makeCanvasTexture(128, 128, drawFlame, { clamp: true });
  T.ember = makeCanvasTexture(32, 32, drawEmber, { srgb: false, clamp: true });
  T.ash = makeCanvasTexture(32, 32, drawAsh, { srgb: false, clamp: true });
  T.beam = makeCanvasTexture(32, 256, drawBeam, { clamp: true });
  T.dirt = makeCanvasTexture(256, 256, drawDirt, { clamp: true });
  return T;
}

// ---------------------------------------------------------------------------
// GPU point particles (CPU simulated, soft additive / alpha sprites)
// ---------------------------------------------------------------------------
function makePointsMaterial(texture, { additive = false, opacity = 1, maxSize = 220, scale = 700 } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      map: { value: texture },
      uOpacity: { value: opacity },
      uScale: { value: scale },
      uMaxSize: { value: maxSize },
    },
    vertexShader: [
      'attribute float aSize;',
      'attribute float aAlpha;',
      'attribute vec3 aColor;',
      'varying float vAlpha;',
      'varying vec3 vColor;',
      'uniform float uScale;',
      'uniform float uMaxSize;',
      'void main() {',
      '  vAlpha = aAlpha;',
      '  vColor = aColor;',
      '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
      '  gl_Position = projectionMatrix * mv;',
      '  gl_PointSize = clamp(aSize * (uScale / max(0.4, -mv.z)), 0.0, uMaxSize);',
      '}',
    ].join('\n'),
    fragmentShader: [
      'uniform sampler2D map;',
      'uniform float uOpacity;',
      'varying float vAlpha;',
      'varying vec3 vColor;',
      // NOTE: Three r187 already injects <tonemapping_pars_fragment> and
      // <colorspace_pars_fragment> into ShaderMaterial prefixes — including them
      // again here redefines toneMappingExposure / sRGBTransfer* and breaks the
      // program. Only the output chunks are needed below.
      'void main() {',
      '  vec4 t = texture2D(map, gl_PointCoord);',
      '  float a = t.a * vAlpha * uOpacity;',
      '  if (a < 0.003) discard;',
      '  gl_FragColor = vec4(vColor * t.rgb, a);',
      '  #include <tonemapping_fragment>',
      '  #include <colorspace_fragment>',
      '}',
    ].join('\n'),
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
}

function createParticleSystem(parent, opts) {
  const count = Math.max(1, opts.count | 0);
  const pts = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const siz = new Float32Array(count);
  const alp = new Float32Array(count);
  for (let i = 0; i < count; i++) pts[i * 3 + 1] = -999;
  const geo = new THREE.BufferGeometry();
  const aPos = new THREE.BufferAttribute(pts, 3);
  const aCol = new THREE.BufferAttribute(col, 3);
  const aSize = new THREE.BufferAttribute(siz, 1);
  const aAlp = new THREE.BufferAttribute(alp, 1);
  aPos.setUsage(THREE.DynamicDrawUsage);
  aCol.setUsage(THREE.DynamicDrawUsage);
  aSize.setUsage(THREE.DynamicDrawUsage);
  aAlp.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', aPos);
  geo.setAttribute('aColor', aCol);
  geo.setAttribute('aSize', aSize);
  geo.setAttribute('aAlpha', aAlp);
  const mat = makePointsMaterial(opts.texture, {
    additive: !!opts.additive,
    opacity: opts.opacity ?? 1,
    maxSize: opts.maxSize ?? 220,
    scale: opts.scale ?? 700,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = opts.renderOrder ?? 6;
  parent.add(points);

  const parts = new Array(count);
  for (let i = 0; i < count; i++) {
    parts[i] = {
      life: 0, age: 0, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0,
      size0: 0, size1: 0, cr: 0, cg: 0, cb: 0, dr: 0, dg: 0, db: 0,
      a0: 0, fadeIn: 0.1, fadePow: 1.5, drag: 0, grav: 0,
    };
  }
  let cursor = 0;

  function spawn(o, preAge = 0) {
    const p = parts[cursor];
    cursor = (cursor + 1) % count;
    p.life = Math.max(0.01, o.life || 1);
    p.age = preAge > 0 ? Math.min(p.life * 0.94, preAge) : 0;
    p.x = o.x;
    p.y = o.y;
    p.z = o.z;
    p.vx = o.vx || 0;
    p.vy = o.vy || 0;
    p.vz = o.vz || 0;
    if (p.age > 0) {
      p.x += p.vx * p.age;
      p.y += p.vy * p.age;
      p.z += p.vz * p.age;
    }
    p.size0 = o.size0 ?? 0.5;
    p.size1 = o.size1 ?? p.size0;
    p.cr = o.cr ?? 1;
    p.cg = o.cg ?? 1;
    p.cb = o.cb ?? 1;
    p.dr = o.dr ?? p.cr;
    p.dg = o.dg ?? p.cg;
    p.db = o.db ?? p.cb;
    p.a0 = o.a0 ?? 1;
    p.fadeIn = o.fadeIn ?? 0.12;
    p.fadePow = o.fadePow ?? 1.5;
    p.drag = o.drag ?? 0;
    p.grav = o.grav ?? 0;
  }

  function update(dt) {
    let dirty = false;
    for (let i = 0; i < count; i++) {
      const p = parts[i];
      if (p.life <= 0) continue;
      p.age += dt;
      const i3 = i * 3;
      if (p.age >= p.life) {
        p.life = 0;
        pts[i3 + 1] = -999;
        siz[i] = 0;
        alp[i] = 0;
        dirty = true;
        continue;
      }
      const t = p.age / p.life;
      const k = Math.max(0, 1 - p.drag * dt);
      p.vx *= k;
      p.vy = p.vy * k + p.grav * dt;
      p.vz *= k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      pts[i3] = p.x;
      pts[i3 + 1] = p.y;
      pts[i3 + 2] = p.z;
      const ease = t * t * (3 - 2 * t);
      siz[i] = p.size0 + (p.size1 - p.size0) * ease;
      const fin = p.fadeIn > 0 ? Math.min(1, p.age / p.fadeIn) : 1;
      alp[i] = p.a0 * fin * Math.pow(1 - t, p.fadePow);
      col[i3] = p.cr + (p.dr - p.cr) * t;
      col[i3 + 1] = p.cg + (p.dg - p.cg) * t;
      col[i3 + 2] = p.cb + (p.db - p.cb) * t;
      dirty = true;
    }
    if (dirty) {
      aPos.needsUpdate = true;
      aCol.needsUpdate = true;
      aSize.needsUpdate = true;
      aAlp.needsUpdate = true;
    }
  }

  function clear() {
    for (let i = 0; i < count; i++) {
      parts[i].life = 0;
      parts[i].age = 0;
      pts[i * 3 + 1] = -999;
      siz[i] = 0;
      alp[i] = 0;
      col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = 0;
    }
    aPos.needsUpdate = true;
    aCol.needsUpdate = true;
    aSize.needsUpdate = true;
    aAlp.needsUpdate = true;
  }

  return { points, spawn, update, clear };
}

/** Warm dust / ash motes that wrap around the player so the air always feels alive. */
function createAshSystem(parent, count, texture) {
  const n = Math.max(1, count | 0);
  const pts = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const siz = new Float32Array(n);
  const alp = new Float32Array(n);
  const geo = new THREE.BufferGeometry();
  const aPos = new THREE.BufferAttribute(pts, 3);
  const aCol = new THREE.BufferAttribute(col, 3);
  const aSize = new THREE.BufferAttribute(siz, 1);
  const aAlp = new THREE.BufferAttribute(alp, 1);
  aPos.setUsage(THREE.DynamicDrawUsage);
  aCol.setUsage(THREE.DynamicDrawUsage);
  aSize.setUsage(THREE.DynamicDrawUsage);
  aAlp.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', aPos);
  geo.setAttribute('aColor', aCol);
  geo.setAttribute('aSize', aSize);
  geo.setAttribute('aAlpha', aAlp);
  const mat = makePointsMaterial(texture, { additive: false, opacity: 1, maxSize: 42, scale: 700 });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 5;
  parent.add(points);

  const HALF_X = 10;
  const HALF_Z = 12;
  const Y_MIN = 0.15;
  const Y_RANGE = 7.4;
  const center = new THREE.Vector3(0, 0, 12);
  const P = [];
  for (let i = 0; i < n; i++) P.push({ ox: 0, oy: 1, oz: 0, vx: 0, vy: 0, vz: 0, ph: 0, alpha: 0.4, size: 0.05 });

  function reset() {
    center.set(0, 0, 12);
    for (let i = 0; i < n; i++) {
      const p = P[i];
      p.ox = (Math.random() * 2 - 1) * HALF_X;
      p.oy = Y_MIN + Math.random() * Y_RANGE;
      p.oz = (Math.random() * 2 - 1) * HALF_Z;
      p.vx = 0.22 + Math.random() * 0.72;
      p.vy = -(0.07 + Math.random() * 0.34);
      p.vz = 0.08 + Math.random() * 0.42;
      p.ph = Math.random() * TAU;
      p.alpha = 0.28 + Math.random() * 0.36;
      p.size = 0.035 + Math.random() * 0.055;
      const w = 0.74 + Math.random() * 0.2;
      col[i * 3] = w;
      col[i * 3 + 1] = w * 0.85;
      col[i * 3 + 2] = w * 0.66;
      siz[i] = p.size;
    }
    aCol.needsUpdate = true;
    aSize.needsUpdate = true;
  }

  function update(dt, time, playerPos) {
    const tx = playerPos && Number.isFinite(playerPos.x) ? playerPos.x : 0;
    const tz = playerPos && Number.isFinite(playerPos.z) ? playerPos.z : 12;
    const lk = Math.min(1, dt * 1.6);
    center.x += (tx - center.x) * lk;
    center.z += (tz - center.z) * lk;
    for (let i = 0; i < n; i++) {
      const p = P[i];
      p.ox += p.vx * dt;
      p.oy += p.vy * dt;
      p.oz += p.vz * dt;
      if (p.ox > HALF_X) p.ox -= HALF_X * 2;
      else if (p.ox < -HALF_X) p.ox += HALF_X * 2;
      if (p.oz > HALF_Z) p.oz -= HALF_Z * 2;
      else if (p.oz < -HALF_Z) p.oz += HALF_Z * 2;
      if (p.oy < Y_MIN) p.oy += Y_RANGE;
      else if (p.oy > Y_MIN + Y_RANGE) p.oy -= Y_RANGE;
      const i3 = i * 3;
      pts[i3] = center.x + p.ox;
      pts[i3 + 1] = p.oy;
      pts[i3 + 2] = center.z + p.oz;
      alp[i] = p.alpha * (0.5 + 0.5 * Math.sin(time * 0.9 + p.ph));
    }
    aPos.needsUpdate = true;
    aAlp.needsUpdate = true;
  }

  reset();
  return { points, update, reset };
}

// ---------------------------------------------------------------------------
// Arch-shaped opening geometry (unit: width 1, height 2, origin bottom-centre)
// ---------------------------------------------------------------------------
function makeArchGeometry() {
  const s = new THREE.Shape();
  s.moveTo(-0.5, 0);
  s.lineTo(0.5, 0);
  s.lineTo(0.5, 1.5);
  s.absarc(0, 1.5, 0.5, 0, Math.PI, false);
  s.lineTo(-0.5, 0);
  const geo = new THREE.ShapeGeometry(s, 10);
  // Normalise UVs to 0..1 so mapped materials (wood doors, stained glass) fit.
  const uv = geo.attributes.uv;
  const pos = geo.attributes.position;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, pos.getX(i) + 0.5, pos.getY(i) / 2);
  }
  uv.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

// ============================================================================
// buildWorld
// ============================================================================
export function buildWorld(scene, renderer, options = {}) {
  const low = !!options.lowQuality;
  const rng = makeRng(19440917);
  const aniso = Math.min(8, Math.max(1, renderer?.capabilities?.getMaxAnisotropy?.() ?? 4));
  const TEX = createTextures(aniso, low);

  const root = new THREE.Group();
  root.name = 'TRENCHLINE_WORLD';
  scene.add(root);

  // ------------------------------------------------------------------ fog/sky
  scene.fog = new THREE.Fog(FOG_COLOR, 20, 128);
  scene.background = new THREE.Color(FOG_COLOR);

  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(95, 40, 20),
    new THREE.MeshBasicMaterial({ map: TEX.sky, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: true })
  );
  sky.position.set(0, 0, -12);
  sky.renderOrder = -1000;
  sky.frustumCulled = false;
  sky.name = 'sky-dome';
  root.add(sky);

  // ------------------------------------------------------------------ lights
  const hemi = new THREE.HemisphereLight(0xffe8d0, 0x6a5b47, low ? 1.42 : 1.5);
  hemi.position.set(0, 30, 0);
  root.add(hemi);

  const sun = new THREE.DirectionalLight(0xffdab6, 2.85);
  sun.position.copy(SUN_DIR).multiplyScalar(95).add(new THREE.Vector3(0, 0, -16));
  sun.target.position.set(0, 0, -16);
  sun.castShadow = true;
  sun.shadow.mapSize.set(low ? 1024 : 2048, low ? 1024 : 2048);
  sun.shadow.camera.left = -27;
  sun.shadow.camera.right = 27;
  sun.shadow.camera.top = 46;
  sun.shadow.camera.bottom = -46;
  sun.shadow.camera.near = 8;
  sun.shadow.camera.far = 210;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.055;
  sun.shadow.radius = 2;
  root.add(sun);
  root.add(sun.target);

  // ------------------------------------------------------------------ materials
  const mats = {
    wall: [
      new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xd6c8ad, roughness: 0.97, metalness: 0 }),
      new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xbeb695, roughness: 0.97, metalness: 0 }),
      new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xc2b198, roughness: 0.97, metalness: 0 }),
      new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xd8cfbd, roughness: 0.96, metalness: 0 }),
    ],
    trim: new THREE.MeshStandardMaterial({ color: 0x9c8d75, roughness: 0.94 }),
    trimDark: new THREE.MeshStandardMaterial({ color: 0x756957, roughness: 0.95 }),
    roof: new THREE.MeshStandardMaterial({ map: TEX.roof, color: 0xc6b79f, roughness: 1 }),
    slate: new THREE.MeshStandardMaterial({ map: TEX.roof, color: 0x7d7a70, roughness: 0.92, flatShading: true }),
    wood: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0xc9b291, roughness: 0.95 }),
    woodInstance: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0xffffff, roughness: 0.95 }),
    woodDark: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0x8b7660, roughness: 0.95 }),
    crate: new THREE.MeshStandardMaterial({ map: TEX.crate, color: 0xffffff, roughness: 0.94 }),
    dark: new THREE.MeshBasicMaterial({ color: 0x100d0a }),
    lit: new THREE.MeshBasicMaterial({ color: 0xe8aa5f, toneMapped: true }),
    woodDoor: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0x9d7f5e, roughness: 0.95 }),
    stained: new THREE.MeshBasicMaterial({ map: TEX.stained, toneMapped: true }),
    clock: new THREE.MeshStandardMaterial({ map: TEX.clock, roughness: 0.82, emissive: 0x4a3a25, emissiveMap: TEX.clock, emissiveIntensity: 0.55 }),
    rose: new THREE.MeshStandardMaterial({ map: TEX.rose, roughness: 0.85, emissive: 0x6a4520, emissiveMap: TEX.rose, emissiveIntensity: 0.62 }),
    iron: new THREE.MeshStandardMaterial({ color: 0x2c2a27, roughness: 0.7, metalness: 0.45, flatShading: true }),
    ironRust: new THREE.MeshStandardMaterial({ color: 0x4c3b2c, roughness: 0.9, metalness: 0.3, flatShading: true }),
    tank: new THREE.MeshStandardMaterial({ color: 0x707159, roughness: 0.82, metalness: 0.32, flatShading: true }),
    tankDark: new THREE.MeshStandardMaterial({ color: 0x4b4e41, roughness: 0.85, metalness: 0.32, flatShading: true }),
    tankRust: new THREE.MeshStandardMaterial({ color: 0x7c5d42, roughness: 0.94, metalness: 0.2, flatShading: true }),
    sandbag: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }),
    sandbagPlain: new THREE.MeshStandardMaterial({ color: 0x93835f, roughness: 1, flatShading: true }),
    rock: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }),
    brick: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 }),
    cloth: new THREE.MeshStandardMaterial({ map: TEX.cloth, color: 0xffffff, roughness: 1, side: THREE.DoubleSide, vertexColors: true }),
    clothPlain: new THREE.MeshStandardMaterial({ color: 0x8a2b22, roughness: 1, side: THREE.DoubleSide }),
    wire: new THREE.MeshStandardMaterial({ color: 0x1d1b18, roughness: 0.9 }),
    pole: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0x9a866c, roughness: 0.95 }),
    bark: new THREE.MeshStandardMaterial({ color: 0x342d24, roughness: 1, flatShading: true }),
    cypress: new THREE.MeshStandardMaterial({ color: 0x3d4231, roughness: 1, flatShading: true }),
    rope: new THREE.MeshStandardMaterial({ color: 0x77664c, roughness: 1 }),
    mark: new THREE.MeshStandardMaterial({ map: TEX.tankMark, transparent: true, alphaTest: 0.08, roughness: 0.9, color: 0xd9d0ba, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    dirt: new THREE.MeshStandardMaterial({ map: TEX.dirt, transparent: true, depthWrite: false, roughness: 1, color: 0x8a7860, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    glow: new THREE.MeshBasicMaterial({ color: 0xffa040, toneMapped: false }),
    embersBed: new THREE.MeshBasicMaterial({ color: 0xff7a24, toneMapped: true }),
  };

  // ------------------------------------------------------------------ colliders
  const colliders = [];
  function addAabb(minX, maxX, minY, maxY, minZ, maxZ, tag) {
    colliders.push({ minX, maxX, minY, maxY, minZ, maxZ, tag });
  }
  function addAabbC(cx, cz, hx, hz, y0, y1, tag) {
    addAabb(cx - hx, cx + hx, y0, y1, cz - hz, cz + hz, tag);
  }

  // ------------------------------------------------------------------ helpers
  const castShadows = !low;
  function addStoneBox(w, h, d, mat, x, y, z, parent = root) {
    const geo = tileBoxUV(new THREE.BoxGeometry(w, h, d), w, h, d, STONE_TILE);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }
  function addBox(w, h, d, mat, x, y, z, parent = root, cast = true, receive = true) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = receive;
    parent.add(m);
    return m;
  }

  const inst = {
    archDark: [], archLit: [], archWood: [],
    frameBox: [], frameArc: [], mullion: [], boards: [], shutters: [],
    sandbags: [], rocks: [], bricks: [], beams: [], crates: [], ironBars: [],
    poleBodies: [], poleArms: [], insulators: [], churchGlass: [],
  };
  function pushInst(list, matrix, color) {
    list.push({ m: matrix, c: color === undefined ? null : new THREE.Color(color) });
  }

  // ------------------------------------------------------------------ ground
  const groundGeo = new THREE.PlaneGeometry(72, 132, 1, 1);
  const groundMat = new THREE.MeshStandardMaterial({ map: TEX.earth, color: 0x9a8b77, roughness: 1 });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.02, -18);
  ground.receiveShadow = true;
  ground.name = 'ground';
  root.add(ground);

  const roadMat = new THREE.MeshStandardMaterial({
    map: TEX.cobble, color: 0xd8c8b0, roughness: 0.9, metalness: 0,
    bumpMap: TEX.cobble, bumpScale: 0.65,
  });
  const road = new THREE.Mesh(new THREE.PlaneGeometry(15.2, 106, 1, 1), roadMat);
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, 0.0, -15);
  road.receiveShadow = true;
  road.name = 'cobble-street';
  root.add(road);

  // stone kerbs / raised pavements hugging the facades
  for (const s of [-1, 1]) {
    const curb = addStoneBox(0.72, 0.09, 101, mats.trimDark, s * 6.86, 0.045, -15, root);
    curb.castShadow = false;
    // a few broken kerb chunks
    for (let k = 0; k < 5; k++) {
      const z = 26 - rng() * 78;
      const chunk = addStoneBox(0.62, 0.1, 1.0 + rng() * 1.4, mats.trim, s * (6.85 + (rng() - 0.5) * 0.12), 0.1 + rng() * 0.03, z, root);
      chunk.rotation.y = (rng() - 0.5) * 0.25;
      chunk.castShadow = false;
    }
  }

  // dirt decals on the cobbles for a lived-in, weathered street
  const dirtGeo = new THREE.PlaneGeometry(1, 1);
  for (let i = 0; i < 9; i++) {
    const m = new THREE.Mesh(dirtGeo, mats.dirt);
    const s = 2.4 + rng() * 3.4;
    m.scale.set(s, s * (0.55 + rng() * 0.35), 1);
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = rng() * TAU;
    m.position.set((rng() - 0.5) * 10.5, 0.012 + i * 0.0006, 24 - i * 7.6 - rng() * 3);
    m.renderOrder = 1;
    root.add(m);
  }

  // ------------------------------------------------------------------ openings
  const archGeo = makeArchGeometry();
  const FRONT_X = 7.4;

  // Arched opening on a side facade (x = ±7.4), facing the street. `w` is the
  // arch radius; total height is 2*w. All trim is instanced.
  function addOpening(side, z, baseY, w, opts = {}) {
    const yaw = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    const kind = opts.kind || 'dark';
    const list = kind === 'lit' ? inst.archLit : kind === 'wood' ? inst.archWood : kind === 'stained' ? inst.churchGlass : inst.archDark;
    pushInst(list, M(side * (FRONT_X - 0.03), baseY, z, 0, yaw, 0, w, w, 1));
    if (opts.frame !== false) {
      const half = w * 0.5 + 0.09;
      const jh = w * 1.5;
      const fx = side * (FRONT_X - 0.07);
      for (const s of [-1, 1]) pushInst(inst.frameBox, M(fx, baseY + jh * 0.5, z + s * half, 0, yaw, 0, 0.18, jh, 0.24));
      const sArc = half / 0.62;
      pushInst(inst.frameArc, M(fx, baseY + jh, z, 0, yaw, 0, sArc, sArc, sArc));
      if (opts.sill !== false) pushInst(inst.frameBox, M(side * (FRONT_X - 0.13), baseY - 0.065, z, 0, yaw, 0, w + 0.52, 0.15, 0.36));
    }
    if (opts.mullion) {
      const mx = side * (FRONT_X - 0.11);
      pushInst(inst.mullion, M(mx, baseY + w * 0.75, z, 0, yaw, 0, 0.07, w * 1.5 - 0.05, 0.1));
      pushInst(inst.mullion, M(mx, baseY + w * 1.05, z, 0, yaw, 0, w - 0.08, 0.07, 0.1));
    }
    if (opts.boards) {
      for (let i = 0; i < opts.boards; i++) {
        const tilt = (i === 0 ? 1 : -0.8) * (0.22 + rng() * 0.26);
        const yy = baseY + w * (0.55 + i * 0.62) + (rng() - 0.5) * 0.18;
        const zz = z + (rng() - 0.5) * 0.2;
        const col = [0xcdb18c, 0xb99a74, 0x9d8668, 0xd8c09e][Math.floor(rng() * 4)];
        pushInst(inst.boards, M(side * (FRONT_X - 0.14), yy, zz, 0, yaw, tilt, w + 0.6, 0.2, 0.08), col);
      }
    }
  }

  function addShutters(side, z, baseY, w) {
    const yaw = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    for (const s of [-1, 1]) {
      const zz = z + s * (w * 0.5 + 0.38);
      pushInst(inst.shutters, M(side * (FRONT_X - 0.1), baseY + w * 0.5, zz, 0, yaw + s * 0.3, 0, 0.34, w * 0.9, 0.08), s > 0 ? 0x8f7f69 : 0x9d8c72);
    }
  }

  // Arched opening facing +Z (church front, tower, belfry).
  function addFrontOpening(x, baseY, w, z, opts = {}) {
    const kind = opts.kind || 'dark';
    const list = kind === 'lit' ? inst.archLit : kind === 'wood' ? inst.archWood : kind === 'stained' ? inst.churchGlass : inst.archDark;
    pushInst(list, M(x, baseY, z, 0, 0, 0, w, w, 1));
    if (opts.frame !== false) {
      const half = w * 0.5 + 0.09;
      const jh = w * 1.5;
      for (const s of [-1, 1]) pushInst(inst.frameBox, M(x + s * half, baseY + jh * 0.5, z + 0.03, 0, 0, 0, 0.18, jh, 0.24));
      const sArc = half / 0.62;
      pushInst(inst.frameArc, M(x, baseY + jh, z + 0.03, 0, 0, 0, sArc, sArc, sArc));
      if (opts.sill) pushInst(inst.frameBox, M(x, baseY - 0.065, z + 0.06, 0, 0, 0, w + 0.52, 0.15, 0.36));
    }
    if (opts.mullion) {
      pushInst(inst.mullion, M(x, baseY + w * 0.75, z + 0.05, 0, 0, 0, 0.07, w * 1.5 - 0.05, 0.1));
      pushInst(inst.mullion, M(x, baseY + w * 1.05, z + 0.05, 0, 0, 0, w - 0.08, 0.07, 0.1));
    }
    if (opts.louvers) {
      for (let i = 0; i < opts.louvers; i++) pushInst(inst.mullion, M(x, baseY + 0.32 + i * 0.4, z + 0.06, 0.4, 0, 0, w - 0.18, 0.09, 0.16));
    }
  }

  // ------------------------------------------------------------------ roofs
  function addRoof(side, zHigh, zLow, eaveY, depth, mode) {
    const zc = (zHigh + zLow) * 0.5;
    const roofLen = Math.max(2, zHigh - zLow - 0.35);
    const xOuter = side * 7.42;
    const xRidge = side * (7.4 + depth * 0.56);
    const xFar = side * (7.4 + depth + 0.05);
    const rise = 2.45;
    const halves = [[xOuter, xRidge]];
    if (mode !== 'half') halves.push([xRidge, xFar]);
    for (const [xa, xb] of halves) {
      const dx = xb - xa;
      const len = Math.hypot(dx, rise);
      const ang = Math.atan2(rise, Math.abs(dx)) * Math.sign(dx);
      const m = new THREE.Mesh(new THREE.BoxGeometry(len, 0.22, roofLen), mats.roof);
      m.position.set((xa + xb) * 0.5, eaveY + rise * 0.5, zc);
      m.rotation.z = ang;
      m.castShadow = true;
      m.receiveShadow = true;
      root.add(m);
    }
    // a little collapsed roof hole: a dark patch on some roofs
    if (mode === true && rng() < 0.45) {
      const hole = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.9), mats.dark);
      hole.rotation.x = -Math.PI / 2;
      hole.rotation.z = (rng() - 0.5) * 0.5;
      hole.position.set(side * (8.4 + rng() * 0.9), eaveY + 0.75, zc + (rng() - 0.5) * roofLen * 0.5);
      hole.rotation.x = -Math.PI / 2 + (rng() - 0.5) * 0.3;
      root.add(hole);
    }
  }

  // Broken / gabled top profile for a facade, returned as stepped skyline points.
  function makeTopProfile(L, h, kind, r) {
    let ctrl;
    if (kind === 'gable') {
      const peak = L * (0.42 + r() * 0.16);
      ctrl = [
        [0, h * 0.99], [peak * 0.42, h * 1.03], [peak * 0.8, h * 0.96],
        [peak, h + 2.3], [peak + (L - peak) * 0.36, h * 0.96], [L * 0.84, h * 0.9], [L, h * 0.84],
      ];
    } else if (kind === 'broken') {
      ctrl = [
        [0, h * 0.97], [L * 0.2, h * 0.93], [L * 0.32, h * 0.72], [L * 0.42, h * 0.84],
        [L * 0.58, h * 0.64], [L * 0.72, h * 0.82], [L * 0.86, h * 0.92], [L, h * 0.83],
      ];
    } else {
      ctrl = [
        [0, h * 0.97], [L * 0.22, h * (0.92 + r() * 0.1)], [L * 0.45, h * (0.82 + r() * 0.13)],
        [L * 0.68, h * (0.9 + r() * 0.1)], [L * 0.84, h * (0.76 + r() * 0.18)], [L, h * 0.88],
      ];
    }
    const jctrl = ctrl.map(([u, y], i) => [u, i === 0 || i === ctrl.length - 1 ? y : y + (r() - 0.5) * 0.4]);
    const pts = [[0, jctrl[0][1]]];
    for (let i = 1; i < jctrl.length; i++) {
      const [u0, y0] = jctrl[i - 1];
      const [u1, y1] = jctrl[i];
      if (u1 - u0 > 2.1) {
        const mid = lerp(u0, u1, 0.42 + r() * 0.2);
        pts.push([mid, y0]);
        pts.push([mid, (y0 + y1) * 0.5]);
        pts.push([u1, (y0 + y1) * 0.5]);
        pts.push([u1, y1]);
      } else {
        pts.push([u1, y0]);
        pts.push([u1, y1]);
      }
    }
    return pts;
  }
  // Approximate height of the broken wall top at u (used to anchor timbers below the parapet).
  function topHeightAt(top, u) {
    if (u <= top[0][0]) return top[0][1];
    for (let i = 1; i < top.length; i++) {
      if (u <= top[i][0]) return top[i - 1][1];
    }
    return top[top.length - 1][1];
  }
  function minTopHeight(top, u, halfSpan) {
    let m = Infinity;
    for (let k = -2; k <= 2; k++) m = Math.min(m, topHeightAt(top, u + (k / 2) * halfSpan));
    return m;
  }

  // ------------------------------------------------------------------ balconies
  function addBalcony(side, z, y, width) {
    addStoneBox(1.16, 0.18, width, mats.trim, side * 6.84, y, z, root);
    for (const s of [-1, 1]) {
      pushInst(inst.beams, M(side * 6.86, y - 0.44, z + s * (width * 0.5 - 0.32), 0, 0, side * 0.72, 1.3, 0.13, 0.15), 0xa08a6c);
    }
    // iron railing
    pushInst(inst.ironBars, M(side * 6.3, y + 0.95, z, 0, 0, 0, 0.075, 0.075, width));
    for (const s of [-1, 1]) {
      pushInst(inst.ironBars, M(side * 6.3, y + 0.52, z + s * (width * 0.5 - 0.06), 0, 0, 0, 0.075, 0.96, 0.075));
      pushInst(inst.ironBars, M(side * 6.86, y + 0.95, z + s * (width * 0.5 - 0.04), 0, 0, 0, 1.08, 0.07, 0.07));
      pushInst(inst.ironBars, M(side * 6.86, y + 0.52, z + s * (width * 0.5 - 0.04), 0, 0, 0, 1.08, 0.06, 0.06));
    }
    const n = Math.max(4, Math.round(width / 0.44));
    for (let i = 0; i <= n; i++) {
      const zz = z - width * 0.5 + 0.12 + (i / n) * (width - 0.24);
      pushInst(inst.ironBars, M(side * 6.3, y + 0.52, zz, 0, 0, 0, 0.05, 0.84, 0.05));
    }
    // tall balcony door
    const kind = rng() < 0.55 ? 'lit' : 'dark';
    addOpening(side, z, y + 0.1, 1.08, { kind, mullion: true, sill: false });
  }

  // ------------------------------------------------------------------ street houses
  const houseSpecs = [
    // left side (x = -7.4)
    { side: -1, zHigh: 31.0, zLow: 21.3, h: 9.4, depth: 6.5, mat: 0, kind: 'flat', roof: true },
    { side: -1, zHigh: 20.6, zLow: 11.2, h: 8.3, depth: 6.0, mat: 1, kind: 'gable', roof: true, balcony: { u: 0.54, y: 4.5, w: 2.7 }, doorU: 0.16 },
    { side: -1, zHigh: 10.5, zLow: 0.6, h: 10.0, depth: 6.8, mat: 0, kind: 'flat', roof: true, doorU: 0.76 },
    { side: -1, zHigh: -0.2, zLow: -11.6, h: 7.6, depth: 6.0, mat: 2, kind: 'flat', roof: 'half', doorU: 0.28 },
    { side: -1, zHigh: -12.9, zLow: -24.8, h: 9.0, depth: 6.4, mat: 1, kind: 'gable', roof: true, balcony: { u: 0.42, y: 4.7, w: 2.6 }, doorU: 0.78 },
    { side: -1, zHigh: -25.4, zLow: -37.2, h: 8.2, depth: 6.0, mat: 0, kind: 'broken', roof: 'half', doorU: 0.24 },
    { side: -1, zHigh: -37.8, zLow: -48.6, h: 7.0, depth: 5.6, mat: 2, kind: 'broken', roof: false, doorU: 0.68, noUpper: true },
    // right side (x = +7.4)
    { side: 1, zHigh: 31.0, zLow: 20.2, h: 8.8, depth: 6.2, mat: 1, kind: 'flat', roof: true, doorU: 0.72 },
    { side: 1, zHigh: 19.6, zLow: 10.6, h: 9.8, depth: 7.0, mat: 0, kind: 'gable', roof: true, balcony: { u: 0.3, y: 4.6, w: 2.7 }, doorU: 0.76 },
    { side: 1, zHigh: 10.0, zLow: -0.2, h: 8.6, depth: 6.0, mat: 2, kind: 'flat', roof: true, balcony: { u: 0.7, y: 4.6, w: 2.7 }, doorU: 0.24 },
    { side: 1, zHigh: -0.8, zLow: -13.0, h: 7.5, depth: 5.6, mat: 1, kind: 'broken', roof: false, doorU: 0.3, noUpper: true },
    { side: 1, zHigh: -13.6, zLow: -26.8, h: 9.4, depth: 6.4, mat: 0, kind: 'gable', roof: true, balcony: { u: 0.72, y: 4.8, w: 2.6 }, doorU: 0.2 },
    { side: 1, zHigh: -27.4, zLow: -38.8, h: 8.0, depth: 6.0, mat: 2, kind: 'flat', roof: 'half', doorU: 0.74 },
    { side: 1, zHigh: -39.4, zLow: -48.8, h: 7.2, depth: 5.6, mat: 1, kind: 'broken', roof: false, doorU: 0.3, noUpper: true },
  ];
  const beamCols = [0xc7ad88, 0xb29772, 0x9f8565, 0xd3b991, 0xa98f6d];

  for (const bs of houseSpecs) {
    const { side, zHigh, zLow, h, depth, kind } = bs;
    const L = zHigh - zLow;
    const zAt = (u) => (side > 0 ? zHigh - u * L : zLow + u * L);
    const top = makeTopProfile(L, h, kind, rng);
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    for (const [u, y] of top) shape.lineTo(u, y);
    shape.lineTo(L, 0);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, steps: 1, curveSegments: 1 });
    const wall = new THREE.Mesh(geo, mats.wall[bs.mat]);
    wall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    wall.position.set(side * FRONT_X, 0, side > 0 ? zHigh : zLow);
    wall.castShadow = true;
    wall.receiveShadow = true;
    wall.name = side > 0 ? 'house-right' : 'house-left';
    root.add(wall);

    addAabb(side > 0 ? 7.34 : -7.34 - depth, side > 0 ? 7.34 + depth : -7.34, 0, h + (kind === 'gable' ? 2.4 : 0.8), zLow, zHigh, side > 0 ? 'building-right' : 'building-left');

    const zc = (zHigh + zLow) * 0.5;
    // plinth + occasional string course
    pushInst(inst.frameBox, M(side * 7.33, 0.36, zc, 0, 0, 0, 0.3, 0.72, L - 0.12));
    if (rng() < 0.68) pushInst(inst.frameBox, M(side * 7.35, 4.34, zc, 0, 0, 0, 0.22, 0.2, L - 0.2));
    // protruding broken timbers, always anchored just under the real (broken) parapet
    const uBeam = 0.16 + rng() * 0.68;
    const beamY = Math.max(2.4, minTopHeight(top, uBeam * L, 0.36) - 0.38);
    pushInst(inst.beams, M(side * (FRONT_X - 0.5), beamY, zAt(uBeam), 0, 0, (rng() - 0.5) * 0.16, 1.15, 0.16, 0.2), beamCols[Math.floor(rng() * beamCols.length)]);
    if (rng() < 0.75) {
      const uBeam2 = 0.14 + rng() * 0.72;
      const beamY2 = Math.max(2.2, minTopHeight(top, uBeam2 * L, 0.28) - 0.32);
      pushInst(inst.beams, M(side * (FRONT_X - 0.38), beamY2, zAt(uBeam2), 0, 0, 0, 0.85, 0.15, 0.18), beamCols[Math.floor(rng() * beamCols.length)]);
    }

    if (bs.roof) addRoof(side, zHigh, zLow, h - 0.3, depth, bs.roof);

    let balconyZ = null;
    if (bs.balcony) {
      balconyZ = zAt(bs.balcony.u);
      addBalcony(side, balconyZ, bs.balcony.y, bs.balcony.w);
    }

    const doorZ = bs.doorU != null ? zAt(bs.doorU) : null;
    if (doorZ != null) {
      const woodDoor = rng() < 0.46;
      const litDoor = !woodDoor && rng() < 0.16;
      addOpening(side, doorZ, 0.04, 1.45, { kind: woodDoor ? 'wood' : litDoor ? 'lit' : 'dark', mullion: false, sill: false });
      const step = addStoneBox(1.6, 0.14, 0.55, mats.trim, side * 7.06, 0.07, doorZ, root);
      step.castShadow = false;
    }

    // windows: ground row + one upper row (unless ruined low)
    const cols = Math.max(2, Math.round(L / 3.0));
    const rows = [];
    if (!bs.noUpper) rows.push(clamp(h * 0.62, 5.0, 6.0));
    rows.push(1.86);
    for (const baseY of rows) {
      const upper = baseY > 3;
      for (let i = 0; i < cols; i++) {
        const u = ((i + 0.5) / cols) * L + (rng() - 0.5) * 0.35;
        const z = zAt(clamp(u / L, 0.08, 0.92));
        if (balconyZ != null && Math.abs(z - balconyZ) < 1.8) continue;
        if (doorZ != null && Math.abs(z - doorZ) < 1.55) continue;
        const w = upper ? 1.02 + rng() * 0.1 : 1.04 + rng() * 0.1;
        const lit = rng() < 0.13;
        const boards = !lit && rng() < 0.34 ? (rng() < 0.55 ? 1 : 2) : 0;
        addOpening(side, z, baseY, w, { kind: lit ? 'lit' : 'dark', mullion: true, boards });
        if (!lit && !boards && rng() < 0.28) addShutters(side, z, baseY, w);
      }
    }
    // little attic window in gables
    if (kind === 'gable' && rng() < 0.75) {
      const z = zAt(0.5);
      if (balconyZ == null || Math.abs(z - balconyZ) > 1.8) {
        addOpening(side, z + (rng() - 0.5) * 0.5, h + 0.48, 0.56, { kind: rng() < 0.2 ? 'lit' : 'dark', mullion: true, sill: true });
      }
    }
  }

  // ------------------------------------------------------------------ church + clock tower
  function buildChurch() {
    const TZ = -51.9; // tower/nave centre line in Z
    // nave body: front face at z = -49.8
    addStoneBox(17.6, 11.0, 10.6, mats.wall[3], 0, 5.5, -55.1);
    // stone gable above the nave
    const gShape = new THREE.Shape();
    gShape.moveTo(-8.8, 10.9);
    gShape.lineTo(8.8, 10.9);
    gShape.lineTo(0, 15.15);
    gShape.closePath();
    const gGeo = new THREE.ExtrudeGeometry(gShape, { depth: 0.65, bevelEnabled: false, steps: 1, curveSegments: 1 });
    const gable = new THREE.Mesh(gGeo, mats.wall[3]);
    gable.position.z = -50.45;
    gable.castShadow = true;
    gable.receiveShadow = true;
    root.add(gable);
    // pitched slate roof
    const slopeLen = Math.hypot(8.75, 4.0);
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(slopeLen, 0.26, 10.9), mats.roof);
      m.position.set(s * 4.37, 13.02, -55.0);
      m.rotation.z = -s * Math.atan2(4.0, 8.75);
      m.castShadow = true;
      m.receiveShadow = true;
      root.add(m);
    }
    addBox(0.5, 0.34, 11.0, mats.trimDark, 0, 15.12, -55.0, root);

    // buttresses + corner pilasters
    for (const s of [-1, 1]) {
      addStoneBox(0.95, 9.8, 0.8, mats.wall[3], s * 8.15, 4.9, -49.58);
      addStoneBox(0.68, 0.5, 0.62, mats.trim, s * 8.15, 9.98, -49.58);
      addStoneBox(0.5, 10.4, 0.5, mats.trim, s * 3.05, 5.2, -49.62);
      addStoneBox(0.68, 0.3, 0.68, mats.trim, s * 3.05, 10.55, -49.62);
      // tall stained-glass lancet on either side of the tower
      addFrontOpening(s * 5.55, 4.35, 1.4, -49.77, { kind: 'stained', frame: true, sill: true, mullion: true });
    }

    // ---- tower
    addStoneBox(5.7, 1.5, 5.5, mats.wall[3], 0, 0.75, TZ); // plinth: front -49.15
    addStoneBox(5.0, 11.5, 4.8, mats.wall[3], 0, 7.25, TZ); // shaft: front -49.5
    addStoneBox(5.55, 0.34, 5.3, mats.trim, 0, 13.0, TZ); // belt course
    addStoneBox(4.5, 6.0, 4.2, mats.wall[3], 0, 16.17, TZ); // belfry: front -49.8
    addStoneBox(5.15, 0.4, 4.9, mats.trim, 0, 19.25, TZ); // cornice

    // belfry openings (two tall dark arches with louvres)
    for (const s of [-1, 1]) {
      addFrontOpening(s * 1.05, 14.12, 1.08, -49.78, { kind: 'dark', frame: true, sill: true, louvers: 5 });
    }
    // clock face on the shaft
    addBox(3.9, 3.9, 0.14, mats.trim, 0, 9.9, -49.47, root, false, true);
    const clock = new THREE.Mesh(new THREE.CircleGeometry(1.52, 40), mats.clock);
    clock.position.set(0, 9.9, -49.385);
    root.add(clock);
    const clockRing = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.14, 6, 30), mats.trim);
    clockRing.position.set(0, 9.9, -49.36);
    clockRing.castShadow = false;
    root.add(clockRing);
    // rose window between door and clock
    const rose = new THREE.Mesh(new THREE.CircleGeometry(0.95, 32), mats.rose);
    rose.position.set(0, 5.72, -49.43);
    root.add(rose);
    const roseRing = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.13, 6, 26), mats.trim);
    roseRing.position.set(0, 5.72, -49.4);
    root.add(roseRing);

    // great door + lanterns
    addFrontOpening(0, 0.36, 1.35, -49.1, { kind: 'wood', frame: true, sill: false, mullion: false });
    addStoneBox(3.4, 0.24, 0.3, mats.trim, 0, 3.25, -49.02, root);
    for (const s of [-1, 1]) {
      addBox(0.12, 0.4, 0.12, mats.iron, s * 1.95, 3.42, -49.0, root, false, false);
      const lamp = addBox(0.22, 0.3, 0.22, mats.lit, s * 1.95, 3.12, -49.0, root, false, false);
      lamp.name = 'church-lantern';
    }

    // spire + cross
    const spire = new THREE.Mesh(new THREE.ConeGeometry(3.55, 9.6, 4, 1), mats.slate);
    spire.rotation.y = Math.PI / 4;
    spire.position.set(0, 24.25, TZ);
    spire.castShadow = true;
    spire.receiveShadow = true;
    root.add(spire);
    // small louvre dormer on the front spire slope
    pushInst(inst.mullion, M(0, 22.2, -50.0, 0, 0, 0, 0.72, 0.86, 0.14));
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), mats.iron);
    orb.position.set(0, 29.2, TZ);
    orb.castShadow = true;
    root.add(orb);
    addBox(0.15, 2.7, 0.15, mats.iron, 0, 30.25, TZ, root, false, false);
    addBox(1.05, 0.15, 0.15, mats.iron, 0, 30.7, TZ, root, false, false);

    // steps up to the door
    addStoneBox(3.8, 0.42, 0.36, mats.trim, 0, 0.21, -49.0, root);
    addStoneBox(4.2, 0.28, 0.36, mats.trim, 0, 0.14, -48.64, root);
    addStoneBox(4.6, 0.14, 0.36, mats.trim, 0, 0.07, -48.28, root);

    // colliders: nave + tower + steps
    addAabb(-9.05, 9.05, 0, 15.5, -61.0, -49.45, 'church');
    addAabb(-2.9, 2.9, 0, 31.6, -54.7, -49.1, 'church-tower');
    addAabb(-2.3, 2.3, 0, 0.46, -49.25, -48.08, 'church-steps');
  }
  buildChurch();

  // ------------------------------------------------------------------ trees
  function addDeadTree(x, z, height, seed) {
    const r = makeRng(seed);
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    root.add(g);
    const trunkH = height * (0.52 + r() * 0.12);
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.32, trunkH, 6), mats.bark);
    trunk.position.y = trunkH * 0.5;
    trunk.rotation.z = (r() - 0.5) * 0.14;
    trunk.castShadow = true;
    g.add(trunk);
    const branches = 5 + Math.floor(r() * 3);
    for (let i = 0; i < branches; i++) {
      const bh = height * (0.36 + r() * 0.45);
      const len = height * (0.24 + r() * 0.22);
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.09, len, 5), mats.bark);
      b.rotation.set((r() - 0.5) * 1.8, r() * TAU, (r() > 0.5 ? 1 : -1) * (0.35 + r() * 0.55), 'YXZ');
      const dir = new THREE.Vector3(0, 1, 0).applyEuler(new THREE.Euler(b.rotation.x, b.rotation.y, b.rotation.z, 'YXZ'));
      b.position.set(0, bh, 0).addScaledVector(dir, len * 0.44);
      b.castShadow = true;
      g.add(b);
    }
    return g;
  }
  function addCypress(x, z, height) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    root.add(g);
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.24, height * 0.4, 6), mats.bark);
    trunk.position.y = height * 0.2;
    g.add(trunk);
    for (let i = 0; i < 3; i++) {
      const rad = (0.95 - i * 0.24) * (height / 9.5);
      const hh = height * (0.48 - i * 0.07);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(rad, hh, 7), mats.cypress);
      cone.position.y = height * (0.3 + i * 0.2) + hh * 0.2;
      cone.rotation.y = i * 0.4;
      cone.castShadow = true;
      g.add(cone);
    }
  }
  addDeadTree(-8.45, -49.0, 8.2, 601);
  addDeadTree(8.0, -49.15, 7.2, 602);
  addDeadTree(-9.6, -36.6, 11.0, 603);
  addCypress(-9.5, -48.55, 10.6);
  addCypress(9.8, -48.4, 9.8);
  addCypress(-9.8, -14.0, 9.2);

  // ------------------------------------------------------------------ burning tank wreck (left, z ≈ 1)
  const tank = new THREE.Group();
  tank.position.set(-4.3, 0, 1.4);
  tank.rotation.y = -0.35;
  tank.name = 'tank-wreck';
  root.add(tank);
  const tankWheels = [];
  const tankHubs = [];
  let tankFireLocal = new THREE.Vector3(0.25, 2.05, 1.5);
  let antTopWorld = new THREE.Vector3(-5.3, 6.0, 2.2);
  {
    // running gear: top/bottom track belts with exposed road wheels
    for (const sx of [-1, 1]) {
      addBox(0.7, 0.12, 5.3, mats.tankDark, sx * 1.12, 0.96, 0.05, tank);
      addBox(0.7, 0.14, 5.3, mats.iron, sx * 1.12, 0.2, 0.05, tank);
      const fb = addBox(0.7, 0.14, 1.05, mats.iron, sx * 1.12, 0.6, -2.48, tank);
      fb.rotation.x = -0.72;
      const rb = addBox(0.7, 0.14, 0.9, mats.iron, sx * 1.12, 0.58, 2.52, tank);
      rb.rotation.x = 0.72;
      addBox(0.32, 0.64, 4.9, mats.tankDark, sx * 0.94, 0.58, 0.05, tank);
      // fenders + bent mudguards
      addBox(0.62, 0.07, 4.75, mats.tank, sx * 1.38, 1.2, 0.05, tank);
      const fg = addBox(0.62, 0.08, 1.0, mats.tank, sx * 1.38, 1.1, -2.72, tank);
      fg.rotation.x = 0.45;
      const rg = addBox(0.62, 0.08, 0.8, mats.tank, sx * 1.38, 1.12, 2.65, tank);
      rg.rotation.x = -0.42;
      for (let i = 0; i < 6; i++) {
        tankWheels.push(M(sx * 1.18, 0.5, -1.95 + i * 0.82, 0, 0, Math.PI / 2, 1, 1, 1));
        tankHubs.push(M(sx * 1.33, 0.5, -1.95 + i * 0.82, 0, 0, Math.PI / 2, 1, 1, 1));
      }
    }
    // hull
    addBox(2.05, 0.7, 4.75, mats.tankDark, 0, 0.9, 0.05, tank);
    addBox(2.9, 0.62, 3.85, mats.tank, 0, 1.5, 0.28, tank);
    const nose = addBox(2.75, 0.86, 1.5, mats.tank, 0, 1.38, -2.0, tank);
    nose.rotation.x = -0.62;
    const glacis = addBox(2.75, 0.12, 1.1, mats.tank, 0, 1.86, -1.36, tank);
    glacis.rotation.x = -0.24;
    addBox(2.9, 0.78, 0.22, mats.tankRust, 0, 1.18, 2.22, tank);
    // engine deck + grilles
    addBox(2.7, 0.16, 1.35, mats.tankDark, 0, 1.86, 1.55, tank);
    for (let i = 0; i < 4; i++) addBox(0.48, 0.06, 1.0, mats.iron, -0.93 + i * 0.62, 1.95, 1.55, tank, false, true);
    addBox(0.9, 0.3, 0.9, mats.tank, -1.15, 1.74, 1.25, tank);
    // stowage, tarp, exhausts
    addBox(0.36, 0.42, 1.05, mats.tankRust, 1.56, 1.56, 1.45, tank);
    const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 1.25, 7), mats.tankRust);
    roll.rotation.x = Math.PI / 2;
    roll.position.set(1.56, 1.78, -0.6);
    roll.castShadow = true;
    tank.add(roll);
    for (const sx of [-1, 1]) {
      const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 0.8, 6), mats.ironRust);
      ex.rotation.x = Math.PI / 2;
      ex.position.set(sx * 0.95, 1.48, 2.45);
      ex.castShadow = true;
      tank.add(ex);
    }
    // turret + cupola + hatch
    const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.98, 1.2, 0.72, 8), mats.tank);
    turret.rotation.y = Math.PI / 8;
    turret.position.set(0, 2.26, 0.2);
    turret.scale.z = 1.15;
    turret.castShadow = true;
    turret.receiveShadow = true;
    tank.add(turret);
    const cupola = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.24, 8), mats.tankDark);
    cupola.position.set(0.36, 2.72, 0.5);
    cupola.castShadow = true;
    tank.add(cupola);
    const hatch = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.05, 8), mats.tankRust);
    hatch.position.set(0.44, 2.86, 0.4);
    hatch.rotation.z = 0.24;
    hatch.castShadow = true;
    tank.add(hatch);
    // mantlet + collar
    addBox(0.94, 0.56, 0.46, mats.tankDark, 0, 2.26, -0.84, tank);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.23, 0.5, 10), mats.ironRust);
    collar.rotation.x = Math.PI / 2;
    collar.position.set(0, 2.24, -1.08);
    collar.castShadow = true;
    tank.add(collar);
    // gun group, barrel & muzzle brake
    const gunGroup = new THREE.Group();
    gunGroup.position.set(0, 2.24, -0.98);
    gunGroup.rotation.x = 0.055;
    gunGroup.rotation.y = 0.045;
    tank.add(gunGroup);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.125, 3.45, 10), mats.tankDark);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0, -1.72);
    barrel.castShadow = true;
    gunGroup.add(barrel);
    const brake = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.16, 0.44, 10), mats.ironRust);
    brake.rotation.x = Math.PI / 2;
    brake.position.set(0, 0, -3.6);
    brake.castShadow = true;
    gunGroup.add(brake);
    const brakeBand = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.1, 10), mats.iron);
    brakeBand.rotation.x = Math.PI / 2;
    brakeBand.position.set(0, 0, -3.4);
    gunGroup.add(brakeBand);
    // "07" stencils on both hull sides
    for (const s of [-1, 1]) {
      const decal = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.48), mats.mark);
      decal.position.set(s * 1.462, 1.53, 0.48);
      decal.rotation.y = (s * Math.PI) / 2;
      decal.renderOrder = 3;
      tank.add(decal);
    }
    // whip antenna
    const aBase = new THREE.Vector3(-0.8, 2.62, 0.9);
    const aTop = new THREE.Vector3(-1.25, 6.0, 1.42);
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.035, aBase.distanceTo(aTop), 5), mats.iron);
    antenna.position.copy(aBase).lerp(aTop, 0.5);
    antenna.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), aTop.clone().sub(aBase).normalize());
    tank.add(antenna);
    tankFireLocal = new THREE.Vector3(0.25, 2.05, 1.5);
    tank.updateMatrixWorld(true);
    antTopWorld = tank.localToWorld(aTop.clone());
    // road wheels + hub caps (instanced in tank-local space)
    const wheelMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.37, 0.37, 0.28, 10), mats.tankDark, tankWheels.length);
    for (let i = 0; i < tankWheels.length; i++) wheelMesh.setMatrixAt(i, tankWheels[i]);
    wheelMesh.instanceMatrix.needsUpdate = true;
    wheelMesh.castShadow = true;
    wheelMesh.receiveShadow = true;
    tank.add(wheelMesh);
    const hubMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.15, 0.15, 0.32, 8), mats.ironRust, tankHubs.length);
    for (let i = 0; i < tankHubs.length; i++) hubMesh.setMatrixAt(i, tankHubs[i]);
    hubMesh.instanceMatrix.needsUpdate = true;
    hubMesh.castShadow = false;
    tank.add(hubMesh);
    // scorched earth under the wreck
    const scorch = new THREE.Mesh(
      new THREE.CircleGeometry(2.9, 20),
      new THREE.MeshBasicMaterial({ color: 0x1b1611, transparent: true, opacity: 0.5, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    );
    scorch.rotation.x = -Math.PI / 2;
    scorch.scale.set(1.25, 0.95, 1);
    scorch.position.set(-4.4, 0.017, 1.7);
    scorch.renderOrder = 2;
    root.add(scorch);
    // a thrown track section behind the wreck
    const loose = addBox(0.62, 0.13, 2.2, mats.tankDark, -6.05, 0.11, 4.95, root);
    loose.rotation.y = 0.7;
    const loose2 = addBox(0.62, 0.1, 1.1, mats.iron, -5.1, 0.24, 5.15, root);
    loose2.rotation.y = 0.5;
    loose2.rotation.z = 0.24;
    // hull collider (covers turret footprint; barrel overhead is not collided)
    addAabb(-6.85, -1.8, 0, 2.15, -1.7, 4.5, 'tank');
  }
  const tankFirePos = tank.localToWorld(tankFireLocal.clone());
  const tankSmokePos = tankFirePos.clone().add(new THREE.Vector3(0.15, 0.55, 0.25));
  const barrelFirePos = new THREE.Vector3(6.05, 1.5, -27.6);

  // ------------------------------------------------------------------ sandbag barricades
  const sandPalette = [0xa6946c, 0x93825e, 0xb09d76, 0x8a7b5b, 0x9e8c67, 0x877a5d];
  function addSandbagWall(cx, cz, width, rows) {
    const yaw = (rng() - 0.5) * 0.09;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const n = Math.max(2, Math.round((width - 0.9) / 0.92) + 1);
    const step = n > 1 ? (width - 0.92) / (n - 1) : 0;
    for (let r = 0; r < rows; r++) {
      const last = r === rows - 1 && rows > 1;
      const count = last ? Math.max(1, n - 1) : n;
      for (let i = 0; i < count; i++) {
        const lx = last ? -(count - 1) * step * 0.48 + i * step * 0.96 : -(n - 1) * step * 0.5 + i * step;
        const lz = (rng() - 0.5) * 0.16 + (last ? (rng() - 0.5) * 0.06 : 0);
        const wx = cx + lx * cy + lz * sy;
        const wz = cz - lx * sy + lz * cy;
        const wy = 0.27 + r * 0.43 + (rng() - 0.5) * 0.035;
        const yaw2 = yaw + (rng() - 0.5) * 0.15;
        const colr = sandPalette[Math.floor(rng() * sandPalette.length)];
        pushInst(inst.sandbags, M(wx, wy, wz, (rng() - 0.5) * 0.06, yaw2, Math.PI / 2 + (rng() - 0.5) * 0.07, 1.0 + (rng() - 0.5) * 0.09, 0.9 + rng() * 0.18, 0.86 + rng() * 0.12), colr);
      }
    }
    addAabbC(cx, cz, width * 0.5 + 0.16, 0.42, 0, rows * 0.44 + 0.06, 'sandbags');
  }
  addSandbagWall(-4.7, 6.5, 3.1, 3);
  addSandbagWall(4.9, 9.0, 3.0, 3);
  addSandbagWall(-4.6, -10.5, 3.2, 3);
  addSandbagWall(4.6, -17.5, 3.0, 3);
  addSandbagWall(-3.0, -26.5, 2.8, 3);
  addSandbagWall(4.2, -33.5, 2.6, 3);
  addSandbagWall(-4.3, -39.8, 3.0, 3);
  addSandbagWall(4.7, -43.3, 2.4, 2);
  addSandbagWall(-4.4, -43.6, 2.2, 2);

  // ------------------------------------------------------------------ ammunition crates
  const crateTints = [0xffffff, 0xefe4cf, 0xe2d5bd, 0xd9ccb4];
  function addCrate(x, z, size, y = 0) {
    pushInst(inst.crates, M(x, y + size * 0.46, z, 0, (rng() - 0.5) * 0.24, 0, size, size * 0.92, size * 0.95), crateTints[Math.floor(rng() * crateTints.length)]);
  }
  // left · z ≈ 12.4
  addCrate(-5.86, 12.2, 1.26);
  addCrate(-5.9, 13.36, 1.04);
  addCrate(-5.8, 12.72, 0.98, 1.16);
  addAabb(-6.62, -5.08, 0, 2.08, 11.55, 13.95, 'crates');
  // right · z ≈ 15.3
  addCrate(5.88, 15.25, 1.28);
  addCrate(5.8, 14.08, 1.0);
  addCrate(5.92, 16.3, 1.02);
  addCrate(5.84, 15.32, 1.02, 1.18);
  addAabb(5.12, 6.64, 0, 2.14, 13.42, 16.94, 'crates');
  // right · z ≈ -4.6
  addCrate(5.9, -4.6, 1.26);
  addCrate(5.86, -3.38, 0.98);
  addCrate(5.88, -4.72, 0.98, 1.16);
  addAabb(5.12, 6.66, 0, 2.1, -5.38, -2.76, 'crates');
  // left · z ≈ -24.8
  addCrate(-5.9, -24.9, 1.24);
  addCrate(-5.86, -23.82, 0.98);
  addCrate(-5.92, -24.86, 0.94, 1.14);
  addAabb(-6.64, -5.12, 0, 2.06, -25.62, -23.22, 'crates');
  // right · z ≈ -30.6
  addCrate(5.9, -30.6, 1.28);
  addCrate(5.86, -29.48, 1.0);
  addCrate(5.9, -30.5, 1.0, 1.18);
  addAabb(5.12, 6.66, 0, 2.12, -31.38, -28.92, 'crates');
  // left · z ≈ -33.9
  addCrate(-5.94, -33.92, 1.2);
  addCrate(-5.9, -32.82, 0.98);
  addCrate(-5.96, -33.86, 0.94, 1.1);
  addAabb(-6.66, -5.22, 0, 2.0, -34.55, -32.26, 'crates');

  // ------------------------------------------------------------------ abandoned handcart (right, z ≈ 4.1)
  {
    const cart = new THREE.Group();
    cart.position.set(5.05, 0, 4.1);
    cart.rotation.y = 0.12;
    root.add(cart);
    const bed = addBox(1.16, 0.14, 2.15, mats.wood, 0, 0.72, 0, cart);
    bed.rotation.x = 0.03;
    for (const s of [-1, 1]) {
      addBox(0.06, 0.4, 2.15, mats.woodDark, s * 0.6, 0.94, 0, cart);
      addBox(0.07, 0.07, 1.2, mats.woodDark, s * 0.44, 0.85, 1.55, cart).rotation.x = -0.24;
      // wheels
      const wg = new THREE.Group();
      wg.position.set(s * 0.74, 0.52, 0.12);
      cart.add(wg);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.065, 6, 14), mats.woodDark);
      rim.rotation.y = Math.PI / 2;
      rim.castShadow = true;
      wg.add(rim);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.2, 8), mats.iron);
      hub.rotation.z = Math.PI / 2;
      hub.castShadow = true;
      wg.add(hub);
      for (let k = 0; k < 4; k++) {
        const sp = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.86, 0.06), mats.woodDark);
        sp.rotation.x = (k * Math.PI) / 4;
        sp.castShadow = true;
        wg.add(sp);
      }
    }
    addBox(1.16, 0.38, 0.06, mats.woodDark, 0, 0.94, -1.08, cart);
    // sacks of grain / supplies on the bed
    const sackGeo = new THREE.SphereGeometry(0.36, 8, 6);
    for (const [sx, sz, ry] of [[-0.22, 0.32, 0.2], [0.24, -0.32, -0.4], [0.16, 0.48, 0.7]]) {
      const sack = new THREE.Mesh(sackGeo, mats.sandbagPlain);
      sack.position.set(sx, 1.0, sz);
      sack.scale.set(1.0, 0.66, 1.2);
      sack.rotation.y = ry;
      sack.castShadow = true;
      sack.receiveShadow = true;
      cart.add(sack);
    }
    addAabb(3.9, 6.2, 0, 1.55, 2.1, 6.15, 'cart');
  }

  // ------------------------------------------------------------------ burning barrel (right, z ≈ -27.6)
  {
    const barrel = new THREE.Group();
    barrel.position.set(6.05, 0, -27.6);
    root.add(barrel);
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 1.0, 10), mats.ironRust);
    drum.position.y = 0.5;
    drum.castShadow = true;
    drum.receiveShadow = true;
    barrel.add(drum);
    for (const yy of [0.22, 0.8]) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.345, 0.345, 0.07, 10, 1, true), mats.iron);
      band.position.y = yy;
      barrel.add(band);
    }
    const coals = new THREE.Mesh(new THREE.CircleGeometry(0.27, 12), mats.embersBed);
    coals.rotation.x = -Math.PI / 2;
    coals.position.y = 1.01;
    barrel.add(coals);
    addAabb(5.68, 6.42, 0, 1.08, -27.97, -27.23, 'barrel');
  }

  // ------------------------------------------------------------------ telegraph poles + sagging wires
  const poleDefs = [];
  const leftPoleZ = [23.0, 7.5, -7.5, -22.5, -37.5];
  const rightPoleZ = [20.0, 6.8, -11.0, -26.0, -41.0];
  for (const z of leftPoleZ) poleDefs.push({ x: -6.55, z, h: 8.5, side: -1 });
  for (const z of rightPoleZ) poleDefs.push({ x: 6.55, z, h: 8.2, side: 1 });
  const wireGeos = [];
  function addWire(a, b, sag, radius = 0.022) {
    const mid = new THREE.Vector3((a.x + b.x) * 0.5, (a.y + b.y) * 0.5 - sag * 2, (a.z + b.z) * 0.5);
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    wireGeos.push(new THREE.TubeGeometry(curve, 12, radius, 4, false));
    return curve;
  }
  for (const p of poleDefs) {
    const lean = (rng() - 0.5) * 0.045;
    pushInst(inst.poleBodies, M(p.x, p.h * 0.5, p.z, 0, 0, lean, 1, p.h, 1));
    pushInst(inst.poleArms, M(p.x, p.h - 0.7, p.z, 0, 0, 0, 2.0, 0.13, 0.14), 0xb9a487);
    pushInst(inst.poleArms, M(p.x, p.h - 1.3, p.z, 0, 0, 0, 1.3, 0.11, 0.12), 0xa48f72);
    for (const off of [-0.82, 0, 0.82]) pushInst(inst.insulators, M(p.x + off, p.h - 0.57, p.z, 0, 0, 0, 1, 1, 1), 0x9aa091);
    for (const off of [-0.5, 0.5]) pushInst(inst.insulators, M(p.x + off, p.h - 1.17, p.z, 0, 0, 0, 0.8, 0.8, 0.8), 0x8b9182);
    addAabb(p.x - 0.23, p.x + 0.23, 0, p.h, p.z - 0.23, p.z + 0.23, 'pole');
  }
  for (const side of [-1, 1]) {
    const list = poleDefs.filter((p) => p.side === side);
    for (let i = 0; i + 1 < list.length; i++) {
      const pa = list[i];
      const pb = list[i + 1];
      const span = Math.abs(pa.z - pb.z);
      for (const off of [-0.82, 0, 0.82]) {
        addWire(new THREE.Vector3(pa.x + off, pa.h - 0.5, pa.z), new THREE.Vector3(pb.x + off, pb.h - 0.5, pb.z), 0.42 + span * 0.036 + rng() * 0.1, 0.02);
      }
    }
  }
  // two wires cross the street; rags hang from them
  const cross1 = addWire(new THREE.Vector3(-6.55 + 0.82, 8.5 - 0.5, 7.5), new THREE.Vector3(6.55 - 0.82, 8.2 - 0.5, 6.8), 0.95, 0.023);
  const cross2 = addWire(new THREE.Vector3(-6.55 + 0.82, 8.5 - 0.5, -22.5), new THREE.Vector3(6.55 - 0.82, 8.2 - 0.5, -26.0), 1.05, 0.023);
  // snapped dangling wires
  {
    const dangling = new THREE.CatmullRomCurve3([
      new THREE.Vector3(6.55 - 0.82, 7.7, -11.0),
      new THREE.Vector3(5.5, 6.4, -10.5),
      new THREE.Vector3(6.5, 4.6, -9.9),
      new THREE.Vector3(6.95, 3.2, -9.5),
    ]);
    wireGeos.push(new THREE.TubeGeometry(dangling, 16, 0.021, 4, false));
    const dangling2 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-6.55 + 0.5, 7.3, -22.5),
      new THREE.Vector3(-5.7, 6.1, -21.8),
      new THREE.Vector3(-6.6, 4.2, -21.2),
      new THREE.Vector3(-6.95, 2.9, -21.0),
    ]);
    wireGeos.push(new THREE.TubeGeometry(dangling2, 16, 0.021, 4, false));
  }
  {
    let merged = null;
    try { merged = mergeGeometries(wireGeos, false); } catch (err) { merged = null; }
    if (merged) {
      const wm = new THREE.Mesh(merged, mats.wire);
      wm.name = 'wires';
      wm.castShadow = false;
      root.add(wm);
    } else {
      for (const g of wireGeos) root.add(new THREE.Mesh(g, mats.wire));
    }
  }

  // ------------------------------------------------------------------ tattered crimson cloth & banners
  const swayers = [];
  function addCloth(x, y, z, w, h, yaw = 0, opts = {}) {
    const geo = new THREE.PlaneGeometry(w, h, 6, 10);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const r2 = makeRng(opts.seed ?? 4242);
    const ph = opts.phase ?? rng() * 8;
    for (let i = 0; i < pos.count; i++) {
      let px = pos.getX(i);
      let py = pos.getY(i);
      const t = (h * 0.5 - py) / h;
      px *= 1 - t * 0.1 * (opts.taper ?? 1);
      const pz = Math.sin(px * 3.4 + t * 4.2 + ph) * 0.075 * t + Math.sin(t * 9 + px * 2.2 + ph) * 0.035 * t;
      let isBottom = py <= -h * 0.5 + 0.001;
      if (isBottom) {
        const cut = r2();
        py += cut * h * 0.32;
        px += (r2() - 0.5) * w * 0.14;
      }
      pos.setXYZ(i, px, py, pz);
      const fold = 0.76 + 0.24 * Math.cos(px * 3.4 + t * 4.2 + ph);
      const v = clamp(fold * (0.72 + 0.28 * (1 - t * 0.5)) + (r2() - 0.5) * 0.08, 0.45, 1.0);
      colors[i * 3] = v;
      colors[i * 3 + 1] = v * 0.95;
      colors[i * 3 + 2] = v * 0.92;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    geo.translate(0, -h * 0.5, 0);
    const mesh = new THREE.Mesh(geo, mats.cloth);
    mesh.position.set(x, y, z);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = yaw;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 2;
    mesh.name = 'cloth';
    root.add(mesh);
    const phase = opts.phase ?? rng() * 8;
    swayers.push({ mesh, baseX: -0.045, baseZ: 0, amp: opts.amp ?? 0.085, phase });
    return mesh;
  }
  {
    const p = cross1.getPoint(0.24);
    addCloth(p.x, p.y - 0.03, p.z, 0.58, 1.15, 0, { seed: 11, phase: 0.4 });
    const p2 = cross1.getPoint(0.53);
    addCloth(p2.x, p2.y - 0.03, p2.z, 1.0, 1.62, 0, { seed: 12, phase: 1.3, amp: 0.1 });
    const p3 = cross1.getPoint(0.77);
    addCloth(p3.x, p3.y - 0.03, p3.z, 0.62, 1.28, 0, { seed: 13, phase: 2.5 });
    const q1 = cross2.getPoint(0.36);
    addCloth(q1.x, q1.y - 0.03, q1.z, 0.72, 1.5, 0, { seed: 14, phase: 3.1, amp: 0.1 });
    const q2 = cross2.getPoint(0.68);
    addCloth(q2.x, q2.y - 0.03, q2.z, 0.56, 1.08, 0, { seed: 15, phase: 4.2 });
    // wall-hung strips
    addCloth(-7.24, 6.9, 3.6, 0.95, 2.55, Math.PI / 2, { seed: 16, phase: 0.8, amp: 0.06 });
    addCloth(7.22, 6.7, 1.0, 0.9, 2.6, -Math.PI / 2, { seed: 17, phase: 2.0, amp: 0.06 });
    // draped over the balconies
    addCloth(-6.26, 5.44, 16.28 + 0.62, 1.35, 1.55, Math.PI / 2, { seed: 18, phase: 2.9, amp: 0.07 });
    addCloth(6.26, 5.44, 2.86 - 0.62, 1.4, 1.62, -Math.PI / 2, { seed: 19, phase: 4.0, amp: 0.07 });
    // long church banners flanking the rose window / tower
    addCloth(6.95, 10.62, -49.56, 1.15, 3.4, 0, { seed: 20, phase: 1.1, amp: 0.09 });
    addCloth(-6.95, 10.25, -49.6, 0.78, 2.75, 0, { seed: 21, phase: 3.4, amp: 0.1 });
    // pennant on the tank's whip antenna
    addCloth(antTopWorld.x, antTopWorld.y + 0.02, antTopWorld.z, 0.62, 0.44, -0.32, { seed: 22, phase: 5.2, amp: 0.2, taper: 0.3 });
  }

  // ------------------------------------------------------------------ rubble, bricks & splintered timber
  const rockPalette = [0x847b6d, 0x71695c, 0x918572, 0x675f53, 0x7e7365, 0x9b8d78];
  const brickPalette = [0x7e6555, 0x6f594b, 0x8a6e5a, 0x665248, 0x7a6253];
  function addRubblePile(cx, cz, radius, rocks = 14, bricks = 10) {
    const rc = Math.round(rocks * (low ? 0.55 : 1));
    for (let i = 0; i < rc; i++) {
      const a = rng() * TAU;
      const rr0 = Math.sqrt(rng()) * radius * 0.92;
      const s = (0.34 + rng() * 0.66) * (0.68 + radius * 0.24);
      const col = rockPalette[Math.floor(rng() * rockPalette.length)];
      pushInst(inst.rocks, M(cx + Math.cos(a) * rr0, s * 0.28 + rng() * 0.1, cz + Math.sin(a) * rr0, rng() * 3, rng() * TAU, rng() * 3, s * (0.9 + rng() * 0.6), s * (0.55 + rng() * 0.4), s * (0.9 + rng() * 0.5)), col);
    }
    const bc = Math.round(bricks * (low ? 0.5 : 1));
    for (let i = 0; i < bc; i++) {
      const a = rng() * TAU;
      const rr0 = Math.sqrt(rng()) * radius * 1.15;
      pushInst(inst.bricks, M(cx + Math.cos(a) * rr0, 0.07 + rng() * 0.2, cz + Math.sin(a) * rr0, rng() * 1.2, rng() * TAU, rng() * 0.8, 0.8 + rng() * 0.7, 0.8 + rng() * 0.6, 0.8 + rng() * 0.7), brickPalette[Math.floor(rng() * brickPalette.length)]);
    }
  }
  // collidable collapse piles at the alley gaps and near the church
  addRubblePile(-6.12, -13.15, 1.15, 20, 14);
  addAabb(-7.08, -5.25, 0, 0.9, -14.1, -12.3, 'rubble');
  addRubblePile(6.16, -14.3, 1.1, 18, 13);
  addAabb(5.3, 7.05, 0, 0.9, -15.2, -13.4, 'rubble');
  addRubblePile(-6.15, -45.8, 1.05, 17, 11);
  addAabb(-7.05, -5.35, 0, 0.85, -46.7, -44.95, 'rubble');
  addRubblePile(6.2, -36.6, 0.95, 15, 10);
  addAabb(5.38, 7.05, 0, 0.8, -37.45, -35.78, 'rubble');
  // visual-only piles hugging walls and kerbs
  addRubblePile(-6.62, 5.25, 0.62, 9, 6);
  addRubblePile(6.6, 25.6, 0.68, 10, 7);
  addRubblePile(-6.62, 25.3, 0.6, 8, 5);
  addRubblePile(-6.62, 18.3, 0.52, 7, 5);
  addRubblePile(6.62, 18.0, 0.5, 6, 4);
  addRubblePile(6.5, -45.9, 0.78, 11, 8);
  addRubblePile(6.45, -7.8, 0.5, 6, 4);
  addRubblePile(-6.52, -20.4, 0.5, 6, 4);
  addRubblePile(-6.55, -30.2, 0.55, 7, 4);
  addRubblePile(6.45, -33.0, 0.45, 5, 4);
  // loose bricks and splinters scattered along the kerbs
  const kerbBricks = low ? 26 : 52;
  for (let i = 0; i < kerbBricks; i++) {
    const side = rng() > 0.5 ? 1 : -1;
    const z = 30 - rng() * 78;
    const x = side * (6.05 + rng() * 1.15);
    pushInst(inst.bricks, M(x, 0.07 + rng() * 0.06, z, 0, rng() * TAU, rng() * 0.5, 0.7 + rng() * 0.7, 0.7 + rng() * 0.5, 0.7 + rng() * 0.6), brickPalette[Math.floor(rng() * brickPalette.length)]);
  }
  // splintered beams in the two collapsed gaps
  const splinterCols = [0x9c8568, 0x8a7459, 0xb09674];
  pushInst(inst.beams, M(-5.95, 0.42, -13.05, 0.18, 0.55, 0.5, 2.3, 0.14, 0.2), splinterCols[0]);
  pushInst(inst.beams, M(-5.6, 0.24, -13.55, 0.1, -0.4, 0.12, 1.7, 0.12, 0.18), splinterCols[1]);
  pushInst(inst.beams, M(6.0, 0.4, -14.25, 0.2, -0.6, 0.55, 2.1, 0.14, 0.2), splinterCols[2]);
  pushInst(inst.beams, M(6.28, 0.25, -13.7, -0.12, 0.35, 0.1, 1.6, 0.11, 0.17), splinterCols[1]);
  pushInst(inst.beams, M(6.05, 0.32, -36.65, 0.15, -0.4, 0.5, 1.8, 0.12, 0.18), splinterCols[0]);
  pushInst(inst.beams, M(-5.95, 0.3, -45.9, 0.1, 0.55, 0.4, 1.7, 0.12, 0.18), splinterCols[2]);

  // ------------------------------------------------------------------ flush instanced meshes
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const sandbagGeo = new THREE.CapsuleGeometry(0.27, 0.42, 3, 7);
  const rockGeo = new THREE.DodecahedronGeometry(0.32, 0);
  const brickGeo = new THREE.BoxGeometry(0.36, 0.16, 0.2);
  const insulMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0.1 });
  const arcGeo = new THREE.TorusGeometry(0.62, 0.085, 4, 10, Math.PI);
  const poleGeo = new THREE.CylinderGeometry(0.11, 0.17, 1, 7);
  const insulGeo = new THREE.CylinderGeometry(0.06, 0.075, 0.16, 6);
  function makeInstanced(list, geo, mat, cast = false, receive = false, name = '') {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    for (let i = 0; i < list.length; i++) {
      im.setMatrixAt(i, list[i].m);
      if (list[i].c) im.setColorAt(i, list[i].c);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = cast;
    im.receiveShadow = receive;
    im.name = name;
    root.add(im);
    return im;
  }
  makeInstanced(inst.archDark, archGeo, mats.dark, false, false, 'openings-dark');
  makeInstanced(inst.archLit, archGeo, mats.lit, false, false, 'openings-lit');
  makeInstanced(inst.archWood, archGeo, mats.woodDoor, false, false, 'doors-wood');
  makeInstanced(inst.churchGlass, archGeo, mats.stained, false, false, 'church-glass');
  makeInstanced(inst.frameBox, unitBox, mats.trim, true, true, 'stone-trim');
  makeInstanced(inst.frameArc, arcGeo, mats.trim, true, false, 'stone-arches');
  makeInstanced(inst.mullion, unitBox, mats.woodDark, false, false, 'window-bars');
  makeInstanced(inst.boards, unitBox, mats.woodInstance, true, false, 'window-boards');
  makeInstanced(inst.shutters, unitBox, mats.woodInstance, true, false, 'shutters');
  makeInstanced(inst.beams, unitBox, mats.woodInstance, true, true, 'timber');
  makeInstanced(inst.ironBars, unitBox, mats.iron, true, false, 'ironwork');
  makeInstanced(inst.sandbags, sandbagGeo, mats.sandbag, true, true, 'sandbags');
  makeInstanced(inst.rocks, rockGeo, mats.rock, castShadows, true, 'rubble-rocks');
  makeInstanced(inst.bricks, brickGeo, mats.brick, false, true, 'rubble-bricks');
  makeInstanced(inst.crates, unitBox, mats.crate, true, true, 'crates');
  makeInstanced(inst.poleBodies, poleGeo, mats.pole, true, false, 'telegraph-poles');
  makeInstanced(inst.poleArms, unitBox, mats.woodInstance, true, false, 'pole-crossarms');
  makeInstanced(inst.insulators, insulGeo, insulMat, false, false, 'insulators');

  // ------------------------------------------------------------------ fire lights
  const tankLight = new THREE.PointLight(0xff7b34, 32, 16, 2);
  tankLight.position.copy(tankFirePos).add(new THREE.Vector3(0, 0.4, 0));
  root.add(tankLight);
  const barrelLight = new THREE.PointLight(0xff8a3a, 13, 11, 2);
  barrelLight.position.set(6.0, 1.85, -27.6);
  root.add(barrelLight);
  const churchLight = new THREE.PointLight(0xffb066, 12, 16, 2);
  churchLight.position.set(0, 3.6, -46.6);
  root.add(churchLight);

  // ------------------------------------------------------------------ smoke / ember / ash particle pools
  const smoke = createParticleSystem(root, { count: low ? 56 : 112, texture: TEX.smoke, additive: false, opacity: 0.94, maxSize: 270, renderOrder: 7 });
  const embers = createParticleSystem(root, { count: low ? 30 : 74, texture: TEX.ember, additive: true, opacity: 1, maxSize: 90, renderOrder: 8 });
  const farSmoke = createParticleSystem(root, { count: low ? 38 : 68, texture: TEX.smoke, additive: false, opacity: 0.9, maxSize: 380, renderOrder: 6 });
  const ash = createAshSystem(root, low ? 42 : 96, TEX.ash);

  // animated flame billboards
  const flames = [];
  function addFlame(x, y, z, base, phase, tint = 0xffb266, aspect = 1.55) {
    const mat = new THREE.SpriteMaterial({ map: TEX.flame, color: tint, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const sp = new THREE.Sprite(mat);
    sp.position.set(x, y, z);
    sp.scale.set(base, base * aspect, 1);
    sp.renderOrder = 9;
    root.add(sp);
    flames.push({ sp, mat, x, y, z, base, aspect, phase });
  }
  addFlame(tankFirePos.x, tankFirePos.y + 0.4, tankFirePos.z, 2.4, 0.3, 0xffb25e);
  addFlame(tankFirePos.x - 0.5, tankFirePos.y + 0.15, tankFirePos.z + 0.35, 1.5, 1.9, 0xff9948);
  addFlame(tankFirePos.x + 0.5, tankFirePos.y + 0.25, tankFirePos.z + 0.15, 1.25, 3.3, 0xffbe70);
  addFlame(barrelFirePos.x, 1.72, barrelFirePos.z, 1.35, 0.7, 0xffab55);
  addFlame(barrelFirePos.x + 0.07, 1.5, barrelFirePos.z + 0.05, 0.85, 2.5, 0xffc070);

  // ------------------------------------------------------------------ emitter definitions
  const fx = { smokeAcc: 0, emberAcc: 0, barrelSmokeAcc: 0, barrelEmberAcc: 0, farAcc: 0 };
  const farOrigins = [
    new THREE.Vector3(-7.8, 10.0, -46.5),
    new THREE.Vector3(8.0, 9.6, -37.0),
    new THREE.Vector3(-7.8, 9.2, -18.0),
  ];
  function emitTankSmoke(preAge = 0) {
    const life = 3.0 + Math.random() * 2.3;
    const k = 0.75 + Math.random() * 0.5;
    smoke.spawn({
      x: tankSmokePos.x + (Math.random() - 0.5) * 0.7,
      y: tankSmokePos.y + (Math.random() - 0.5) * 0.3,
      z: tankSmokePos.z + (Math.random() - 0.5) * 0.6,
      vx: (0.55 + Math.random() * 0.85) * k,
      vy: 0.85 + Math.random() * 0.8,
      vz: 0.2 + Math.random() * 0.55,
      life,
      size0: 0.72 + Math.random() * 0.5,
      size1: 3.8 + Math.random() * 2.1,
      cr: 0.062 + Math.random() * 0.04, cg: 0.055 + Math.random() * 0.035, cb: 0.048 + Math.random() * 0.03,
      dr: 0.12, dg: 0.105, db: 0.086,
      a0: 0.5 + Math.random() * 0.22,
      fadeIn: 0.3, fadePow: 1.5, drag: 0.16, grav: 0.2,
    }, preAge);
  }
  function emitBarrelSmoke(preAge = 0) {
    const life = 2.0 + Math.random() * 1.6;
    smoke.spawn({
      x: barrelFirePos.x + (Math.random() - 0.5) * 0.36,
      y: 1.35 + Math.random() * 0.3,
      z: barrelFirePos.z + (Math.random() - 0.5) * 0.36,
      vx: 0.35 + Math.random() * 0.6,
      vy: 0.75 + Math.random() * 0.7,
      vz: 0.15 + Math.random() * 0.4,
      life,
      size0: 0.38 + Math.random() * 0.3,
      size1: 1.9 + Math.random() * 1.3,
      cr: 0.06 + Math.random() * 0.03, cg: 0.055 + Math.random() * 0.03, cb: 0.048 + Math.random() * 0.025,
      dr: 0.12, dg: 0.105, db: 0.088,
      a0: 0.3 + Math.random() * 0.18,
      fadeIn: 0.25, fadePow: 1.5, drag: 0.18, grav: 0.16,
    }, preAge);
  }
  function emitFarSmoke(preAge = 0, idx) {
    const o = farOrigins[idx != null ? idx : Math.floor(Math.random() * farOrigins.length)];
    const life = 7.0 + Math.random() * 2.2;
    farSmoke.spawn({
      x: o.x + (Math.random() - 0.5) * 0.9,
      y: o.y + Math.random() * 0.8,
      z: o.z + (Math.random() - 0.5) * 0.9,
      vx: 0.7 + Math.random() * 0.7,
      vy: 2.6 + Math.random() * 1.2,
      vz: 0.2 + Math.random() * 0.35,
      life,
      size0: 2.2 + Math.random() * 1.0,
      size1: 10.5 + Math.random() * 4.0,
      cr: 0.08 + Math.random() * 0.04, cg: 0.072 + Math.random() * 0.035, cb: 0.062 + Math.random() * 0.03,
      dr: 0.17, dg: 0.15, db: 0.128,
      a0: 0.44 + Math.random() * 0.16,
      fadeIn: 1.1, fadePow: 0.85, drag: 0.06, grav: 0.06,
    }, preAge);
  }
  function emitTankEmber(preAge = 0) {
    embers.spawn({
      x: tankFirePos.x + (Math.random() - 0.5) * 0.85,
      y: tankFirePos.y + 0.15 + Math.random() * 0.4,
      z: tankFirePos.z + (Math.random() - 0.5) * 0.75,
      vx: 0.25 + Math.random() * 0.9,
      vy: 0.9 + Math.random() * 2.0,
      vz: 0.1 + Math.random() * 0.6,
      life: 0.45 + Math.random() * 0.75,
      size0: 0.13 + Math.random() * 0.24, size1: 0.02,
      cr: 1.0, cg: 0.64, cb: 0.26, dr: 0.9, dg: 0.2, db: 0.05,
      a0: 0.95, fadeIn: 0.03, fadePow: 1.15, drag: 0.5, grav: 0.35,
    }, preAge);
  }
  function emitBarrelEmber(preAge = 0) {
    embers.spawn({
      x: barrelFirePos.x + (Math.random() - 0.5) * 0.45,
      y: 1.3 + Math.random() * 0.3,
      z: barrelFirePos.z + (Math.random() - 0.5) * 0.45,
      vx: 0.2 + Math.random() * 0.65,
      vy: 0.8 + Math.random() * 1.6,
      vz: 0.1 + Math.random() * 0.45,
      life: 0.4 + Math.random() * 0.7,
      size0: 0.09 + Math.random() * 0.18, size1: 0.02,
      cr: 1.0, cg: 0.62, cb: 0.24, dr: 0.88, dg: 0.2, db: 0.05,
      a0: 0.92, fadeIn: 0.03, fadePow: 1.15, drag: 0.5, grav: 0.32,
    }, preAge);
  }
  function prewarmFx() {
    const tankSmokeN = low ? 8 : 18;
    for (let i = 0; i < tankSmokeN; i++) emitTankSmoke(Math.random() * 3.8);
    for (let i = 0; i < (low ? 9 : 20); i++) emitFarSmoke(Math.random() * 6.2, i % farOrigins.length);
    for (let i = 0; i < (low ? 6 : 16); i++) emitTankEmber(Math.random() * 0.7);
    for (let i = 0; i < 5; i++) emitBarrelSmoke(Math.random() * 2.6);
    for (let i = 0; i < 4; i++) emitBarrelEmber(Math.random() * 0.5);
    smoke.update(0.0001);
    farSmoke.update(0.0001);
    embers.update(0.0001);
  }
  prewarmFx();

  // ------------------------------------------------------------------ capture-zone ring + beacon (hidden initially)
  const zoneGroup = new THREE.Group();
  zoneGroup.position.set(ZONE.x, 0, ZONE.z);
  zoneGroup.visible = false;
  zoneGroup.name = 'capture-zone';
  root.add(zoneGroup);
  const zoneMatOuter = new THREE.MeshBasicMaterial({ color: 0xffb95c, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
  const zoneMatInner = zoneMatOuter.clone();
  const zoneMatDisc = new THREE.MeshBasicMaterial({ color: 0xffb95c, transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
  // Very soft centre haze only (opacity kept around .05-.10 so it never reads as a curtain).
  const zoneMatBeam = new THREE.MeshBasicMaterial({ map: TEX.beam, color: 0xffb95c, transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
  const zoneMatCore = new THREE.MeshBasicMaterial({ color: 0xffd28a, transparent: true, opacity: 0.24, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false });
  const zoneMatPillar = new THREE.MeshBasicMaterial({ map: TEX.beam, color: 0xffb95c, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
  const zoneTickMat = new THREE.MeshBasicMaterial({ color: 0xffd08a, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false });

  const zRingOuter = new THREE.Mesh(new THREE.RingGeometry(5.72, 6.0, 72), zoneMatOuter);
  zRingOuter.rotation.x = -Math.PI / 2;
  zRingOuter.position.y = 0.055;
  zoneGroup.add(zRingOuter);
  const zRingInner = new THREE.Mesh(new THREE.RingGeometry(5.2, 5.28, 64), zoneMatInner);
  zRingInner.rotation.x = -Math.PI / 2;
  zRingInner.position.y = 0.06;
  zoneGroup.add(zRingInner);
  const zDisc = new THREE.Mesh(new THREE.CircleGeometry(5.95, 48), zoneMatDisc);
  zDisc.rotation.x = -Math.PI / 2;
  zDisc.position.y = 0.035;
  zDisc.renderOrder = 3;
  zoneGroup.add(zDisc);
  const zoneSpin = new THREE.Group();
  zoneGroup.add(zoneSpin);
  {
    const ticks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.012, 0.09), zoneTickMat, 28);
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * TAU;
      ticks.setMatrixAt(i, M(Math.sin(a) * 5.47, 0.07, Math.cos(a) * 5.47, 0, a, 0, i % 7 === 0 ? 1.7 : 1, 1, 1));
    }
    ticks.instanceMatrix.needsUpdate = true;
    zoneSpin.add(ticks);
  }
  // Four slim corner light shafts mark the footprint without blocking the view of the church.
  const zonePillars = [];
  {
    const pillarGeo = new THREE.CylinderGeometry(0.035, 0.11, 7.6, 8, 1, true);
    const heights = [0.86, 1.02, 0.93, 1.08];
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * Math.PI / 2;
      const p = new THREE.Mesh(pillarGeo, zoneMatPillar);
      p.scale.y = heights[i];
      p.position.set(Math.sin(a) * 4.9, 3.8 * heights[i], Math.cos(a) * 4.9);
      p.renderOrder = 4;
      zoneGroup.add(p);
      zonePillars.push(p);
    }
  }
  // Barely-there soft centre haze + a slim beacon line
  const zBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.62, 11.5, 20, 1, true), zoneMatBeam);
  zBeam.position.y = 5.75;
  zBeam.renderOrder = 4;
  zoneGroup.add(zBeam);
  const zCore = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.05, 9.5, 8, 1, true), zoneMatCore);
  zCore.position.y = 4.75;
  zCore.renderOrder = 4;
  zoneGroup.add(zCore);
  const zoneLight = new THREE.PointLight(0xffb24a, 0, 22, 2);
  zoneLight.position.set(0, 2.4, 0);
  zoneGroup.add(zoneLight);

  let zoneActive = false;
  let zoneMode = 'ridge';
  function applyZoneMode(mode) {
    const c = mode === 'hold' ? 0xffa23c : 0xffb95c;
    zoneMatOuter.color.setHex(c);
    zoneMatInner.color.setHex(c);
    zoneMatDisc.color.setHex(c);
    zoneMatBeam.color.setHex(c);
    zoneMatPillar.color.setHex(c);
    zoneMatCore.color.setHex(mode === 'hold' ? 0xffc070 : 0xffd28a);
    zoneTickMat.color.setHex(mode === 'hold' ? 0xffc070 : 0xffd08a);
    zoneLight.color.setHex(mode === 'hold' ? 0xffa040 : 0xffb24a);
  }
  function setZoneActive(show, mode = 'ridge') {
    zoneActive = !!show;
    if (mode === 'hold' || mode === 'ridge') zoneMode = mode;
    applyZoneMode(zoneMode);
    zoneGroup.visible = zoneActive;
    if (zoneActive) {
      zoneMatOuter.opacity = 0.42;
      zoneMatInner.opacity = 0.36;
      zoneMatDisc.opacity = 0.09;
      zoneMatBeam.opacity = 0.06;
      zoneMatCore.opacity = 0.24;
      zoneMatPillar.opacity = 0.42;
      zoneTickMat.opacity = 0.62;
      zoneLight.intensity = zoneMode === 'hold' ? 15 : 11;
    } else {
      zoneLight.intensity = 0;
    }
  }

  // ------------------------------------------------------------------ spawn points
  const spawnPoints = {
    initial: [
      { x: -1.5, z: 20.8 },
      { x: 2.3, z: 16.4 },
      { x: -2.8, z: 12.0 },
      { x: 1.2, z: 9.2 },
    ],
    ridge: [
      { x: -4.1, z: -47.3 },
      { x: 4.1, z: -47.3 },
    ],
    holdWaves: [
      [{ x: -1.4, z: -20.6 }, { x: 2.6, z: -23.4 }, { x: -3.4, z: -31.0 }],
      [{ x: 0.8, z: -34.6 }, { x: -1.8, z: -37.2 }, { x: 2.4, z: -37.8 }],
    ],
  };

  // ------------------------------------------------------------------ queries
  function raycast(origin, dir, maxDist = 160) {
    if (!origin || !dir) return null;
    let dx = dir.x, dy = dir.y, dz = dir.z;
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 1e-9)) return null;
    dx /= len; dy /= len; dz /= len;
    const limit = Number.isFinite(maxDist) ? Math.max(0, maxDist) : 160;
    if (!(limit > 0)) return null;
    const ox = origin.x, oy = origin.y, oz = origin.z;
    let best = limit;
    let bestTag = null;
    let bestKind = null;

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      let t0 = 0, t1 = best;
      // X slab
      if (Math.abs(dx) < 1e-9) {
        if (ox < c.minX || ox > c.maxX) continue;
      } else {
        let ta = (c.minX - ox) / dx, tb = (c.maxX - ox) / dx;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) continue;
      }
      // Y slab
      if (Math.abs(dy) < 1e-9) {
        if (oy < c.minY || oy > c.maxY) continue;
      } else {
        let ta = (c.minY - oy) / dy, tb = (c.maxY - oy) / dy;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) continue;
      }
      // Z slab
      if (Math.abs(dz) < 1e-9) {
        if (oz < c.minZ || oz > c.maxZ) continue;
      } else {
        let ta = (c.minZ - oz) / dz, tb = (c.maxZ - oz) / dz;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) continue;
      }
      if (t0 < best) {
        best = t0;
        bestTag = c.tag;
        bestKind = 'world';
      }
    }
    // ground plane at y = 0
    if (dy < -1e-7) {
      const tg = -oy / dy;
      if (tg >= 0 && tg < best) {
        best = tg;
        bestTag = 'ground';
        bestKind = 'ground';
      }
    }
    if (bestKind == null) return null;
    return {
      distance: best,
      point: new THREE.Vector3(ox + dx * best, oy + dy * best, oz + dz * best),
      tag: bestTag,
      kind: bestKind,
    };
  }

  function segmentBlocked(a, b) {
    if (!a || !b) return false;
    const ax = a.x, ay = a.y, az = a.z;
    const dx = b.x - ax, dy = b.y - ay, dz = b.z - az;
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      let t0 = 0, t1 = 1;
      if (Math.abs(dx) < 1e-9) {
        if (ax < c.minX || ax > c.maxX) continue;
      } else {
        let ta = (c.minX - ax) / dx, tb = (c.maxX - ax) / dx;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) continue;
      }
      if (Math.abs(dy) < 1e-9) {
        if (ay < c.minY || ay > c.maxY) continue;
      } else {
        let ta = (c.minY - ay) / dy, tb = (c.maxY - ay) / dy;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) continue;
      }
      if (Math.abs(dz) < 1e-9) {
        if (az < c.minZ || az > c.maxZ) continue;
      } else {
        let ta = (c.minZ - az) / dz, tb = (c.maxZ - az) / dz;
        if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) continue;
      }
      if (t0 <= t1 && t1 > 0.001 && t0 < 0.999) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ per-frame update
  let elapsed = 0;
  const RATES_HIGH = { tankSmoke: 15, tankEmber: 28, barrelSmoke: 4.5, barrelEmber: 9, farSmoke: 5.0 };
  const RATES_LOW = { tankSmoke: 8, tankEmber: 15, barrelSmoke: 3, barrelEmber: 5, farSmoke: 3.0 };

  function update(dt, time, playerPos) {
    const d = Number.isFinite(dt) ? clamp(dt, 0, 0.05) : 0.016;
    const t = Number.isFinite(time) ? time : (elapsed += d);

    // flickering fire light
    tankLight.intensity = (low ? 27 : 32) * (0.8 + 0.2 * Math.sin(t * 11.3) + 0.12 * Math.sin(t * 23.7 + 1.3) + 0.07 * Math.sin(t * 5.1 + 0.4));
    barrelLight.intensity = 13 * (0.78 + 0.22 * Math.sin(t * 9.7 + 2.0) + 0.14 * Math.sin(t * 19.3 + 0.4));
    churchLight.intensity = 12 * (0.9 + 0.1 * Math.sin(t * 2.3 + 0.7));

    for (const f of flames) {
      const k = 1 + 0.2 * Math.sin(t * 11 + f.phase) + 0.12 * Math.sin(t * 17.3 + f.phase * 2.1);
      f.sp.scale.set(f.base * k, f.base * f.aspect * (0.86 + 0.2 * Math.sin(t * 13.4 + f.phase)), 1);
      f.mat.opacity = 0.68 + 0.24 * Math.sin(t * 8.7 + f.phase * 1.3);
      f.sp.position.x = f.x + 0.07 * Math.sin(t * 7.1 + f.phase);
      f.sp.position.y = f.y + 0.09 * Math.sin(t * 5.3 + f.phase);
    }

    const rates = low ? RATES_LOW : RATES_HIGH;
    fx.smokeAcc += d * rates.tankSmoke;
    while (fx.smokeAcc >= 1) { fx.smokeAcc -= 1; emitTankSmoke(0); }
    fx.emberAcc += d * rates.tankEmber;
    while (fx.emberAcc >= 1) { fx.emberAcc -= 1; emitTankEmber(0); }
    fx.barrelSmokeAcc += d * rates.barrelSmoke;
    while (fx.barrelSmokeAcc >= 1) { fx.barrelSmokeAcc -= 1; emitBarrelSmoke(0); }
    fx.barrelEmberAcc += d * rates.barrelEmber;
    while (fx.barrelEmberAcc >= 1) { fx.barrelEmberAcc -= 1; emitBarrelEmber(0); }
    fx.farAcc += d * rates.farSmoke;
    while (fx.farAcc >= 1) { fx.farAcc -= 1; emitFarSmoke(0); }
    smoke.update(d);
    farSmoke.update(d);
    embers.update(d);
    ash.update(d, t, playerPos);

    for (const s of swayers) {
      s.mesh.rotation.x = s.baseX + Math.sin(t * 1.65 + s.phase) * s.amp;
      s.mesh.rotation.z = s.baseZ + Math.sin(t * 1.05 + s.phase * 1.7) * s.amp * 0.65;
    }

    if (zoneActive) {
      const speed = zoneMode === 'hold' ? 4.4 : 2.7;
      const pulse = 0.5 + 0.5 * Math.sin(t * speed);
      const pulse2 = 0.5 + 0.5 * Math.sin(t * speed * 2 + 1.1);
      zoneMatOuter.opacity = 0.28 + pulse * 0.26;
      zoneMatInner.opacity = 0.2 + pulse2 * 0.24;
      zoneMatDisc.opacity = 0.035 + pulse * 0.055;
      zoneMatBeam.opacity = 0.035 + pulse * 0.05;
      zoneMatCore.opacity = 0.14 + pulse * 0.16;
      zoneMatPillar.opacity = 0.3 + pulse * 0.22;
      zoneTickMat.opacity = 0.42 + pulse2 * 0.25;
      const s = 1 + 0.016 * Math.sin(t * speed + 0.4);
      zRingOuter.scale.set(s, s, 1);
      zRingInner.scale.set(2 - s, 2 - s, 1);
      zBeam.scale.set(1 + 0.05 * pulse, 1, 1 + 0.05 * pulse);
      zBeam.rotation.y = t * 0.35;
      zoneSpin.rotation.y = -t * 0.3;
      for (let i = 0; i < zonePillars.length; i++) {
        const pp = zonePillars[i];
        const k = 0.9 + 0.1 * Math.sin(t * (2.8 + i * 0.37) + i * 1.7);
        pp.scale.x = k;
        pp.scale.z = k;
      }
      zoneLight.intensity = (zoneMode === 'hold' ? 16 : 12) * (0.68 + 0.32 * pulse);
    }
  }

  // ------------------------------------------------------------------ reset
  function reset() {
    smoke.clear();
    farSmoke.clear();
    embers.clear();
    ash.reset();
    fx.smokeAcc = 0;
    fx.emberAcc = 0;
    fx.barrelSmokeAcc = 0;
    fx.barrelEmberAcc = 0;
    fx.farAcc = 0;
    elapsed = 0;
    zoneMode = 'ridge';
    setZoneActive(false);
    prewarmFx();
    tankLight.intensity = low ? 27 : 32;
    barrelLight.intensity = 13;
    churchLight.intensity = 12;
    for (const s of swayers) {
      s.mesh.rotation.x = s.baseX;
      s.mesh.rotation.z = s.baseZ;
    }
  }

  return {
    colliders,
    limits: { minX: LIMITS.minX, maxX: LIMITS.maxX, minZ: LIMITS.minZ, maxZ: LIMITS.maxZ },
    zone: { x: ZONE.x, z: ZONE.z, radius: ZONE.radius },
    spawnPoints,
    raycast,
    segmentBlocked,
    update,
    setZoneActive,
    reset,
  };
}
