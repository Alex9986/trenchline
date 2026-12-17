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
    // draw as wide, flat cloud banks — a full circular radial gradient reads as
    // concentric rings on the sky dome once the camera looks steeply upward.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, 0.3);
    const sg = ctx.createRadialGradient(0, 0, 0, 0, 0, rad);
    sg.addColorStop(0, `rgba(46,42,36,${a})`);
    sg.addColorStop(1, 'rgba(46,42,36,0)');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(0, 0, rad, 0, TAU);
    ctx.fill();
    ctx.restore();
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

// ============================================================================
// v0.2 extra procedural textures (brick, plaster, church, market, posters, water…)
// ============================================================================
function scaleDraw(fn, bw, bh) {
  return (ctx, W, H) => {
    ctx.save();
    ctx.scale(W / bw, H / bh);
    fn(ctx, bw, bh);
    ctx.restore();
  };
}

function drawBrick(ctx, W, H) {
  const rnd = makeRng(3301);
  ctx.fillStyle = '#5a4b3d';
  ctx.fillRect(0, 0, W, H);
  const bh = Math.round(H / 21);
  const bw = Math.round(W / 8.5);
  for (let row = 0; row * bh < H + bh; row++) {
    const off = (row % 2) * bw * 0.5 + (rnd() - 0.5) * 6;
    for (let x = -off - bw; x < W + bw; x += bw) {
      const v = 0.78 + rnd() * 0.4;
      ctx.fillStyle = `rgb(${Math.round(150 * v)},${Math.round(94 * v)},${Math.round(67 * v)})`;
      rr(ctx, x + 2.5, row * bh + 2.5, bw - 5, bh - 5, 2 + rnd() * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,226,190,0.11)';
      ctx.fillRect(x + 5, row * bh + 3, bw - 12, 2);
      ctx.fillStyle = 'rgba(28,18,12,0.24)';
      ctx.fillRect(x + 5, row * bh + bh - 6, bw - 12, 2.5);
      if (rnd() < 0.16) {
        ctx.fillStyle = 'rgba(36,28,20,0.3)';
        ctx.beginPath();
        ctx.arc(x + bw * 0.5, row * bh + bh * 0.5, 4 + rnd() * 7, 0, TAU);
        ctx.fill();
      }
      x += 0;
    }
  }
  for (let i = 0; i < 14; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 30 + rnd() * 90;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, `rgba(${rnd() > 0.5 ? '40,32,24' : '190,160,124'},${0.08 + rnd() * 0.12})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  // old plaster remnants
  for (let i = 0; i < 5; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 30 + rnd() * 60;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, 'rgba(196,182,158,0.75)');
    gr.addColorStop(0.7, 'rgba(182,166,140,0.35)');
    gr.addColorStop(1, 'rgba(182,166,140,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
}

function drawPlaster(ctx, W, H) {
  const rnd = makeRng(5511);
  ctx.fillStyle = '#b3a488';
  ctx.fillRect(0, 0, W, H);
  // trowel mottling
  for (let i = 0; i < 60; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 24 + rnd() * 80;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    const dark = rnd() > 0.5;
    gr.addColorStop(0, dark ? `rgba(88,76,58,${0.08 + rnd() * 0.12})` : `rgba(224,210,184,${0.08 + rnd() * 0.12})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  // exposed brick patches
  const brick = (x, y, w, h) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = '#5c4a3b';
    ctx.fillRect(x, y, w, h);
    const bh = 15;
    const bw = 38;
    for (let r = 0; r * bh < h + bh; r++) {
      const off = (r % 2) * bw * 0.5;
      for (let c = -1; c * bw < w + bw; c++) {
        const v = 0.78 + rnd() * 0.34;
        ctx.fillStyle = `rgb(${Math.round(146 * v)},${Math.round(92 * v)},${Math.round(66 * v)})`;
        rr(ctx, x + c * bw + off + 2, y + r * bh + 2, bw - 4, bh - 4, 2);
        ctx.fill();
      }
    }
    ctx.restore();
  };
  for (let i = 0; i < 5; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rw = 40 + rnd() * 120;
    const rh = 34 + rnd() * 86;
    // ragged plaster edge around the brick patch
    ctx.fillStyle = 'rgba(84,72,56,0.5)';
    ctx.beginPath();
    ctx.ellipse(cx, cy, rw * 0.62, rh * 0.62, rnd() * 3, 0, TAU);
    ctx.fill();
    brick(cx - rw * 0.5, cy - rh * 0.5, rw, rh);
    ctx.strokeStyle = 'rgba(60,50,38,0.55)';
    ctx.lineWidth = 3;
    ctx.strokeRect(cx - rw * 0.5, cy - rh * 0.5, rw, rh);
  }
  // rain stains
  for (let i = 0; i < 9; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H * 0.4;
    const w = 10 + rnd() * 34;
    const h = 60 + rnd() * 170;
    const gr = ctx.createLinearGradient(0, cy, 0, cy + h);
    gr.addColorStop(0, `rgba(44,38,30,${0.16 + rnd() * 0.14})`);
    gr.addColorStop(1, 'rgba(44,38,30,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx, cy, w, h);
  }
  // cracks
  ctx.strokeStyle = 'rgba(54,44,34,0.55)';
  for (let i = 0; i < 7; i++) {
    let cx = rnd() * W;
    let cy = rnd() * H;
    ctx.lineWidth = 1 + rnd() * 1.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let k = 0; k < 6; k++) {
      cx += (rnd() - 0.5) * 44;
      cy += 10 + rnd() * 26;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }
}

function drawFloor(ctx, W, H) {
  const rnd = makeRng(8802);
  ctx.fillStyle = '#36322b';
  ctx.fillRect(0, 0, W, H);
  let y = -20;
  while (y < H + 30) {
    const rh = 58 + rnd() * 30;
    let x = -40 - rnd() * 50;
    while (x < W + 40) {
      const rw = 70 + rnd() * 70;
      const v = 0.82 + rnd() * 0.3;
      const warm = rnd();
      ctx.fillStyle = `rgb(${Math.round(132 * v + warm * 10)},${Math.round(123 * v + warm * 7)},${Math.round(106 * v + warm * 3)})`;
      rr(ctx, x + 3, y + 3, rw - 6, rh - 6, 3 + rnd() * 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(236,224,202,0.13)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x + 9, y + 6);
      ctx.lineTo(x + rw - 9, y + 6);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(14,12,10,0.32)';
      ctx.beginPath();
      ctx.moveTo(x + 9, y + rh - 6);
      ctx.lineTo(x + rw - 9, y + rh - 6);
      ctx.stroke();
      for (let k = 0; k < 4; k++) {
        ctx.fillStyle = rnd() > 0.5 ? 'rgba(30,26,20,0.10)' : 'rgba(230,216,190,0.07)';
        ctx.beginPath();
        ctx.arc(x + 14 + rnd() * (rw - 28), y + 10 + rnd() * (rh - 20), 2 + rnd() * 6, 0, TAU);
        ctx.fill();
      }
      x += rw;
    }
    y += rh;
  }
  // worn path / wax / soot
  for (let i = 0; i < 14; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 40 + rnd() * 110;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, `rgba(${rnd() > 0.55 ? '26,22,17' : '176,162,136'},${0.08 + rnd() * 0.12})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  ctx.strokeStyle = 'rgba(22,19,15,0.42)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 8; i++) {
    let cx = rnd() * W;
    let cy = rnd() * H;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let k = 0; k < 5; k++) {
      cx += (rnd() - 0.5) * 40;
      cy += 10 + rnd() * 24;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }
}

function makeAwningDraw(c1, c2, seed) {
  return function (ctx, W, H) {
    const rnd = makeRng(seed);
    ctx.fillStyle = c2;
    ctx.fillRect(0, 0, W, H);
    const n = 8;
    for (let i = 0; i < n; i += 2) {
      ctx.fillStyle = c1;
      ctx.fillRect((i * W) / n, 0, W / n, H);
    }
    // cloth folds / shading
    for (let x = 0; x < W; x += 22) {
      const a = 0.5 + 0.5 * Math.sin(x * 0.09 + rnd() * 0.5);
      const g = ctx.createLinearGradient(x, 0, x + 22, 0);
      g.addColorStop(0, `rgba(30,22,15,${0.22 + a * 0.12})`);
      g.addColorStop(0.5, 'rgba(255,238,208,0.08)');
      g.addColorStop(1, `rgba(30,22,15,${0.18 + (1 - a) * 0.12})`);
      ctx.fillStyle = g;
      ctx.fillRect(x, 0, 22, H);
    }
    // weathering / stains
    for (let i = 0; i < 16; i++) {
      const cx = rnd() * W;
      const cy = rnd() * H;
      const rad = 16 + rnd() * 54;
      const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      gr.addColorStop(0, `rgba(${rnd() > 0.5 ? '34,27,19' : '198,176,140'},${0.1 + rnd() * 0.16})`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = gr;
      ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
    }
    // faded emblem
    ctx.save();
    ctx.translate(W * 0.5, H * 0.5);
    ctx.strokeStyle = 'rgba(52,36,22,0.35)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(0, 0, 34, 0, TAU);
    ctx.stroke();
    ctx.restore();
    // stitched patch
    ctx.strokeStyle = 'rgba(40,30,20,0.4)';
    ctx.lineWidth = 2;
    ctx.strokeRect(W * 0.65, H * 0.55, 46, 34);
    ctx.strokeRect(W * 0.12, H * 0.2, 30, 26);
  };
}

function drawWater(ctx, W, H) {
  const rnd = makeRng(7712);
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#1f302d');
  g.addColorStop(0.5, '#2b403b');
  g.addColorStop(1, '#172522');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 30; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rx = 20 + rnd() * 70;
    const ry = 4 + rnd() * 12;
    ctx.strokeStyle = `rgba(${rnd() > 0.45 ? '178,198,184' : '16,24,22'},${0.08 + rnd() * 0.16})`;
    ctx.lineWidth = 1 + rnd() * 2.4;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, (rnd() - 0.5) * 0.6, 0, TAU);
    ctx.stroke();
  }
  for (let i = 0; i < 12; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 10 + rnd() * 40;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, `rgba(214,226,206,${0.1 + rnd() * 0.18})`);
    gr.addColorStop(1, 'rgba(214,226,206,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
}

// triptych altarpiece
function drawAltar(ctx, W, H) {
  const rnd = makeRng(3939);
  ctx.fillStyle = '#2c2117';
  ctx.fillRect(0, 0, W, H);
  // gilt frame
  ctx.strokeStyle = '#b58a3e';
  ctx.lineWidth = 16;
  ctx.strokeRect(14, 14, W - 28, H - 28);
  ctx.strokeStyle = '#6d4a22';
  ctx.lineWidth = 5;
  ctx.strokeRect(30, 30, W - 60, H - 60);
  const arch = (x, y, w, h, base) => {
    const gr = ctx.createLinearGradient(0, y, 0, y + h);
    gr.addColorStop(0, '#c49a4c');
    gr.addColorStop(0.55, '#8a6a34');
    gr.addColorStop(1, '#4a3620');
    ctx.fillStyle = gr;
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + w * 0.5);
    ctx.arc(x + w * 0.5, y + w * 0.5, w * 0.5, Math.PI, 0);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#e0bb6c';
    ctx.lineWidth = 5;
    ctx.stroke();
    // robe
    ctx.fillStyle = base;
    ctx.beginPath();
    ctx.moveTo(x + w * 0.18, y + h);
    ctx.quadraticCurveTo(x + w * 0.16, y + h * 0.55, x + w * 0.5, y + h * 0.46);
    ctx.quadraticCurveTo(x + w * 0.84, y + h * 0.55, x + w * 0.82, y + h);
    ctx.closePath();
    ctx.fill();
    // halo + head
    ctx.fillStyle = '#e6c36e';
    ctx.beginPath();
    ctx.arc(x + w * 0.5, y + h * 0.34, w * 0.23, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#c69c74';
    ctx.beginPath();
    ctx.ellipse(x + w * 0.5, y + h * 0.35, w * 0.11, w * 0.15, 0, 0, TAU);
    ctx.fill();
    // halo rim
    ctx.strokeStyle = '#f2d890';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x + w * 0.5, y + h * 0.34, w * 0.23, 0, TAU);
    ctx.stroke();
    // folds
    ctx.strokeStyle = 'rgba(30,20,12,0.4)';
    ctx.lineWidth = 3;
    for (let k = -1; k <= 1; k++) {
      ctx.beginPath();
      ctx.moveTo(x + w * 0.5 + k * w * 0.15, y + h * 0.55);
      ctx.lineTo(x + w * 0.5 + k * w * 0.2, y + h * 0.96);
      ctx.stroke();
    }
  };
  arch(76, 70, 116, 274, '#7b3226');
  arch(W - 76 - 116, 70, 116, 274, '#4f5a36');
  arch(W * 0.5 - 86, 42, 172, 306, '#5b3c55');
  // central cross / orb above
  ctx.fillStyle = '#e6c36e';
  ctx.fillRect(W * 0.5 - 7, 68, 14, 54);
  ctx.fillRect(W * 0.5 - 24, 84, 48, 12);
  // cracks and soot
  ctx.strokeStyle = 'rgba(20,14,10,0.4)';
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 7; i++) {
    let cx = rnd() * W;
    let cy = rnd() * H;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    for (let k = 0; k < 4; k++) {
      cx += (rnd() - 0.5) * 46;
      cy += 10 + rnd() * 26;
      ctx.lineTo(cx, cy);
    }
    ctx.stroke();
  }
  for (let i = 0; i < 10; i++) {
    const cx = rnd() * W;
    const cy = rnd() * H;
    const rad = 30 + rnd() * 80;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    gr.addColorStop(0, 'rgba(20,14,9,0.22)');
    gr.addColorStop(1, 'rgba(20,14,9,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
}

// aged torn posters — text is drawn into the texture (procedural, no assets)
function makePosterDraw(kind) {
  return function (ctx, W, H) {
    const rnd = makeRng(1200 + kind.length * 53 + kind.charCodeAt(0));
    ctx.clearRect(0, 0, W, H);
    const paper = { curfew: ['#c9b58c', '#8a7654'], recruit: ['#7c3124', '#3c1b15'], market: ['#c3b389', '#7e7450'], warden: ['#3b3a33', '#181714'] }[kind] || ['#c9b58c', '#8a7654'];
    const ink = kind === 'recruit' ? '#e9d9b6' : kind === 'warden' ? '#d8c6a2' : '#2c2419';
    const accent = kind === 'warden' ? '#a7382a' : kind === 'recruit' ? '#d8b36a' : '#8c3527';
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, paper[0]);
    g.addColorStop(1, paper[1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // print grain / foxing
    for (let i = 0; i < 50; i++) {
      ctx.fillStyle = `rgba(${rnd() > 0.5 ? '40,30,20' : '240,224,190'},${0.04 + rnd() * 0.08})`;
      ctx.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 14, 1 + rnd() * 4);
    }
    ctx.textAlign = 'center';
    if (kind === 'curfew') {
      ctx.fillStyle = accent;
      ctx.font = 'bold 15px Georgia, serif';
      ctx.fillText('BY ORDER OF THE GARRISON', W / 2, 44);
      ctx.fillStyle = ink;
      ctx.font = '900 62px Impact, "Arial Narrow", sans-serif';
      ctx.fillText('CURFEW', W / 2, 114);
      ctx.fillStyle = accent;
      ctx.fillRect(28, 130, W - 56, 4);
      ctx.fillStyle = ink;
      ctx.font = 'bold 20px Georgia, serif';
      ctx.fillText('ALL CITIZENS', W / 2, 172);
      ctx.fillText('INDOORS BY DUSK', W / 2, 200);
      ctx.font = '13px Georgia, serif';
      ctx.fillStyle = 'rgba(40,32,22,0.78)';
      const lines = ['No person shall be abroad after the', 'evening bell. Lamps and shutters', 'must be closed. The Warden patrols', 'the ridge. Offenders will be held.'];
      lines.forEach((l, i) => ctx.fillText(l, W / 2, 238 + i * 20));
      // stamp
      ctx.save();
      ctx.translate(W / 2 + 28, 330);
      ctx.rotate(-0.18);
      ctx.strokeStyle = 'rgba(150,42,30,0.72)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(0, 0, 38, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = 'rgba(150,42,30,0.72)';
      ctx.font = 'bold 15px Georgia, serif';
      ctx.fillText('VELA', 0, -2);
      ctx.font = 'bold 10px Georgia, serif';
      ctx.fillText('PASS · 1944', 0, 14);
      ctx.restore();
    } else if (kind === 'recruit') {
      ctx.fillStyle = accent;
      ctx.font = 'bold 16px Georgia, serif';
      ctx.fillText('★  VELA PASS  ★', W / 2, 48);
      ctx.fillStyle = ink;
      ctx.font = '900 66px Impact, "Arial Narrow", sans-serif';
      ctx.fillText('DEFEND', W / 2, 120);
      ctx.fillText('THE RIDGE', W / 2, 184);
      ctx.fillStyle = accent;
      ctx.fillRect(34, 200, W - 68, 3);
      ctx.fillStyle = ink;
      ctx.font = 'bold 19px Georgia, serif';
      ctx.fillText('VOLUNTEERS TO THE CHURCH', W / 2, 236);
      ctx.font = '13px Georgia, serif';
      ctx.fillStyle = 'rgba(233,217,182,0.78)';
      ['Every man who can hold a rifle', 'is needed at the bell tower.', 'Report to the Warden at dusk.'].forEach((l, i) => ctx.fillText(l, W / 2, 272 + i * 20));
      ctx.fillStyle = ink;
      ctx.font = 'bold 30px Georgia, serif';
      ctx.fillText('ENLIST TODAY', W / 2, 354);
    } else if (kind === 'market') {
      ctx.fillStyle = accent;
      ctx.font = 'bold 17px Georgia, serif';
      ctx.fillText('VELA PASS · PROVISIONER', W / 2, 42);
      ctx.fillStyle = ink;
      ctx.font = '900 62px Impact, "Arial Narrow", sans-serif';
      ctx.fillText('MARKET', W / 2, 112);
      ctx.fillStyle = accent;
      ctx.fillRect(28, 128, W - 56, 4);
      ctx.fillStyle = ink;
      ctx.font = 'bold 26px Georgia, serif';
      ctx.fillText('SQUARE', W / 2, 170);
      ctx.font = '14px Georgia, serif';
      ctx.fillStyle = 'rgba(40,34,24,0.8)';
      ['Fresh produce · grain · lamp oil', 'Open dawn to the evening bell.', 'Fair prices. No credit.'].forEach((l, i) => ctx.fillText(l, W / 2, 220 + i * 21));
      // arrow
      ctx.strokeStyle = ink;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(W / 2 - 55, 316);
      ctx.lineTo(W / 2 + 40, 316);
      ctx.moveTo(W / 2 + 14, 296);
      ctx.lineTo(W / 2 + 42, 316);
      ctx.lineTo(W / 2 + 14, 336);
      ctx.stroke();
      ctx.font = 'bold 13px Georgia, serif';
      ctx.fillText('THROUGH THE ARCH', W / 2, 366);
    } else {
      ctx.fillStyle = accent;
      ctx.font = 'bold 15px Georgia, serif';
      ctx.fillText('NOTICE TO THE OCCUPIERS', W / 2, 44);
      ctx.fillStyle = ink;
      ctx.font = '900 54px Impact, "Arial Narrow", sans-serif';
      ctx.fillText('THE WARDEN', W / 2, 116);
      ctx.fillText('IS WATCHING', W / 2, 174);
      ctx.fillStyle = accent;
      ctx.fillRect(30, 192, W - 60, 5);
      ctx.fillStyle = ink;
      ctx.font = 'bold 22px Georgia, serif';
      ctx.fillText('NO LIGHT AFTER DARK', W / 2, 238);
      ctx.font = '13px Georgia, serif';
      ctx.fillStyle = 'rgba(216,198,162,0.78)';
      ['The bell tower sees every street.', 'The ridge keeps every grave.', 'Yield the square or burn with it.'].forEach((l, i) => ctx.fillText(l, W / 2, 280 + i * 21));
      ctx.fillStyle = accent;
      ctx.font = '900 46px Impact, "Arial Narrow", sans-serif';
      ctx.fillText('OBEY', W / 2, 372);
    }
    // border rule
    ctx.strokeStyle = `rgba(30,24,16,0.45)`;
    ctx.lineWidth = 3;
    ctx.strokeRect(14, 14, W - 28, H - 28);
    // fold lines + scuffs
    ctx.fillStyle = 'rgba(20,16,12,0.18)';
    ctx.fillRect(0, H * 0.5 - 2, W, 4);
    ctx.fillRect(W * 0.5 - 2, 0, 4, H);
    for (let i = 0; i < 10; i++) {
      ctx.fillStyle = `rgba(24,18,12,${0.06 + rnd() * 0.1})`;
      ctx.beginPath();
      ctx.ellipse(rnd() * W, rnd() * H, 6 + rnd() * 26, 3 + rnd() * 10, rnd() * 3, 0, TAU);
      ctx.fill();
    }
    // torn edges & holes -> transparent
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 16; i++) {
      const edge = i % 4;
      let cx = rnd() * W;
      let cy = rnd() * H;
      if (edge === 0) cy = 0;
      else if (edge === 1) cy = H;
      else if (edge === 2) cx = 0;
      else cx = W;
      ctx.beginPath();
      ctx.arc(cx, cy, 9 + rnd() * 18, 0, TAU);
      ctx.fill();
    }
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.ellipse(rnd() * W, rnd() * H, 3 + rnd() * 8, 2 + rnd() * 5, rnd() * 3, 0, TAU);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  };
}

function drawIvy(ctx, W, H) {
  const rnd = makeRng(6117);
  ctx.clearRect(0, 0, W, H);
  const greens = ['#3c4a2b', '#4c5a35', '#2f3b23', '#5a663d', '#414f2c'];
  for (let v = 0; v < 7; v++) {
    let x = W * (0.16 + rnd() * 0.68);
    let y = H;
    const lean = (rnd() - 0.5) * 1.4;
    const steps = 12 + Math.floor(rnd() * 8);
    ctx.strokeStyle = 'rgba(42,38,26,0.8)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let s = 0; s < steps; s++) {
      x += (rnd() - 0.5) * 18 + lean * 2;
      y -= H / steps;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
    // leaves along the vine
    for (let s = 0; s < steps * 3; s++) {
      const lx = x + (rnd() - 0.5) * W * 0.62;
      const ly = H * 0.08 + rnd() * H * 0.9;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(rnd() * TAU);
      ctx.fillStyle = greens[Math.floor(rnd() * greens.length)];
      ctx.globalAlpha = 0.72 + rnd() * 0.28;
      ctx.beginPath();
      ctx.ellipse(0, 0, 5 + rnd() * 8, 3 + rnd() * 5, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
  }
}

function drawSupplyMark(ctx, W, H) {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(232,220,196,0.92)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 44px Impact, "Arial Narrow", sans-serif';
  ctx.fillText('AMMO', W / 2, H * 0.36);
  ctx.font = 'bold 19px "Arial Narrow", sans-serif';
  ctx.fillText('SUPPLY · 7.62', W / 2, H * 0.58);
  ctx.strokeStyle = 'rgba(232,220,196,0.8)';
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, W - 20, H - 20);
  // stencil breaks
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillRect(0, H * 0.435, W, 4);
  ctx.fillRect(W * 0.49, 12, 4, H - 24);
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect((i * 53) % W, (i * 37) % H, 3 + (i % 5) * 2, 2);
  }
  ctx.globalCompositeOperation = 'source-over';
}

function drawGlow(ctx, W, H) {
  const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.14)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function createTextures(aniso, low) {
  const S = low ? 256 : 512;
  const T = {};
  T.cobble = makeCanvasTexture(S, S, drawCobble, { aniso });
  T.cobble.repeat.set(5, 34);
  T.plaza = T.cobble.clone();
  T.plaza.repeat.set(11, 8);
  T.plaza.needsUpdate = true;
  T.stone = makeCanvasTexture(S, S, drawStone, { aniso });
  T.stone.repeat.set(STONE_TILE, STONE_TILE);
  T.brick = makeCanvasTexture(S, S, drawBrick, { aniso });
  T.brick.repeat.set(STONE_TILE, STONE_TILE);
  T.plaster = makeCanvasTexture(S, S, drawPlaster, { aniso });
  T.plaster.repeat.set(STONE_TILE, STONE_TILE);
  T.floor = makeCanvasTexture(S, S, drawFloor, { aniso });
  T.floor.repeat.set(1, 1);
  T.floorPlane = T.floor.clone();
  T.floorPlane.repeat.set(3, 5);
  T.floorPlane.needsUpdate = true;
  T.earth = makeCanvasTexture(256, 256, drawEarth, { aniso });
  T.earth.repeat.set(40, 60);
  T.wood = makeCanvasTexture(256, 256, drawWood, { aniso });
  T.crate = makeCanvasTexture(256, 256, drawCrate, { aniso });
  T.roof = makeCanvasTexture(256, 256, drawRoof, { aniso });
  T.roof.repeat.set(3, 5);
  T.cloth = makeCanvasTexture(256, 256, drawCloth, { aniso });
  T.awningRed = makeCanvasTexture(256, 256, makeAwningDraw('#8a3a2c', '#d2bf9a', 71), { aniso });
  T.awningRed.repeat.set(2.2, 1.25);
  T.awningOlive = makeCanvasTexture(256, 256, makeAwningDraw('#6c6b3f', '#c9b98f', 72), { aniso });
  T.awningOlive.repeat.set(2.2, 1.25);
  T.water = makeCanvasTexture(256, 256, drawWater, { aniso });
  T.water.repeat.set(3, 3);
  T.altar = makeCanvasTexture(512, 384, drawAltar, { aniso, clamp: true });
  T.sky = makeCanvasTexture(1024, 512, drawSky, { aniso: 1, clamp: true });
  T.sky.wrapS = THREE.RepeatWrapping;
  T.sky.wrapT = THREE.ClampToEdgeWrapping;
  T.clock = makeCanvasTexture(512, 512, scaleDraw(drawClock, 256, 256), { aniso, clamp: true });
  T.rose = makeCanvasTexture(512, 512, scaleDraw(drawRose, 256, 256), { aniso, clamp: true });
  T.stained = makeCanvasTexture(256, 512, scaleDraw(drawStained, 128, 256), { aniso, clamp: true });
  T.tankMark = makeCanvasTexture(256, 160, drawTankMark, { aniso, clamp: true });
  T.posterCurfew = makeCanvasTexture(256, 384, makePosterDraw('curfew'), { aniso, clamp: true });
  T.posterRecruit = makeCanvasTexture(256, 384, makePosterDraw('recruit'), { aniso, clamp: true });
  T.posterMarket = makeCanvasTexture(256, 384, makePosterDraw('market'), { aniso, clamp: true });
  T.posterWarden = makeCanvasTexture(256, 384, makePosterDraw('warden'), { aniso, clamp: true });
  T.ivy = makeCanvasTexture(192, 320, drawIvy, { aniso, clamp: true });
  T.supply = makeCanvasTexture(160, 96, drawSupplyMark, { aniso, clamp: true });
  T.glow = makeCanvasTexture(64, 64, drawGlow, { srgb: false, clamp: true });
  T.smoke = makeCanvasTexture(128, 128, drawSmoke, { srgb: false, clamp: true });
  T.flame = makeCanvasTexture(128, 128, drawFlame, { clamp: true });
  T.ember = makeCanvasTexture(32, 32, drawEmber, { srgb: false, clamp: true });
  T.ash = makeCanvasTexture(32, 32, drawAsh, { srgb: false, clamp: true });
  T.beam = makeCanvasTexture(32, 256, drawBeam, { clamp: true });
  T.dirt = makeCanvasTexture(256, 256, drawDirt, { clamp: true });
  return T;
}

﻿// ---------------------------------------------------------------------------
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
// buildWorld — v0.2: five contiguous chapters on one map
//   village (z 30..70) -> market square (z 6..30) -> main street (z -27..6)
//   -> church ridge (z -54..-30) -> enterable nave / bell tower (z -80..-54)
// ============================================================================
export function buildWorld(scene, renderer, options = {}) {
  const low = !!options.lowQuality;
  const rng = makeRng(20261217);
  const aniso = Math.min(8, Math.max(1, renderer?.capabilities?.getMaxAnisotropy?.() ?? 4));
  const TEX = createTextures(aniso, low);

  const root = new THREE.Group();
  root.name = 'TRENCHLINE_WORLD';
  scene.add(root);

  // ------------------------------------------------------------------ world constants
  const LIMITS = { minX: -27, maxX: 27, minZ: -84, maxZ: 72 };
  const START = { x: 0, z: 64 };
  const ZONES = {
    market: { x: 0, z: 18, radius: 8.0 },
    ridge: { x: 0, z: -42.5, radius: 7.2 },
    tower: { x: 0, z: -66, radius: 5.8 },
  };
  const FOG = 0xcdb18b;
  scene.fog = new THREE.Fog(FOG, 26, 205);
  scene.background = new THREE.Color(FOG);

  // ------------------------------------------------------------------ sky dome (radius 300, camera far 420)
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(300, 48, 24),
    new THREE.MeshBasicMaterial({ map: TEX.sky, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: true })
  );
  sky.position.set(0, 0, -8);
  sky.renderOrder = -1000;
  sky.frustumCulled = false;
  sky.name = 'sky-dome';
  root.add(sky);

  // ------------------------------------------------------------------ sun + hemisphere
  const hemi = new THREE.HemisphereLight(0xffe8d0, 0x6a5c48, low ? 1.38 : 1.46);
  hemi.position.set(0, 40, 0);
  root.add(hemi);

  const sun = new THREE.DirectionalLight(0xffd9b2, 2.85);
  const SUN_TARGET = new THREE.Vector3(0, 0, -8);
  sun.position.copy(SUN_TARGET).addScaledVector(SUN_DIR, 140);
  sun.target.position.copy(SUN_TARGET);
  sun.castShadow = true;
  sun.shadow.mapSize.set(low ? 1024 : 2048, low ? 1024 : 2048);
  sun.shadow.camera.left = -46;
  sun.shadow.camera.right = 46;
  sun.shadow.camera.top = 48;
  sun.shadow.camera.bottom = -48;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 330;
  sun.shadow.bias = -0.0007;
  sun.shadow.normalBias = 0.07;
  sun.shadow.radius = 1.6;
  root.add(sun);
  root.add(sun.target);

  // ------------------------------------------------------------------ materials
  const clonedTex = (tex, rx, ry) => {
    const t = tex.clone();
    t.repeat.set(rx, ry);
    t.needsUpdate = true;
    return t;
  };
  const brickUnitTex = clonedTex(TEX.brick, 1.4, 1.4);
  const brickPatchTex = clonedTex(TEX.brick, 1, 1);
  const mats = {
    wall: [
      new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xd6c8ad, roughness: 0.97 }),
      new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xbeb695, roughness: 0.97 }),
      new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xc2b198, roughness: 0.97 }),
      new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xd8cfbd, roughness: 0.96 }),
    ],
    plasterWall: [
      new THREE.MeshStandardMaterial({ map: TEX.plaster, color: 0xd6c9b0, roughness: 0.97 }),
      new THREE.MeshStandardMaterial({ map: TEX.plaster, color: 0xbdb69c, roughness: 0.97 }),
      new THREE.MeshStandardMaterial({ map: TEX.plaster, color: 0xc9b69c, roughness: 0.97 }),
    ],
    innerWall: new THREE.MeshStandardMaterial({ map: TEX.plaster, color: 0x9a917f, roughness: 0.98 }),
    innerStone: new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0xaaa08c, roughness: 0.97 }),
    innerDark: new THREE.MeshStandardMaterial({ map: TEX.stone, color: 0x6f6759, roughness: 0.98 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x9c8d75, roughness: 0.94 }),
    trimDark: new THREE.MeshStandardMaterial({ color: 0x756957, roughness: 0.95 }),
    roof: new THREE.MeshStandardMaterial({ map: TEX.roof, color: 0xc6b79f, roughness: 1 }),
    slate: new THREE.MeshStandardMaterial({ map: TEX.roof, color: 0x7d7a70, roughness: 0.92, flatShading: true }),
    brick: new THREE.MeshStandardMaterial({ map: TEX.brick, color: 0xcbb9a0, roughness: 0.96 }),
    brickUnit: new THREE.MeshStandardMaterial({ map: brickUnitTex, color: 0xcbb9a0, roughness: 0.96 }),
    brickPatch: new THREE.MeshStandardMaterial({ map: brickPatchTex, color: 0xc9b79e, roughness: 0.97, side: THREE.DoubleSide }),
    wood: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0xc9b291, roughness: 0.95 }),
    woodInstance: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0xffffff, roughness: 0.95 }),
    woodDark: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0x8b7660, roughness: 0.95 }),
    woodInner: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0x9d8a70, roughness: 0.9 }),
    crate: new THREE.MeshStandardMaterial({ map: TEX.crate, color: 0xffffff, roughness: 0.94 }),
    dark: new THREE.MeshBasicMaterial({ color: 0x100d0a }),
    lit: new THREE.MeshBasicMaterial({ color: 0xe8aa5f, toneMapped: true }),
    woodDoor: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0x9d7f5e, roughness: 0.95 }),
    stained: new THREE.MeshBasicMaterial({ map: TEX.stained, toneMapped: true }),
    stainedDim: new THREE.MeshBasicMaterial({ map: TEX.stained, color: 0xcdbfa8, toneMapped: true }),
    clock: new THREE.MeshStandardMaterial({ map: TEX.clock, roughness: 0.82, emissive: 0x4a3a25, emissiveMap: TEX.clock, emissiveIntensity: 0.55 }),
    rose: new THREE.MeshStandardMaterial({ map: TEX.rose, roughness: 0.85, emissive: 0x6a4520, emissiveMap: TEX.rose, emissiveIntensity: 0.62 }),
    altar: new THREE.MeshStandardMaterial({ map: TEX.altar, roughness: 0.8, emissive: 0x2a1c0c, emissiveMap: TEX.altar, emissiveIntensity: 0.35 }),
    iron: new THREE.MeshStandardMaterial({ color: 0x2c2a27, roughness: 0.7, metalness: 0.45, flatShading: true }),
    ironRust: new THREE.MeshStandardMaterial({ color: 0x4c3b2c, roughness: 0.9, metalness: 0.3, flatShading: true }),
    tank: new THREE.MeshStandardMaterial({ color: 0x707159, roughness: 0.82, metalness: 0.32, flatShading: true }),
    tankDark: new THREE.MeshStandardMaterial({ color: 0x4b4e41, roughness: 0.85, metalness: 0.32, flatShading: true }),
    tankRust: new THREE.MeshStandardMaterial({ color: 0x7c5d42, roughness: 0.94, metalness: 0.2, flatShading: true }),
    truck: new THREE.MeshStandardMaterial({ color: 0x4f5644, roughness: 0.86, metalness: 0.25, flatShading: true }),
    truckRed: new THREE.MeshStandardMaterial({ color: 0x6f3b2b, roughness: 0.9, metalness: 0.2, flatShading: true }),
    sandbag: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }),
    sandbagPlain: new THREE.MeshStandardMaterial({ color: 0x93835f, roughness: 1, flatShading: true }),
    rock: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true }),
    brickLoose: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 }),
    cloth: new THREE.MeshStandardMaterial({ map: TEX.cloth, color: 0xffffff, roughness: 1, side: THREE.DoubleSide, vertexColors: true }),
    clothPlain: new THREE.MeshStandardMaterial({ color: 0x8a2b22, roughness: 1, side: THREE.DoubleSide }),
    bunting: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, side: THREE.DoubleSide }),
    awningRed: new THREE.MeshStandardMaterial({ map: TEX.awningRed, color: 0xf2e9d8, roughness: 0.95, side: THREE.DoubleSide }),
    awningOlive: new THREE.MeshStandardMaterial({ map: TEX.awningOlive, color: 0xf2e9d8, roughness: 0.95, side: THREE.DoubleSide }),
    canvas: new THREE.MeshStandardMaterial({ color: 0xbfb08d, roughness: 1, side: THREE.DoubleSide }),
    water: new THREE.MeshStandardMaterial({ map: TEX.water, color: 0xdfe8dc, roughness: 0.16, metalness: 0.55, emissive: 0x15231f, emissiveIntensity: 0.5 }),
    bronze: new THREE.MeshStandardMaterial({ color: 0x5b553f, roughness: 0.55, metalness: 0.6, flatShading: true }),
    marble: new THREE.MeshStandardMaterial({ color: 0xbfb6a2, roughness: 0.62, metalness: 0.05 }),
    gold: new THREE.MeshStandardMaterial({ color: 0xb48a3c, roughness: 0.45, metalness: 0.7, flatShading: true }),
    brass: new THREE.MeshStandardMaterial({ color: 0x9b7a36, roughness: 0.42, metalness: 0.72 }),
    graveStone: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96, flatShading: true }),
    wax: new THREE.MeshStandardMaterial({ color: 0xd9c9a4, roughness: 0.6, emissive: 0x5a3a18, emissiveIntensity: 0.3 }),
    candleFlame: new THREE.MeshBasicMaterial({ color: 0xffcf7a, toneMapped: true }),
    hay: new THREE.MeshStandardMaterial({ color: 0xb59a5c, roughness: 1, flatShading: true }),
    produceGreen: new THREE.MeshStandardMaterial({ color: 0x77824a, roughness: 0.9, flatShading: true }),
    produceOrange: new THREE.MeshStandardMaterial({ color: 0xb57436, roughness: 0.9, flatShading: true }),
    produceRed: new THREE.MeshStandardMaterial({ color: 0x9a4434, roughness: 0.9, flatShading: true }),
    wire: new THREE.MeshStandardMaterial({ color: 0x1d1b18, roughness: 0.9 }),
    wireThin: new THREE.MeshStandardMaterial({ color: 0x24211c, roughness: 0.9 }),
    pole: new THREE.MeshStandardMaterial({ map: TEX.wood, color: 0x9a866c, roughness: 0.95 }),
    bark: new THREE.MeshStandardMaterial({ color: 0x342d24, roughness: 1, flatShading: true }),
    cypress: new THREE.MeshStandardMaterial({ color: 0x3d4231, roughness: 1, flatShading: true }),
    rope: new THREE.MeshStandardMaterial({ color: 0x77664c, roughness: 1 }),
    mark: new THREE.MeshStandardMaterial({ map: TEX.tankMark, transparent: true, alphaTest: 0.08, roughness: 0.9, color: 0xd9d0ba, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    supplyMark: new THREE.MeshBasicMaterial({ map: TEX.supply, transparent: true, alphaTest: 0.05, depthWrite: false, color: 0xe6dcc4, toneMapped: true }),
    dirt: new THREE.MeshStandardMaterial({ map: TEX.dirt, transparent: true, depthWrite: false, roughness: 1, color: 0x8a7860, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
    glow: new THREE.MeshBasicMaterial({ color: 0xffa040, toneMapped: false }),
    embersBed: new THREE.MeshBasicMaterial({ color: 0xff7a24, toneMapped: true }),
    ivy: new THREE.MeshStandardMaterial({ map: TEX.ivy, transparent: true, alphaTest: 0.25, roughness: 1, side: THREE.DoubleSide, color: 0xc7c6a8 }),
    farWall: new THREE.MeshStandardMaterial({ color: 0x7b7160, roughness: 1 }),
    farRoof: new THREE.MeshStandardMaterial({ color: 0x4d473d, roughness: 1 }),
    farDark: new THREE.MeshStandardMaterial({ color: 0x5c5446, roughness: 1 }),
  };
  const posterMats = {};
  for (const [key, tex] of [['curfew', TEX.posterCurfew], ['recruit', TEX.posterRecruit], ['market', TEX.posterMarket], ['warden', TEX.posterWarden]]) {
    posterMats[key] = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  }

  // ------------------------------------------------------------------ colliders
  const colliders = [];
  // Elevated / overhead AABBs that block bullets & LOS but must NOT block walking
  // (the player collision routine in main.js is 2D XZ and ignores Y).
  const rayOnly = [];
  function addRayAabb(minX, maxX, minY, maxY, minZ, maxZ, tag) {
    rayOnly.push({ minX, maxX, minY, maxY, minZ, maxZ, tag });
  }
  function addAabb(minX, maxX, minY, maxY, minZ, maxZ, tag) {
    colliders.push({ minX, maxX, minY, maxY, minZ, maxZ, tag });
  }
  function addAabbC(cx, cz, hx, hz, y0, y1, tag) {
    addAabb(cx - hx, cx + hx, y0, y1, cz - hz, cz + hz, tag);
  }

  // ------------------------------------------------------------------ helpers
  const castShadows = !low;
  function stoneBox(w, h, d, mat, x, y, z, parent = root, cast = true, receive = true) {
    const geo = tileBoxUV(new THREE.BoxGeometry(w, h, d), w, h, d, STONE_TILE);
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = receive;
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
  const addStoneBox = stoneBox;
  function addCyl(rt, rb, h, seg, mat, x, y, z, parent = root, cast = true) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
    m.position.set(x, y, z);
    m.castShadow = cast;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  const inst = {
    archDark: [], archLit: [], archWood: [], churchGlass: [],
    frameBox: [], frameArc: [], mullion: [], boards: [], shutters: [],
    sandbags: [], rocks: [], bricks: [], beams: [], crates: [], ironBars: [],
    poleBodies: [], poleArms: [], insulators: [],
    chimneys: [], chimneyCaps: [], graves: [], graveCrosses: [], pews: [],
    bunting: [], pipes: [], produce: [], hay: [], hayBales: [], patches: [],
    fenceBars: [], fencePosts: [], candleSticks: [], candleFlames: [],
  };
  function pushInst(list, matrix, color) {
    list.push({ m: matrix, c: color === undefined ? null : new THREE.Color(color) });
  }
  const archGeo = makeArchGeometry();

  // ------------------------------------------------------------------ ground
  {
    const g = new THREE.Mesh(
      new THREE.PlaneGeometry(460, 460, 1, 1),
      new THREE.MeshStandardMaterial({ map: TEX.earth, color: 0x9a8c78, roughness: 1 })
    );
    g.rotation.x = -Math.PI / 2;
    g.position.set(0, -0.07, -6);
    g.receiveShadow = true;
    g.name = 'ground-far';
    root.add(g);
  }
  function addPaving(w, d, x, z, tex, rx, ry, color = 0xd8c8b0, y = 0.0, rough = 0.9, bump = 0.55, name = 'paving') {
    const t = clonedTex(tex, rx, ry);
    const mat = new THREE.MeshStandardMaterial({ map: t, color, roughness: rough, metalness: 0, bumpMap: t, bumpScale: bump });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d, 1, 1), mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y, z);
    m.receiveShadow = true;
    m.name = name;
    root.add(m);
    return m;
  }
  // village street + connector
  addPaving(13.6, 39.8, 0, 50.1, TEX.cobble, 4.4, 13.0, 0xd6c6ae, 0.0, 0.9, 0.55, 'village-street');
  // market plaza
  addPaving(34.0, 24.0, 0, 18.0, TEX.plaza, 11, 8, 0xd9c9b2, 0.0, 0.9, 0.5, 'market-plaza');
  // side alleys (market west / east)
  addPaving(4.9, 6.3, -19.55, 15.0, TEX.cobble, 1.7, 2.1, 0xcbbba2, 0.002, 0.92, 0.5, 'alley-market-west');
  addPaving(4.9, 6.3, 19.55, 21.5, TEX.cobble, 1.7, 2.1, 0xcbbba2, 0.002, 0.92, 0.5, 'alley-market-east');
  // street + connector to ridge
  addPaving(14.0, 33.0, 0, -10.5, TEX.cobble, 4.6, 10.8, 0xd6c6ae, 0.0, 0.9, 0.55, 'main-street');
  addPaving(14.0, 3.2, 0, -28.6, TEX.cobble, 4.6, 1.1, 0xd0c0a8, 0.002, 0.92, 0.5, 'ridge-connector');
  addPaving(4.9, 5.9, -9.5, -11.2, TEX.cobble, 1.7, 1.95, 0xcbbba2, 0.002, 0.92, 0.5, 'alley-street');
  // ridge churchyard: dirt/grass base + paved approach
  {
    const t = clonedTex(TEX.earth, 7, 7);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), new THREE.MeshStandardMaterial({ map: t, color: 0x9d927a, roughness: 1 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(0, 0.001, -42.1);
    m.receiveShadow = true;
    m.name = 'ridge-ground';
    root.add(m);
    const t2 = clonedTex(TEX.earth, 3, 3);
    const g1 = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 22), new THREE.MeshStandardMaterial({ map: t2, color: 0x7e8262, roughness: 1 }));
    g1.rotation.x = -Math.PI / 2;
    g1.position.set(-8.6, 0.004, -44.0);
    g1.receiveShadow = true;
    root.add(g1);
    const g2 = g1.clone();
    g2.position.set(8.6, 0.004, -41.6);
    g2.scale.set(1, 0.82, 1);
    root.add(g2);
    // paved central approach to the church door
    addPaving(7.2, 23.6, 0, -42.2, TEX.cobble, 2.4, 7.8, 0xcfc0a8, 0.008, 0.92, 0.45, 'ridge-path');
    // side strips beside the church (east lane to side door + west dead-end)
    addPaving(3.2, 3.8, 10.4, -56.0, TEX.cobble, 1.1, 1.3, 0xc6b69e, 0.003, 0.92, 0.45, 'east-side-lane');
    addPaving(3.2, 3.8, -10.4, -56.0, TEX.cobble, 1.1, 1.3, 0xb6a78f, 0.003, 0.92, 0.45, 'west-side-lane');
  }
  // village yards (dirt)
  for (const [yx, yz, yw, yd, yc] of [[8.2, 45.5, 2.8, 3.8, 0x8b8168], [-8.2, 53.5, 2.8, 3.8, 0x8b8168]]) {
    const t = clonedTex(TEX.earth, 1.4, 1.8);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(yw, yd), new THREE.MeshStandardMaterial({ map: t, color: yc, roughness: 1 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(yx, 0.003, yz);
    m.receiveShadow = true;
    root.add(m);
  }

  // dirt decals for grime / puddles decals along the route
  const dirtGeo = new THREE.PlaneGeometry(1, 1);
  for (let i = 0; i < 22; i++) {
    const m = new THREE.Mesh(dirtGeo, mats.dirt);
    const s = 2.4 + rng() * 3.6;
    m.scale.set(s, s * (0.55 + rng() * 0.35), 1);
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = rng() * TAU;
    m.position.set((rng() - 0.5) * (i % 3 === 0 ? 26 : 11), 0.015 + (i % 5) * 0.0008, 68 - rng() * 140);
    m.renderOrder = 1;
    root.add(m);
  }

  // kerbs along village and street
  for (const [s, z0, z1, xEdge] of [[-1, 31.0, 69.6, 6.56], [1, 31.0, 69.6, 6.56], [-1, -26.6, 5.6, 6.78], [1, -26.6, 5.6, 6.78]]) {
    if ((s < 0 && (z0 + z1) > 40) && false) continue;
    const len = z1 - z0;
    const c = stoneBox(0.36, 0.09, len, mats.trimDark, s * xEdge, 0.045, (z0 + z1) / 2, root, false, true);
    c.name = 'kerb';
  }

  // ------------------------------------------------------------------ facades: shared opening helpers
  // (x,z) = point on the wall plane, `yaw` = outward direction of the opening:
  //   0 -> +Z, PI -> -Z, +PI/2 -> +X, -PI/2 -> -X
  function addFaceOpening(x, baseY, w, z, yaw, opts = {}) {
    const nx = Math.sin(yaw);
    const nz = Math.cos(yaw);
    const tx = Math.cos(yaw);
    const tz = -Math.sin(yaw);
    const kind = opts.kind || 'dark';
    const list = kind === 'lit' ? inst.archLit : kind === 'wood' ? inst.archWood : kind === 'stained' ? inst.churchGlass : inst.archDark;
    pushInst(list, M(x + nx * 0.03, baseY, z + nz * 0.03, 0, yaw, 0, w, w, 1));
    if (opts.frame !== false) {
      const half = w * 0.5 + 0.09;
      const jh = w * 1.5;
      for (const s of [-1, 1]) pushInst(inst.frameBox, M(x + nx * 0.07 + tx * s * half, baseY + jh * 0.5, z + nz * 0.07 + tz * s * half, 0, yaw, 0, 0.18, jh, 0.24));
      const sArc = half / 0.62;
      pushInst(inst.frameArc, M(x + nx * 0.07, baseY + jh, z + nz * 0.07, 0, yaw, 0, sArc, sArc, sArc));
      if (opts.sill !== false) pushInst(inst.frameBox, M(x + nx * 0.13, baseY - 0.065, z + nz * 0.13, 0, yaw, 0, w + 0.52, 0.15, 0.36));
    }
    if (opts.mullion) {
      pushInst(inst.mullion, M(x + nx * 0.11, baseY + w * 0.75, z + nz * 0.11, 0, yaw, 0, 0.07, w * 1.5 - 0.05, 0.1));
      pushInst(inst.mullion, M(x + nx * 0.11, baseY + w * 1.05, z + nz * 0.11, 0, yaw, 0, w - 0.08, 0.07, 0.1));
    }
    if (opts.boards) {
      for (let i = 0; i < opts.boards; i++) {
        const tilt = (i === 0 ? 1 : -0.8) * (0.22 + rng() * 0.26);
        const yy = baseY + w * (0.55 + i * 0.62) + (rng() - 0.5) * 0.18;
        const off = (rng() - 0.5) * 0.2;
        pushInst(inst.boards, M(x + nx * 0.14 + tx * off, yy, z + nz * 0.14 + tz * off, 0, yaw, tilt, w + 0.6, 0.2, 0.08), [0xcdb18c, 0xb99a74, 0x9d8668, 0xd8c09e][Math.floor(rng() * 4)]);
      }
    }
    if (opts.louvers) {
      for (let i = 0; i < opts.louvers; i++) pushInst(inst.mullion, M(x + nx * 0.06, baseY + 0.32 + i * 0.4, z + nz * 0.06, 0.4, yaw, 0, w - 0.18, 0.09, 0.16));
    }
    if (opts.ironBars) {
      for (let i = 0; i < opts.ironBars; i++) {
        const u = -w * 0.42 + (i / Math.max(1, opts.ironBars - 1)) * w * 0.84;
        pushInst(inst.ironBars, M(x + nx * 0.1 + tx * u, baseY + w * 0.8, z + nz * 0.1 + tz * u, 0, yaw, 0, 0.045, w * 1.5, 0.045));
      }
    }
    if (opts.shutters) {
      for (const s of [-1, 1]) {
        const off = s * (w * 0.5 + 0.38);
        pushInst(inst.shutters, M(x + nx * 0.1 + tx * off, baseY + w * 0.5, z + nz * 0.1 + tz * off, 0, yaw + s * 0.3, 0, 0.34, w * 0.9, 0.08), s > 0 ? 0x8f7f69 : 0x9d8c72);
      }
    }
    if (opts.windowBox) {
      // little flower box under the sill (produce as flowers)
      const col = [0xb05a3e, 0xc09a4e, 0x7f8a52][Math.floor(rng() * 3)];
      pushInst(inst.frameBox, M(x + nx * 0.24, baseY - 0.24, z + nz * 0.24, 0, yaw, 0, w + 0.3, 0.2, 0.24));
      for (let i = 0; i < 1; i++) pushInst(inst.hay, M(x + nx * 0.24, baseY - 0.12, z + nz * 0.24, 0, yaw, 0, w * 0.62, 0.22, 0.2), col);
    }
  }

  // ------------------------------------------------------------------ roofs for side rows
  function addRoofSide(side, frontX, zHigh, zLow, eaveY, depth, mode) {
    const zc = (zHigh + zLow) * 0.5;
    const roofLen = Math.max(2, zHigh - zLow - 0.3);
    const xOuter = side * (frontX + 0.02);
    const xRidge = side * (frontX + depth * 0.56);
    const xFar = side * (frontX + depth + 0.05);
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
  }

  // broken / gabled top profile for a facade, returned as stepped skyline points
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
        [0, h * 0.97], [L * 0.2, h * 0.93], [L * 0.32, h * 0.74], [L * 0.42, h * 0.86],
        [L * 0.58, h * 0.66], [L * 0.73, h * 0.84], [L * 0.87, h * 0.93], [L, h * 0.84],
      ];
    } else {
      ctrl = [
        [0, h * 0.97], [L * 0.22, h * (0.92 + r() * 0.1)], [L * 0.45, h * (0.83 + r() * 0.13)],
        [L * 0.68, h * (0.9 + r() * 0.1)], [L * 0.84, h * (0.78 + r() * 0.18)], [L, h * 0.9],
      ];
    }
    const jctrl = ctrl.map(([u, y], i) => [u, i === 0 || i === ctrl.length - 1 ? y : y + (r() - 0.5) * 0.42]);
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
  function topHeightAt(top, u) {
    if (u <= top[0][0]) return top[0][1];
    for (let i = 1; i < top.length; i++) if (u <= top[i][0]) return top[i - 1][1];
    return top[top.length - 1][1];
  }
  function minTopHeight(top, u, halfSpan) {
    let m = Infinity;
    for (let k = -2; k <= 2; k++) m = Math.min(m, topHeightAt(top, u + (k / 2) * halfSpan));
    return m;
  }

  // ------------------------------------------------------------------ side-row house builder
  const beamCols = [0xc7ad88, 0xb29772, 0x9f8565, 0xd3b991, 0xa98f6d];
  function addRow(side, frontX, zHigh, zLow, opt = {}) {
    const total = zHigh - zLow;
    const n = Math.max(1, Math.round(total / (opt.avg || 7.3)));
    const ws = [];
    let acc = 0;
    for (let i = 0; i < n; i++) {
      const w = (total / n) * (0.82 + rng() * 0.36);
      ws.push(w);
      acc += w;
    }
    let cursor = zHigh;
    for (let i = 0; i < n; i++) {
      let w = i === n - 1 ? cursor - zLow : (ws[i] / acc) * total;
      let z2 = cursor - w;
      addHouse(side, frontX, cursor, z2, opt);
      cursor = z2;
    }
  }

  function addHouse(side, frontX, zHigh, zLow, opt = {}) {
    const L = zHigh - zLow;
    const h = opt.h ?? (opt.hBase ?? 7.5) + rng() * (opt.hVar ?? 2.7);
    const roll = rng();
    const kind = opt.kind ?? (roll < 0.22 ? 'gable' : roll < 0.44 ? 'broken' : 'flat');
    const depth = opt.depth ?? (5.8 + rng() * 1.7);
    const recess = 0.02 + rng() * 0.14;
    const wallX = frontX + recess;
    const sx = side * wallX;
    const zAt = (u) => (side > 0 ? zHigh - u * L : zLow + u * L);
    const top = makeTopProfile(L, h, kind, rng);

    // 1) extruded stone / plaster facade with broken skyline
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    for (const [u, y] of top) shape.lineTo(u, y);
    shape.lineTo(L, 0);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, steps: 1, curveSegments: 1 });
    const usePlaster = opt.plaster ?? rng() < 0.34;
    const mat = usePlaster ? mats.plasterWall[Math.floor(rng() * mats.plasterWall.length)] : mats.wall[Math.floor(rng() * mats.wall.length)];
    const wall = new THREE.Mesh(geo, mat);
    wall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
    wall.position.set(side * wallX, 0, side > 0 ? zHigh : zLow);
    wall.castShadow = true;
    wall.receiveShadow = true;
    wall.name = side > 0 ? 'house-right' : 'house-left';
    root.add(wall);

    addAabb(side > 0 ? frontX - 0.04 : -frontX - depth, side > 0 ? frontX + depth : -frontX + 0.04, 0, h + (kind === 'gable' ? 2.4 : 0.8), zLow, zHigh, side > 0 ? 'house-right' : 'house-left');

    const zc = (zHigh + zLow) * 0.5;
    const yaw = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    const nx = Math.sin(yaw);
    // plinth + occasional string course
    pushInst(inst.frameBox, M(side * (wallX - 0.07), 0.36, zc, 0, 0, 0, 0.3, 0.72, L - 0.12));
    if (rng() < 0.64) pushInst(inst.frameBox, M(side * (wallX - 0.05), 4.34, zc, 0, 0, 0, 0.22, 0.2, L - 0.2));
    // protruding broken timbers anchored under the real parapet
    const uBeam = 0.16 + rng() * 0.68;
    const beamY = Math.max(2.4, minTopHeight(top, uBeam * L, 0.36) - 0.38);
    pushInst(inst.beams, M(side * (wallX - 0.5), beamY, zAt(uBeam), 0, 0, (rng() - 0.5) * 0.16, 1.15, 0.16, 0.2), beamCols[Math.floor(rng() * beamCols.length)]);
    if (rng() < 0.72) {
      const uBeam2 = 0.14 + rng() * 0.72;
      const beamY2 = Math.max(2.2, minTopHeight(top, uBeam2 * L, 0.28) - 0.32);
      pushInst(inst.beams, M(side * (wallX - 0.38), beamY2, zAt(uBeam2), 0, 0, 0, 0.85, 0.15, 0.18), beamCols[Math.floor(rng() * beamCols.length)]);
    }

    // 2) roof + chimney
    const roofMode = kind === 'gable' ? (rng() < 0.9 ? true : 'half') : kind === 'broken' ? (rng() < 0.35 ? 'half' : false) : rng() < 0.86 ? true : 'half';
    if (roofMode) addRoofSide(side, wallX, zHigh, zLow, h - 0.3, depth, roofMode);
    if (roofMode && rng() < 0.7) {
      const cz = zAt(0.22 + rng() * 0.56);
      const cx = side * (wallX + depth * (0.3 + rng() * 0.26));
      const ch = 1.5 + rng() * 0.8;
      pushInst(inst.chimneys, M(cx, h + 1.55 + ch * 0.5, cz, 0, 0, 0, 0.62, ch, 0.62));
      pushInst(inst.chimneyCaps, M(cx, h + 1.55 + ch + 0.08, cz, 0, 0, 0, 0.8, 0.16, 0.8));
    }

    // 3) balcony
    let balconyZ = null;
    if (!opt.noBalcony && kind !== 'broken' && L > 6.6 && rng() < 0.3) {
      const u = 0.32 + rng() * 0.36;
      balconyZ = zAt(u);
      addBalcony(side, wallX, balconyZ, 4.25 + rng() * 0.55, 2.5 + rng() * 0.35);
    }

    // 4) door
    const doorZ = opt.noDoor ? null : zAt(opt.doorU ?? (rng() < 0.5 ? 0.2 : 0.8));
    if (doorZ != null) {
      const woodDoor = rng() < 0.46;
      const litDoor = !woodDoor && rng() < 0.14;
      addFaceOpening(side * wallX, 0.04, 1.45, doorZ, yaw, { kind: woodDoor ? 'wood' : litDoor ? 'lit' : 'dark', mullion: false, sill: false });
      const step = stoneBox(1.6, 0.14, 0.55, mats.trim, side * (wallX - 0.2), 0.07, doorZ, root, false, true);
      step.name = 'doorstep';
    }

    // 5) windows: ground row + upper row
    const cols = Math.max(2, Math.round(L / 3.05));
    const rows = [];
    if (kind !== 'broken' || rng() < 0.4) rows.push(clamp(h * 0.62, 5.0, 6.2));
    rows.push(1.86);
    for (const baseY of rows) {
      const upper = baseY > 3;
      for (let i = 0; i < cols; i++) {
        const u = ((i + 0.5) / cols) * L + (rng() - 0.5) * 0.35;
        const z = zAt(clamp(u / L, 0.07, 0.93));
        if (balconyZ != null && Math.abs(z - balconyZ) < 1.8) continue;
        if (doorZ != null && Math.abs(z - doorZ) < 1.55) continue;
        const w = upper ? 1.0 + rng() * 0.12 : 1.02 + rng() * 0.12;
        const lit = rng() < 0.14;
        const boards = !lit && rng() < 0.33 ? (rng() < 0.55 ? 1 : 2) : 0;
        addFaceOpening(side * wallX, baseY, w, z, yaw, {
          kind: lit ? 'lit' : 'dark', mullion: true, boards,
          shutters: !lit && !boards && rng() < 0.3,
          windowBox: !lit && !boards && rng() < 0.12,
          ironBars: rng() < 0.07 ? 4 : 0,
        });
      }
    }
    // gable attic window
    if (kind === 'gable' && rng() < 0.72) {
      const z = zAt(0.5);
      if (balconyZ == null || Math.abs(z - balconyZ) > 1.8) addFaceOpening(side * wallX, h + 0.48, 0.56, z + (rng() - 0.5) * 0.4, yaw, { kind: rng() < 0.18 ? 'lit' : 'dark', mullion: true });
    }

    // 6) exposed brick patch here and there
    if (rng() < 0.55) {
      const edge = rng() < 0.5 ? 0.045 : 0.955;
      const u = edge * L + (rng() - 0.5) * 0.3;
      const z = zAt(clamp(u / L, 0.02, 0.98));
      const py = 2.3 + rng() * 2.2;
      pushInst(inst.patches, M(side * (wallX - 0.025), py, z, 0, yaw, (rng() - 0.5) * 0.2, 0.9 + rng() * 0.8, 0.7 + rng() * 1.0, 1));
    }
  }

  // balconies (side-facing)
  function addBalcony(side, wallX, z, y, width) {
    const bx = side * (wallX - 0.56);
    stoneBox(1.16, 0.18, width, mats.trim, bx, y, z, root);
    const yaw = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    for (const s of [-1, 1]) {
      pushInst(inst.beams, M(side * (wallX - 0.5), y - 0.44, z + s * (width * 0.5 - 0.32), 0, 0, side * 0.72, 1.3, 0.13, 0.15), 0xa08a6c);
    }
    const railX = side * (wallX - 1.08);
    pushInst(inst.ironBars, M(railX, y + 0.95, z, 0, 0, 0, 0.075, 0.075, width));
    for (const s of [-1, 1]) {
      pushInst(inst.ironBars, M(railX, y + 0.52, z + s * (width * 0.5 - 0.06), 0, 0, 0, 0.075, 0.96, 0.075));
      pushInst(inst.ironBars, M(side * (wallX - 0.56), y + 0.95, z + s * (width * 0.5 - 0.04), 0, 0, 0, 1.08, 0.07, 0.07));
      pushInst(inst.ironBars, M(side * (wallX - 0.56), y + 0.52, z + s * (width * 0.5 - 0.04), 0, 0, 0, 1.08, 0.06, 0.06));
    }
    const n = Math.max(4, Math.round(width / 0.44));
    for (let i = 0; i <= n; i++) {
      const zz = z - width * 0.5 + 0.12 + (i / n) * (width - 0.24);
      pushInst(inst.ironBars, M(railX, y + 0.52, zz, 0, 0, 0, 0.05, 0.84, 0.05));
    }
    addFaceOpening(side * wallX, y + 0.1, 1.08, z, yaw, { kind: rng() < 0.55 ? 'lit' : 'dark', mullion: true, sill: false });
  }

  // ------------------------------------------------------------------ cross-facing buildings (market ends, north village blockade)
  function addCrossHouse(cx, zFront, width, depth, h, facing, opt = {}) {
    const z0 = facing > 0 ? zFront - depth : zFront;
    const z1 = facing > 0 ? zFront : zFront + depth;
    const zc = (z0 + z1) / 2;
    const usePlaster = rng() < 0.35;
    const mat = usePlaster ? mats.plasterWall[Math.floor(rng() * 3)] : mats.wall[Math.floor(rng() * 3)];
    stoneBox(width, h, depth, mat, cx, h / 2, zc);
    // shattered parapet blocks along the top
    for (let i = 0; i < 3 + Math.floor(rng() * 3); i++) {
      const w = width * (0.14 + rng() * 0.22);
      const hh = 0.5 + rng() * 1.3;
      const px = cx - width * 0.5 + w * 0.5 + rng() * Math.max(0.1, width - w);
      stoneBox(w, hh, 0.6 + rng() * depth * 0.35, mat, px, h + hh / 2, zc + (rng() - 0.5) * depth * 0.3);
    }
    // pitched roof
    const rise = 2.2;
    const eaveY = h - 0.25;
    const zRidge = zc;
    const zEaveFront = zFront;
    const zEaveBack = facing > 0 ? z0 - 0.05 : z1 + 0.05;
    for (const [zA, zB] of [[zEaveFront, zRidge], [zEaveBack, zRidge]]) {
      const dz = zB - zA;
      if (Math.abs(dz) < 0.4) continue;
      const len = Math.hypot(dz, rise);
      const m = new THREE.Mesh(new THREE.BoxGeometry(width - 0.4, 0.22, len), mats.roof);
      m.position.set(cx, eaveY + rise * 0.5, (zA + zB) * 0.5);
      m.rotation.x = -Math.atan2(rise, Math.abs(dz)) * Math.sign(dz);
      m.castShadow = true;
      m.receiveShadow = true;
      root.add(m);
    }
    const yaw = facing > 0 ? 0 : Math.PI;
    const zFace = zFront;
    // windows + door on the street-facing facade
    const cols = Math.max(2, Math.round(width / 3.0));
    const doorCol = rng() < 0.5 ? 0 : cols - 1;
    const doorX = cx - width / 2 + (doorCol + 0.5) * (width / cols);
    for (let i = 0; i < cols; i++) {
      const x = cx - width / 2 + ((i + 0.5) / cols) * width + (rng() - 0.5) * 0.3;
      if (i === doorCol) {
        addFaceOpening(x, 0.04, 1.42, zFace, yaw, { kind: rng() < 0.5 ? 'wood' : 'dark', mullion: false, sill: false });
        continue;
      }
      for (const [by, up] of [[1.86, false], [clamp(h * 0.62, 5.0, 6.0), true]]) {
        if (up && h < 7.8) continue;
        const w = up ? 1.02 + rng() * 0.1 : 1.04 + rng() * 0.1;
        const lit = rng() < 0.14;
        const boards = !lit && rng() < 0.3 ? (rng() < 0.5 ? 1 : 2) : 0;
        addFaceOpening(x + (up ? (rng() - 0.5) * 0.4 : 0), by, w, zFace, yaw, { kind: lit ? 'lit' : 'dark', mullion: true, boards, shutters: !lit && !boards && rng() < 0.28 });
      }
    }
    // a step at the door
    const st = stoneBox(1.6, 0.14, 0.55, mats.trim, doorX, 0.07, zFront + facing * 0.28, root, false, true);
    st.name = 'doorstep';
    addAabb(cx - width / 2, cx + width / 2, 0, h + 1.2, Math.min(z0, z1), Math.max(z0, z1), 'house-cross');
    return doorX;
  }

  // ================================================================== building rows
  // ---- village (x = ±6.8), with a small yard alcove on each side
  addRow(-1, 6.8, 51.6, 30.0, { avg: 7.0, hBase: 7.4, hVar: 2.8 });
  addRow(-1, 6.8, 70.0, 55.4, { avg: 7.2, hBase: 7.6, hVar: 2.6 });
  addRow(1, 6.8, 43.6, 30.0, { avg: 6.6, hBase: 7.5, hVar: 2.6 });
  addRow(1, 6.8, 70.0, 47.4, { avg: 7.4, hBase: 7.6, hVar: 2.8 });
  // north blockade behind the start (ruined houses facing south at z = 70)
  addCrossHouse(-9.3, 70.0, 9.2, 5.4, 8.9, -1);
  addCrossHouse(0.2, 70.0, 9.0, 5.8, 10.3, -1);
  addCrossHouse(9.5, 70.0, 9.0, 5.4, 8.6, -1);

  // ---- market perimeter (x = ±17.0) with west / east alley pockets
  addRow(-1, 17.0, 12.0, 6.0, { avg: 6.2, hBase: 7.6, hVar: 2.4, depth: 5.4 });
  addRow(-1, 17.0, 30.0, 18.0, { avg: 6.3, hBase: 7.8, hVar: 2.4, depth: 5.4 });
  addRow(1, 17.0, 18.5, 6.0, { avg: 6.4, hBase: 7.6, hVar: 2.4, depth: 5.4 });
  addRow(1, 17.0, 30.0, 24.5, { avg: 6.2, hBase: 7.9, hVar: 2.3, depth: 5.4 });
  // market north / south corner houses
  addCrossHouse(-15.35, 30.0, 4.3, 5.6, 8.7, -1);
  addCrossHouse(15.35, 30.0, 4.3, 5.6, 9.2, -1);
  addCrossHouse(-15.35, 6.0, 4.3, 5.8, 8.4, 1);
  addCrossHouse(15.35, 6.0, 4.3, 5.8, 8.9, 1);

  // ---- main street rows (x = ±7.0); west side opens into the street alley
  addRow(-1, 7.0, 6.0, -8.4, { avg: 7.2, hBase: 7.4, hVar: 2.8, depth: 6.2 });
  addRow(-1, 7.0, -14.0, -27.0, { avg: 7.0, hBase: 7.6, hVar: 2.6, depth: 6.2 });
  addRow(1, 7.0, 6.0, -27.0, { avg: 7.0, hBase: 7.4, hVar: 2.8, depth: 6.2 });

  // ---- alley end walls (supply caches live in front of them)
  function addAlleyEnd(x, z0, z1, h, door) {
    const zc = (z0 + z1) / 2;
    const len = z1 - z0;
    const wall = stoneBox(0.6, h, len, mats.wall[2], x, h / 2, zc);
    addStoneBoxCopyCap(x, h, zc, len, 0.72, 0.26);
    addAabb(x - 0.36, x + 0.36, 0, h + 0.3, z0, z1, 'alley-wall');
    if (door) {
      // old plank gate recessed in the wall
      const gx = x + (x < 0 ? 0.34 : -0.34);
      const gd = Math.min(1.8, len - 1.6);
      addBox(0.12, 2.35, gd, mats.wood, gx, 1.18, zc + 0.35, root, false, false);
      addBox(0.16, 0.2, gd + 0.12, mats.trim, gx, 2.4, zc + 0.35, root, false, false);
      for (let k = 0; k < 2; k++) addBox(0.07, 0.12, gd - 0.06, mats.iron, gx + (x < 0 ? 0.08 : -0.08), 0.62 + k * 1.15, zc + 0.35, root, false, false);
      addBox(0.1, 2.2, 0.12, mats.woodDark, gx + (x < 0 ? 0.02 : -0.02), 1.1, zc - 0.62, root, false, false);
    }
    return wall;
  }
  function addStoneBoxCopyCap(x, h, zc, len, w, t) {
    addBox(w, t, len + 0.2, mats.trim, x, h + t / 2, zc, root, true, true);
    const n = Math.max(2, Math.round(len / 2.2));
    for (let i = 0; i <= n; i++) {
      const zz = zc - len / 2 + (i / n) * len;
      addBox(0.78, 0.34 + (i % 2) * 0.2, 0.78, mats.trim, x, h + 0.25 + (i % 2) * 0.1, zz, root, true, true);
    }
  }
  addAlleyEnd(-22.28, 11.4, 18.6, 4.4, true);   // market west alley end
  addAlleyEnd(22.28, 17.9, 25.1, 4.4, true);    // market east alley end
  addAlleyEnd(-12.28, -14.4, -8.0, 3.9, true);  // street alley end

  // ---- ruined rampart blocks between the street and the church ridge
  function addRuinBlock(x0, x1, h) {
    const w = x1 - x0;
    const segs = 5;
    const sw = w / segs;
    for (let i = 0; i < segs; i++) {
      const hh = h * (0.52 + rng() * 0.42);
      stoneBox(sw - 0.06, hh, 2.4, mats.wall[(i + 1) % 3], x0 + sw * (i + 0.5), hh / 2, -29.55);
      // jagged parapet stones
      if (i % 2 === 0) stoneBox(sw * 0.42, 0.45 + rng() * 0.4, 0.8, mats.wall[2], x0 + sw * (i + 0.35), hh + 0.3, -29.9);
      // exposed beam end
      if (i === 1 || i === 3) pushInst(inst.beams, M(x0 + sw * (i + 0.5), hh - 0.4, -28.3, 0, 0, (rng() - 0.5) * 0.2, 0.9, 0.16, 0.24), beamCols[i % beamCols.length]);
    }
    // broken gate pier at the street edge
    stoneBox(0.9, h * 1.25, 2.5, mats.wall[3], x0 + (x0 < 0 ? -0.05 : 0.05), h * 0.625, -29.55);
    addBox(1.15, 0.32, 2.75, mats.trim, x0 + (x0 < 0 ? -0.05 : 0.05), h * 1.25 + 0.16, -29.55, root, true, true);
    addAabb(Math.min(x0, x1), Math.max(x0, x1), 0, h * 1.25 + 0.3, -30.78, -27.0, 'ruin-wall');
  }
  addRuinBlock(7.0, 13.0, 3.1);
  addRuinBlock(-13.0, -7.0, 2.9);

  // ------------------------------------------------------------------ wall dressing helpers (posters / ivy / patches)
  function addPoster(kind, w, h, x, y, z, yaw, tilt = 0) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), posterMats[kind]);
    m.position.set(x, y, z);
    m.rotation.order = 'YXZ';
    m.rotation.y = yaw;
    m.rotation.z = tilt;
    m.renderOrder = 2;
    m.name = 'poster';
    root.add(m);
    return m;
  }
  function addIvy(x, y, z, w, h, yaw, flip = 1) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w * flip, h), mats.ivy);
    m.position.set(x, y, z);
    m.rotation.y = yaw;
    root.add(m);
    return m;
  }
  function addWallPatch(x, y, z, yaw, w, h) {
    pushInst(inst.patches, M(x, y, z, 0, yaw, 0, w, h, 1));
  }

  // ================================================================== church (enterable nave + bell tower)
  const CH = { x0: -8.8, x1: 8.8, zFront: -54.0, zBack: -80.8, eaveY: 11.6, peakY: 16.2, doorHalf: 2.2, doorTop: 6.0, sideZ0: -57.6, sideZ1: -55.6 };
  {
    const w3 = mats.wall[3];
    // ---- exterior wall shells
    stoneBox(0.8, 11.6, 26.8, w3, -8.4, 5.8, -67.4);          // west wall (z -80.8..-54.0)
    stoneBox(0.8, 11.6, 23.2, w3, 8.4, 5.8, -69.2);           // east wall south of side door (z -80.8..-57.6)
    stoneBox(0.8, 11.6, 1.6, w3, 8.4, 5.8, -54.8);            // east wall north of side door (z -55.6..-54.0)
    stoneBox(0.8, 8.0, 2.0, w3, 8.4, 7.6, -56.6);             // east lintel above side door (y 3.6..11.6)
    stoneBox(6.6, 11.6, 0.8, w3, -5.5, 5.8, -54.4);           // front left (x -8.8..-2.2)
    stoneBox(6.6, 11.6, 0.8, w3, 5.5, 5.8, -54.4);            // front right (x 2.2..8.8)
    stoneBox(4.4, 5.6, 0.8, w3, 0, 8.8, -54.4);               // front above doorway (y 6.0..11.6)
    stoneBox(17.6, 11.6, 0.8, w3, 0, 5.8, -80.4);             // back wall (z -80.8..-80.0)

    // ---- front & back gables
    const gShape = new THREE.Shape();
    gShape.moveTo(-8.8, 11.6);
    gShape.lineTo(8.8, 11.6);
    gShape.lineTo(0, 16.2);
    gShape.closePath();
    const gGeo = new THREE.ExtrudeGeometry(gShape, { depth: 0.7, bevelEnabled: false, steps: 1, curveSegments: 1 });
    const gFront = new THREE.Mesh(gGeo, w3);
    gFront.position.z = -54.7;
    gFront.castShadow = true;
    gFront.receiveShadow = true;
    root.add(gFront);
    const gBack = new THREE.Mesh(gGeo, w3);
    gBack.position.z = -80.8;
    gBack.castShadow = true;
    gBack.receiveShadow = true;
    root.add(gBack);

    // ---- nave roof
    const rLen = 27.6;
    const slope = Math.hypot(9.0, 4.6);
    const roofAng = Math.atan2(4.6, 9.0);
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(slope, 0.26, rLen), mats.roof);
      m.position.set(s * 4.5, 13.95, -67.4);
      m.rotation.z = -s * roofAng;
      m.castShadow = true;
      m.receiveShadow = true;
      root.add(m);
    }
    addBox(0.5, 0.36, rLen + 0.2, mats.trimDark, 0, 16.28, -67.4, root);

    // ---- buttresses & pilasters
    for (const s of [-1, 1]) {
      stoneBox(0.95, 10.2, 0.85, w3, s * 8.1, 5.1, -53.72);
      stoneBox(0.7, 0.5, 0.66, mats.trim, s * 8.1, 10.42, -53.72);
      stoneBox(0.62, 9.0, 0.72, mats.trim, s * 3.1, 4.5, -53.8);
      stoneBox(0.8, 0.34, 0.86, mats.trim, s * 3.1, 9.15, -53.8);
      addAabb(s > 0 ? 7.52 : -8.68, s > 0 ? 8.68 : -7.52, 0, 10.7, -54.4, -53.25, 'buttress');
      for (const z of [-60.5, -65.0, -69.5, -74.0, -78.2]) {
        stoneBox(0.62, 8.8, 0.78, w3, s * 9.08, 4.4, z);
        addBox(0.82, 0.32, 0.92, mats.trim, s * 9.08, 8.95, z, root, true, true);
        addBox(0.5, 2.2, 0.64, mats.trim, s * 9.16, 1.1, z, root, false, true);
      }
    }

    // ---- portal trim, threshold, open doors
    for (const s of [-1, 1]) {
      addBox(0.42, 6.0, 0.5, mats.trim, s * 2.42, 3.0, -53.82, root, true, true);
      addBox(0.62, 0.3, 0.72, mats.trim, s * 2.42, 0.15, -53.8, root, true, true);
    }
    const pArch = new THREE.Mesh(new THREE.TorusGeometry(2.42, 0.24, 6, 26, Math.PI), mats.trim);
    pArch.position.set(0, 6.0, -53.82);
    pArch.castShadow = true;
    root.add(pArch);
    addBox(0.44, 0.66, 0.62, mats.trim, 0, 8.5, -53.8, root);
    addStoneBox(5.6, 0.1, 1.2, mats.trim, 0, 0.05, -53.75, root, false, true);
    // door leaves, swung inward
    for (const s of [-1, 1]) {
      const leaf = addBox(0.14, 5.2, 2.05, mats.woodDark, s * 2.4, 2.64, -55.72, root, true, true);
      leaf.rotation.y = -s * 0.1;
      for (let k = 0; k < 3; k++) addBox(0.07, 0.13, 1.95, mats.iron, s * 2.31, 0.9 + k * 1.6, -55.72, root, false, false).rotation.y = -s * 0.1;
    }

    // ---- rose window above the portal
    const roseExt = new THREE.Mesh(new THREE.CircleGeometry(1.28, 38), mats.rose);
    roseExt.position.set(0, 10.0, -53.93);
    root.add(roseExt);
    const roseRing = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.16, 6, 32), mats.trim);
    roseRing.position.set(0, 10.0, -53.9);
    roseRing.castShadow = true;
    root.add(roseRing);

    // ---- bell tower upper stages over the entrance
    addStoneBox(6.5, 0.5, 5.2, mats.trim, 0, 12.0, -56.2);
    stoneBox(5.8, 9.0, 4.2, w3, 0, 16.5, -56.2);              // shaft y 12..21, front z = -54.1
    addStoneBox(6.3, 0.42, 4.9, mats.trim, 0, 21.05, -56.2);
    stoneBox(5.0, 5.5, 3.7, w3, 0, 24.0, -56.15);             // belfry y 21.25..26.75, front z = -54.3
    addStoneBox(5.9, 0.42, 4.6, mats.trim, 0, 26.95, -56.15);
    for (const s of [-1, 1]) {
      addFaceOpening(s * 1.05, 22.05, 1.02, -54.3, 0, { kind: 'dark', sill: true, louvers: 5 });
      addFaceOpening(s * 2.5, 22.05, 0.9, -56.15, s > 0 ? Math.PI / 2 : -Math.PI / 2, { kind: 'dark', sill: true, louvers: 4 });
      // corner pinnacles
      stoneBox(0.5, 1.1, 0.5, mats.trim, s * 2.25, 27.55, -54.6);
      const pin = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.9, 4), mats.slate);
      pin.rotation.y = Math.PI / 4;
      pin.position.set(s * 2.25, 28.55, -54.6);
      pin.castShadow = true;
      root.add(pin);
    }
    // clock face
    addBox(3.95, 3.95, 0.15, mats.trim, 0, 15.9, -54.08, root, false, true);
    const clock = new THREE.Mesh(new THREE.CircleGeometry(1.56, 44), mats.clock);
    clock.position.set(0, 15.9, -53.98);
    root.add(clock);
    const cRing = new THREE.Mesh(new THREE.TorusGeometry(1.65, 0.16, 6, 32), mats.trim);
    cRing.position.set(0, 15.9, -53.95);
    cRing.castShadow = true;
    root.add(cRing);
    // spire + cross
    const spire = new THREE.Mesh(new THREE.ConeGeometry(4.2, 10.6, 4, 1), mats.slate);
    spire.rotation.y = Math.PI / 4;
    spire.position.set(0, 27.16 + 5.3, -56.15);
    spire.castShadow = true;
    spire.receiveShadow = true;
    root.add(spire);
    pushInst(inst.mullion, M(0, 31.1, -54.22, 0, 0, 0, 0.74, 0.95, 0.16));
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.25, 8, 6), mats.iron);
    orb.position.set(0, 38.0, -56.15);
    orb.castShadow = true;
    root.add(orb);
    addBox(0.18, 3.0, 0.18, mats.iron, 0, 39.55, -56.15, root, false, false);
    addBox(1.2, 0.18, 0.18, mats.iron, 0, 40.05, -56.15, root, false, false);

    // ---- side door trim (east wall, z -57.6..-55.6)
    for (const z of [-57.72, -55.48]) addBox(0.46, 3.7, 0.32, mats.trim, 8.9, 1.85, z, root, true, true);
    addBox(0.46, 0.34, 2.56, mats.trim, 8.9, 3.78, -56.6, root, true, true);
    addStoneBox(1.1, 0.08, 2.0, mats.trim, 9.1, 0.04, -56.6, root, false, true);
    {
      const leaf = addBox(0.12, 3.45, 1.0, mats.woodDark, 9.45, 1.76, -56.1, root, true, true);
      leaf.rotation.y = 0.5;
    }

    // ---- church colliders (walls enclose the nave; front door + east side door are real openings)
    addAabb(-8.8, -2.2, 0, 11.6, -54.8, -54.0, 'church-wall');
    addAabb(2.2, 8.8, 0, 11.6, -54.8, -54.0, 'church-wall');
    addRayAabb(-2.2, 2.2, 6.0, 11.6, -54.8, -54.0, 'church-wall');
    addAabb(-8.8, -8.0, 0, 11.6, -80.8, -54.0, 'church-wall');
    addAabb(8.0, 8.8, 0, 11.6, -80.8, -57.6, 'church-wall');
    addAabb(8.0, 8.8, 0, 11.6, -55.6, -54.0, 'church-wall');
    addRayAabb(8.0, 8.8, 3.6, 11.6, -57.6, -55.6, 'church-wall');
    addAabb(-8.8, 8.8, 0, 11.6, -80.8, -80.0, 'church-wall');
    addRayAabb(-2.9, 2.9, 12.0, 40.8, -58.4, -54.05, 'church-tower');
    addAabb(-8.8, 8.8, 0, 0.62, -80.8, -76.2, 'sanctuary');

    // ---- churchyard boundary walls + east / west side lanes
    for (const s of [-1, 1]) {
      // outer churchyard wall (stone base + iron railing), z -58.8..-30.4
      const wallBase = stoneBox(0.6, 0.85, 28.4, mats.wall[2], s * 12.28, 0.425, -44.6);
      wallBase.name = 'churchyard-wall';
      addBox(0.5, 0.14, 28.6, mats.trim, s * 12.28, 0.92, -44.6, root, true, true);
      const posts = Math.round(28.4 / 2.55);
      for (let i = 0; i <= posts; i++) {
        const z = -58.8 + (i / posts) * 28.4;
        addBox(0.66, 2.35, 0.66, mats.wall[2], s * 12.28, 1.175, z, root, true, true);
        addBox(0.82, 0.2, 0.82, mats.trim, s * 12.28, 2.42, z, root, true, true);
      }
      addBox(0.06, 0.07, 28.0, mats.iron, s * 12.28, 1.98, -44.6, root, false, false);
      addBox(0.05, 0.05, 28.0, mats.iron, s * 12.28, 1.58, -44.6, root, false, false);
      for (let k = 0; k < 28; k++) pushInst(inst.fenceBars, M(s * 12.28, 1.5, -58.2 + k, 0, 0, 0, 0.045, 1.0, 0.045));
      addAabb(s > 0 ? 12.0 : -12.62, s > 0 ? 12.62 : -12.0, 0, 2.6, -58.9, -30.4, 'churchyard-wall');
      // lane back walls at z = -58.4
      stoneBox(4.1, 2.6, 0.7, mats.wall[2], s * 10.95, 1.3, -58.42);
      addBox(4.4, 0.22, 0.9, mats.trim, s * 10.95, 2.68, -58.42, root, true, true);
      addAabb(s > 0 ? 8.8 : -12.9, s > 0 ? 12.9 : -8.8, 0, 2.9, -58.9, -58.0, 'churchyard-wall');
    }
    // graveyard: iron gate posts at the north corners of the churchyard
    for (const s of [-1, 1]) {
      addBox(0.75, 3.3, 0.75, mats.wall[2], s * 11.95, 1.65, -30.75, root, true, true);
      addBox(0.92, 0.24, 0.92, mats.trim, s * 11.95, 3.42, -30.75, root, true, true);
    }
  }

  // ================================================================== church interior (enterable nave, altar, organ, pews)
  const glowSpots = [];
  function addCandle(x, y, z, s = 1) {
    pushInst(inst.candleSticks, M(x, y + 0.18 * s, z, 0, 0, 0, s, s, s));
    pushInst(inst.candleFlames, M(x, y + 0.43 * s, z, 0, 0, 0, s, s, s));
  }
  function addShaft(x0, y0, z0, x1, y1, z1, halfW, opacity, color = 0xffc98a, alongX = false) {
    const dx = alongX ? halfW : 0;
    const dz = alongX ? 0 : halfW;
    const g = new THREE.BufferGeometry();
    const A = [x0 - dx, y0, z0 - dz];
    const B = [x0 + dx, y0, z0 + dz];
    const C = [x1 + dx, y1, z1 + dz];
    const D = [x1 - dx, y1, z1 - dz];
    g.setAttribute('position', new THREE.Float32BufferAttribute([...A, ...B, ...C, ...A, ...C, ...D], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], 2));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: TEX.beam, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false }));
    m.renderOrder = 4;
    m.name = 'light-shaft';
    root.add(m);
    return m;
  }
  {
    const ivory = new THREE.MeshStandardMaterial({ color: 0xd8ccb4, roughness: 0.9 });
    const goldDark = new THREE.MeshStandardMaterial({ color: 0x6d5426, roughness: 0.5, metalness: 0.6, flatShading: true });

    // ---- floor + sanctuary steps
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(15.9, 25.9),
      new THREE.MeshStandardMaterial({ map: TEX.floorPlane, color: 0xa89c86, roughness: 0.8, metalness: 0.04 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0.028, -67.35);
    floor.receiveShadow = true;
    floor.name = 'nave-floor';
    root.add(floor);
    stoneBox(15.8, 0.22, 4.4, mats.innerStone, 0, 0.11, -78.0, root, false, true);
    stoneBox(15.8, 0.22, 2.0, mats.innerStone, 0, 0.33, -79.2, root, false, true);
    addBox(15.8, 0.08, 0.36, mats.trim, 0, 0.25, -75.82, root, false, true);
    addBox(15.8, 0.1, 0.22, mats.marble, 0, 0.28, -75.62, root, false, true);

    // ---- plaster inner wall liners (split around the two door openings)
    addBox(0.1, 11.5, 25.2, mats.innerWall, -7.94, 5.75, -67.4, root, false, true);
    addBox(0.1, 11.5, 22.4, mats.innerWall, 7.94, 5.75, -68.8, root, false, true);
    addBox(0.1, 11.5, 0.8, mats.innerWall, 7.94, 5.75, -55.2, root, false, true);
    addBox(5.7, 11.5, 0.1, mats.innerWall, -5.05, 5.75, -54.75, root, false, true);
    addBox(5.7, 11.5, 0.1, mats.innerWall, 5.05, 5.75, -54.75, root, false, true);
    addBox(4.4, 5.5, 0.1, mats.innerWall, 0, 8.75, -54.75, root, false, true);
    addBox(15.8, 11.5, 0.1, mats.innerWall, 0, 5.75, -79.95, root, false, true);
    // inner gable above the back wall
    {
      const gs = new THREE.Shape();
      gs.moveTo(-7.9, 11.5);
      gs.lineTo(7.9, 11.5);
      gs.lineTo(0, 15.6);
      gs.closePath();
      const gm = new THREE.Mesh(new THREE.ShapeGeometry(gs), mats.innerWall);
      gm.position.z = -79.9;
      gm.receiveShadow = true;
      root.add(gm);
    }
    // side door inner trim
    for (const z of [-57.7, -55.5]) addBox(0.2, 3.6, 0.26, mats.trimDark, 7.85, 1.8, z, root, false, true);
    addBox(0.2, 0.26, 2.4, mats.trimDark, 7.85, 3.72, -56.6, root, false, true);

    // ---- timber ceiling, tie beams, king posts, ridge beam
    const ceilAng = Math.atan2(4.05, 8.0);
    const ceilLen = Math.hypot(8.0, 4.05);
    for (const s of [-1, 1]) {
      const cm = new THREE.Mesh(new THREE.BoxGeometry(ceilLen, 0.1, 25.6), mats.woodInner);
      cm.position.set(s * 4.0, 13.5, -67.4);
      cm.rotation.z = -s * ceilAng;
      cm.receiveShadow = true;
      cm.castShadow = false;
      root.add(cm);
    }
    addBox(0.22, 0.26, 25.6, mats.woodDark, 0, 15.44, -67.4, root, false, true);
    const beamZ = [-56.4, -59.4, -62.4, -65.4, -68.4, -71.4, -74.4, -77.2, -79.6];
    for (const z of beamZ) {
      addBox(16.0, 0.28, 0.26, mats.woodDark, 0, 11.32, z, root, true, true);
      if (z === -59.4 || z === -65.4 || z === -71.4 || z === -77.2) {
        addBox(0.2, 4.0, 0.2, mats.woodDark, 0, 13.35, z, root, false, true);
        addBox(2.8, 0.18, 0.2, mats.woodDark, 0, 12.35, z, root, false, true);
      }
    }
    // rafters along the slopes (decorative)
    for (const z of [-57.5, -60.9, -64.3, -67.7, -71.1, -74.5, -78.5]) {
      for (const s of [-1, 1]) {
        const r = addBox(ceilLen * 0.97, 0.16, 0.16, mats.woodDark, s * 4.0, 13.36, z, root, false, true);
        r.rotation.z = -s * ceilAng;
      }
    }

    // ---- stained-glass lancets (interior + exterior faces)
    const winZ = [-60.6, -64.8, -69.0, -73.2, -77.4];
    for (const side of [-1, 1]) {
      const yawIn = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      for (const z of winZ) {
        addFaceOpening(side * 7.87, 4.25, 1.26, z, yawIn, { kind: 'stained', mullion: true, sill: true, frame: true });
        addFaceOpening(side * 8.86, 4.25, 1.26, z, -yawIn, { kind: 'stained', mullion: true, sill: true, frame: true });
      }
    }

    // ---- columns (instanced), pews (instanced, with colliders)
    const colGeo = mergeGeometries([
      new THREE.BoxGeometry(1.0, 0.36, 1.0).translate(0, 0.18, 0),
      new THREE.CylinderGeometry(0.35, 0.43, 8.2, 8).translate(0, 4.46, 0),
      new THREE.BoxGeometry(0.9, 0.3, 0.9).translate(0, 8.72, 0),
      new THREE.BoxGeometry(1.16, 0.32, 1.16).translate(0, 9.03, 0),
    ], false);
    const colMesh = new THREE.InstancedMesh(colGeo, mats.innerStone, 10);
    let ci = 0;
    for (const cx of [-4.15, 4.15]) {
      for (const cz of [-58.6, -62.6, -66.6, -70.6, -74.6]) {
        colMesh.setMatrixAt(ci++, M(cx, 0, cz));
        addAabbC(cx, cz, 0.52, 0.52, 0, 9.2, 'column');
      }
    }
    colMesh.instanceMatrix.needsUpdate = true;
    colMesh.castShadow = true;
    colMesh.receiveShadow = true;
    colMesh.name = 'nave-columns';
    root.add(colMesh);

    const pewGeo = mergeGeometries([
      new THREE.BoxGeometry(2.48, 0.1, 0.5).translate(0, 0.5, 0.02),
      new THREE.BoxGeometry(2.48, 0.62, 0.09).translate(0, 0.83, 0.27),
      new THREE.BoxGeometry(0.1, 1.02, 0.66).translate(-1.2, 0.51, 0.04),
      new THREE.BoxGeometry(0.1, 1.02, 0.66).translate(1.2, 0.51, 0.04),
      new THREE.BoxGeometry(2.3, 0.08, 0.18).translate(0, 0.14, -0.42),
    ], false);
    // 4 rows + a broad cross-aisle at the centre of the nave (z ≈ -64..-67.6) + 4 rows
    const pewRows = [-60.2, -61.33, -62.46, -63.59, -67.9, -69.03, -70.16, -71.29];
    const pewMesh = new THREE.InstancedMesh(pewGeo, mats.woodInner, 16);
    let pi = 0;
    for (const cx of [-2.55, 2.55]) {
      for (const pz of pewRows) {
        pewMesh.setMatrixAt(pi++, M(cx, 0, pz));
        addAabbC(cx, pz, 1.26, 0.34, 0, 1.06, 'pew');
      }
    }
    pewMesh.instanceMatrix.needsUpdate = true;
    pewMesh.castShadow = true;
    pewMesh.receiveShadow = true;
    pewMesh.name = 'nave-pews';
    root.add(pewMesh);

    // ---- sanctuary: altar, triptych, great rose window
    addRayAabb(-1.75, 1.75, 0.4, 1.6, -77.95, -76.72, 'altar');
    addBox(2.9, 0.94, 0.86, mats.marble, 0, 0.9, -77.3, root, true, true);
    addBox(3.3, 0.13, 1.08, mats.marble, 0, 1.44, -77.3, root, true, true);
    addBox(3.3, 0.28, 0.08, mats.gold, 0, 0.72, -76.85, root, false, true);
    addBox(0.9, 0.035, 1.1, ivory, 0, 1.53, -77.3, root, false, true);
    addBox(1.0, 0.15, 0.07, mats.gold, 0, 1.44, -76.84, root, false, true);
    addBox(0.14, 1.08, 0.14, mats.gold, 0, 2.12, -77.5, root, true, true);
    addBox(0.56, 0.14, 0.14, mats.gold, 0, 2.4, -77.5, root, true, true);
    addBox(0.22, 0.2, 0.22, mats.marble, 0, 1.6, -77.5, root, true, true);
    for (const s of [-1, 1]) {
      addCandle(s * 1.05, 1.54, -77.0, 1.15);
      // tall brass candelabra on the step
      const bx = s * 2.75, bz = -76.55;
      addCyl(0.045, 0.075, 1.85, 7, mats.brass, bx, 1.25, bz);
      addCyl(0.22, 0.3, 0.08, 10, mats.brass, bx, 0.26, bz);
      addBox(0.9, 0.07, 0.08, mats.brass, bx, 2.2, bz, root, true, true);
      addCandle(bx, 2.24, bz, 1.25);
      addCandle(bx - 0.42, 2.22, bz, 0.95);
      addCandle(bx + 0.42, 2.22, bz, 0.95);
    }
    // triptych + frame
    const trip = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 4.2), mats.altar);
    trip.position.set(0, 4.38, -79.86);
    root.add(trip);
    addBox(6.04, 0.26, 0.24, mats.gold, 0, 6.6, -79.8, root, false, false);
    addBox(6.04, 0.26, 0.24, mats.gold, 0, 2.18, -79.8, root, false, false);
    addBox(0.26, 4.68, 0.24, mats.gold, -2.94, 4.38, -79.8, root, false, false);
    addBox(0.26, 4.68, 0.24, mats.gold, 2.94, 4.38, -79.8, root, false, false);
    // great rose window in the apse
    const roseIn = new THREE.Mesh(new THREE.CircleGeometry(2.35, 46), mats.rose);
    roseIn.position.set(0, 10.05, -79.86);
    root.add(roseIn);
    const roseInRing = new THREE.Mesh(new THREE.TorusGeometry(2.5, 0.22, 6, 36), mats.trim);
    roseInRing.position.set(0, 10.05, -79.78);
    root.add(roseInRing);

    // ---- pipe organ against the back wall (left of the altar)
    {
      const ox = -5.85, oz = -79.45;
      addBox(2.6, 0.5, 0.7, mats.woodDark, ox, 3.0, oz, root, true, true);
      addBox(2.86, 0.18, 0.84, mats.wood, ox, 3.34, oz, root, true, true);
      addBox(2.7, 3.5, 0.36, mats.woodDark, ox, 5.25, -79.7, root, true, true);
      for (let i = 0; i < 15; i++) {
        const px = ox - 1.12 + i * 0.16;
        const hgt = 1.2 + Math.sin((i / 14) * Math.PI) * 2.2 + (i % 3) * 0.1;
        pushInst(inst.pipes, M(px, 3.42 + hgt * 0.5, -79.32, 0, 0, 0, 1, hgt, 1));
      }
      addBox(2.72, 0.16, 0.46, mats.wood, ox, 6.55, oz, root, true, true);
      addBox(2.74, 0.14, 0.3, mats.gold, ox, 3.52, -79.32, root, false, false);
      addBox(0.2, 3.6, 0.56, mats.woodDark, ox - 1.38, 5.25, oz, root, true, true);
      addBox(0.2, 3.6, 0.56, mats.woodDark, ox + 1.38, 5.25, oz, root, true, true);
      addBox(0.9, 0.36, 0.5, mats.woodDark, ox, 3.66, -78.95, root, true, true);
    }

    // ---- hagiographic statues on plinths at the chancel sides
    for (const s of [-1, 1]) {
      const px = s * 7.42, pz = -75.55;
      stoneBox(0.78, 1.1, 0.78, mats.innerStone, px, 0.55, pz);
      addBox(0.92, 0.14, 0.92, mats.trim, px, 1.16, pz, root, true, true);
      const robe = new THREE.Mesh(new THREE.ConeGeometry(0.34, 1.25, 7), mats.marble);
      robe.position.set(px, 1.86, pz);
      robe.castShadow = true;
      root.add(robe);
      addBox(0.44, 0.6, 0.34, mats.marble, px, 2.48, pz, root, true, true);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), mats.marble);
      head.position.set(px, 2.96, pz);
      head.castShadow = true;
      root.add(head);
      const staff = addBox(0.09, 1.05, 0.11, mats.gold, px - s * 0.3, 2.55, pz + 0.16, root, true, true);
      staff.rotation.z = -s * 0.35;
      addAabb(px - 0.42, px + 0.42, 0, 3.2, pz - 0.42, pz + 0.42, 'statue');
    }

    // ---- three iron chandeliers with candles
    for (const [cz, sc] of [[-61.0, 1.0], [-66.0, 1.16], [-71.0, 1.0]]) {
      const g = new THREE.Group();
      g.position.set(0, 8.25, cz);
      root.add(g);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.15 * sc, 0.055, 6, 26), mats.iron);
      ring.rotation.x = Math.PI / 2;
      ring.castShadow = true;
      g.add(ring);
      const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.56 * sc, 0.04, 5, 18), mats.iron);
      ring2.rotation.x = Math.PI / 2;
      ring2.position.y = 0.34;
      ring2.castShadow = true;
      g.add(ring2);
      for (let k = 0; k < 4; k++) {
        const a = (k * TAU) / 4 + 0.6;
        const rad = 0.8 * sc;
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.2, 4), mats.iron);
        rod.position.set(Math.cos(a) * rad * 0.42, 0.16, Math.sin(a) * rad * 0.42);
        rod.rotation.z = Math.sin(a) * 0.72;
        rod.rotation.x = Math.cos(a) * 0.72;
        g.add(rod);
      }
      const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 3.05, 5), mats.iron);
      chain.position.y = 1.56;
      g.add(chain);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * TAU;
        addCandle(Math.cos(a) * 1.15 * sc, 8.36, cz + Math.sin(a) * 1.15 * sc, 0.9);
      }
      addCandle(0, 8.62, cz, 0.9);
      glowSpots.push({ x: 0, y: 8.62, z: cz, size: 3.9, color: 0xffb066, opacity: 0.42 });
    }

    // ---- volumetric light shafts through the stained glass (skipped in low quality)
    if (!low) {
      addShaft(7.72, 6.55, -64.8, 3.2, 0.22, -65.5, 0.52, 0.075);
      addShaft(7.72, 6.55, -69.0, 3.6, 0.22, -69.6, 0.52, 0.07);
      addShaft(-7.72, 6.55, -64.8, -3.2, 0.22, -65.5, 0.52, 0.075);
      addShaft(0, 11.6, -79.4, 0, 0.5, -71.4, 1.55, 0.065, 0xffc07a, true);
      addShaft(7.72, 6.55, -60.6, 3.8, 0.22, -61.2, 0.46, 0.055);
    }
  }

  // ================================================================== village: burning tank wreck (left, z ≈ 49.3)
  const fireState = {
    tank: new THREE.Vector3(), tankSmoke: new THREE.Vector3(), tankSpot: new THREE.Vector3(),
    truck: new THREE.Vector3(), truckSmoke: new THREE.Vector3(), truckSpot: new THREE.Vector3(),
    barrel: new THREE.Vector3(5.95, 1.5, -16.6),
  };
  {
    const tank = new THREE.Group();
    tank.position.set(-4.0, 0, 49.3);
    tank.rotation.y = -0.35;
    tank.name = 'tank-wreck';
    root.add(tank);
    const tankWheels = [];
    const tankHubs = [];
    let antLocal = new THREE.Vector3();
    // running gear: top/bottom track belts with exposed road wheels
    for (const sx of [-1, 1]) {
      addBox(0.7, 0.12, 5.3, mats.tankDark, sx * 1.12, 0.96, 0.05, tank);
      addBox(0.7, 0.14, 5.3, mats.iron, sx * 1.12, 0.2, 0.05, tank);
      const fb = addBox(0.7, 0.14, 1.05, mats.iron, sx * 1.12, 0.6, -2.48, tank);
      fb.rotation.x = -0.72;
      const rb = addBox(0.7, 0.14, 0.9, mats.iron, sx * 1.12, 0.58, 2.52, tank);
      rb.rotation.x = 0.72;
      addBox(0.32, 0.64, 4.9, mats.tankDark, sx * 0.94, 0.58, 0.05, tank);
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
    addBox(2.7, 0.16, 1.35, mats.tankDark, 0, 1.86, 1.55, tank);
    for (let i = 0; i < 4; i++) addBox(0.48, 0.06, 1.0, mats.iron, -0.93 + i * 0.62, 1.95, 1.55, tank, false, true);
    addBox(0.9, 0.3, 0.9, mats.tank, -1.15, 1.74, 1.25, tank);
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
    antLocal = aTop.clone();
    tank.updateMatrixWorld(true);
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
    tank.add(hubMesh);
    // scorched earth under the wreck
    const scorch = new THREE.Mesh(
      new THREE.CircleGeometry(2.9, 20),
      new THREE.MeshBasicMaterial({ color: 0x1b1611, transparent: true, opacity: 0.5, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    );
    scorch.rotation.x = -Math.PI / 2;
    scorch.scale.set(1.25, 0.95, 1);
    scorch.position.set(-4.1, 0.02, 49.6);
    scorch.renderOrder = 2;
    root.add(scorch);
    // thrown track section behind the wreck
    const loose = addBox(0.62, 0.13, 2.2, mats.tankDark, -5.9, 0.11, 52.85, root);
    loose.rotation.y = 0.7;
    const loose2 = addBox(0.62, 0.1, 1.1, mats.iron, -4.95, 0.24, 53.05, root);
    loose2.rotation.y = 0.5;
    loose2.rotation.z = 0.24;
    // hull collider
    addAabb(-6.48, -1.52, 0, 2.15, 46.25, 52.35, 'tank');

    fireState.tank.copy(tank.localToWorld(new THREE.Vector3(0.25, 2.08, 1.5)));
    fireState.tankSmoke.copy(fireState.tank).add(new THREE.Vector3(0.15, 0.55, 0.25));
    fireState.tankSpot.copy(tank.localToWorld(new THREE.Vector3(0.2, 2.5, 1.5)));
    // antenna pennant anchor (handled in cloth section via a stored world point)
    fireState.pennant = tank.localToWorld(antLocal.clone());
  }

  // ================================================================== market: burning lorry wreck (east side, z ≈ 15.8)
  {
    const truck = new THREE.Group();
    truck.position.set(12.6, 0, 15.8);
    truck.rotation.y = 0.45;
    truck.rotation.z = 0.035;
    truck.name = 'truck-wreck';
    root.add(truck);
    // chassis
    addBox(1.8, 0.32, 4.6, mats.truck, 0, 0.74, 0, truck);
    addBox(1.7, 0.14, 4.2, mats.ironRust, 0, 0.56, 0.1, truck);
    // cab + hood
    addBox(1.86, 1.22, 1.45, mats.truck, 0, 1.52, -1.2, truck);
    addBox(1.7, 0.1, 1.6, mats.truck, 0, 2.16, -1.22, truck);
    addBox(1.56, 0.82, 1.25, mats.truck, 0, 1.34, -2.5, truck);
    addBox(1.62, 0.1, 1.2, mats.ironRust, 0, 1.78, -2.5, truck);
    // windshield (dark, cracked)
    addBox(1.52, 0.5, 0.05, mats.dark, 0, 1.86, -1.94, truck, false, false).rotation.x = -0.12;
    for (const s of [-1, 1]) addBox(0.06, 1.15, 1.1, mats.truck, s * 0.94, 1.52, -1.2, truck);
    // grille slats + bumper
    addBox(1.3, 0.62, 0.1, mats.iron, 0, 1.32, -3.16, truck);
    for (let i = 0; i < 4; i++) addBox(1.1, 0.06, 0.08, mats.ironRust, 0, 1.1 + i * 0.15, -3.22, truck, false, true);
    addBox(1.9, 0.16, 0.18, mats.iron, 0, 0.74, -3.3, truck);
    // bumper + headlamps
    for (const s of [-1, 1]) {
      const hl = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.14, 10), mats.iron);
      hl.rotation.x = Math.PI / 2;
      hl.position.set(s * 0.62, 1.14, -3.2);
      truck.add(hl);
    }
    // cargo bed + tarp canopy
    addBox(1.95, 0.22, 2.65, mats.truck, 0, 1.06, 0.95, truck);
    for (const s of [-1, 1]) {
      addBox(0.08, 0.72, 2.65, mats.truck, s * 0.94, 1.4, 0.95, truck);
    }
    addBox(1.86, 0.08, 2.65, mats.ironRust, 0, 1.12, 0.95, truck);
    // tarp: three sloped panels
    for (const s of [-1, 1]) {
      const tp = addBox(0.08, 1.25, 2.7, mats.canvas, s * 0.68, 2.02, 0.95, truck);
      tp.rotation.z = s * 0.62;
    }
    addBox(1.24, 0.08, 2.74, mats.canvas, 0, 2.52, 0.95, truck);
    for (const z of [-0.25, 0.5, 1.25, 2.0]) {
      for (const s of [-1, 1]) {
        const hoop = addBox(0.06, 1.2, 0.08, mats.iron, s * 0.7, 2.0, z, truck, false, false);
        hoop.rotation.z = s * 0.62;
      }
    }
    // spare wheel on the side
    const spare = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.24, 12), mats.ironRust);
    spare.rotation.z = Math.PI / 2;
    spare.position.set(-0.98, 1.62, 0.4);
    spare.castShadow = true;
    truck.add(spare);
    // wheels (front pair & rear pair; one rear missing)
    const wpos = [[-0.98, -2.05], [0.98, -2.05], [-0.98, 1.25], [0.98, 1.25]];
    for (const [wx, wz] of wpos) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.3, 12), mats.iron);
      w.rotation.z = Math.PI / 2;
      w.position.set(wx, 0.5, wz);
      w.castShadow = true;
      truck.add(w);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.34, 8), mats.ironRust);
      hub.rotation.z = Math.PI / 2;
      hub.position.set(wx, 0.5, wz);
      truck.add(hub);
    }
    // a dropped wheel leaning on the truck
    const drop = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.12, 6, 14), mats.iron);
    drop.position.set(1.75, 0.44, 2.0);
    drop.rotation.y = 0.7;
    drop.rotation.x = 0.25;
    drop.castShadow = true;
    truck.add(drop);
    // scorch
    const scorch = new THREE.Mesh(
      new THREE.CircleGeometry(2.8, 18),
      new THREE.MeshBasicMaterial({ color: 0x1b1611, transparent: true, opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    );
    scorch.rotation.x = -Math.PI / 2;
    scorch.position.set(12.6, 0.018, 15.8);
    scorch.renderOrder = 2;
    root.add(scorch);
    truck.updateMatrixWorld(true);
    fireState.truck.copy(truck.localToWorld(new THREE.Vector3(0.1, 2.0, -2.35)));
    fireState.truckSmoke.copy(fireState.truck).add(new THREE.Vector3(-0.2, 0.6, -0.1));
    fireState.truckSpot.copy(truck.localToWorld(new THREE.Vector3(0.1, 2.5, -2.3)));
    addAabb(10.5, 14.75, 0, 2.6, 13.0, 18.6, 'truck');
  }

  // ================================================================== market: fountain + monument (z ≈ 23.4)
  {
    const FX = 0, FZ = 23.4;
    const f = new THREE.Group();
    f.position.set(FX, 0, FZ);
    f.name = 'fountain';
    root.add(f);
    const basin = new THREE.Mesh(new THREE.CylinderGeometry(2.25, 2.42, 0.66, 8), mats.innerStone);
    basin.position.y = 0.33;
    basin.castShadow = true;
    basin.receiveShadow = true;
    f.add(basin);
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(2.46, 2.46, 0.17, 8), mats.trim);
    rim.position.y = 0.72;
    rim.castShadow = true;
    rim.receiveShadow = true;
    f.add(rim);
    const water = new THREE.Mesh(new THREE.CircleGeometry(1.98, 28), mats.water);
    water.rotation.x = -Math.PI / 2;
    water.position.y = 0.64;
    water.receiveShadow = true;
    f.add(water);
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.84, 1.3, 8), mats.innerStone);
    ped.position.y = 1.3;
    ped.castShadow = true;
    f.add(ped);
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 0.82, 0.34, 8), mats.trim);
    bowl.position.y = 2.0;
    bowl.castShadow = true;
    f.add(bowl);
    const water2 = new THREE.Mesh(new THREE.CircleGeometry(0.96, 22), mats.water);
    water2.rotation.x = -Math.PI / 2;
    water2.position.y = 2.18;
    f.add(water2);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.4, 1.8, 8), mats.innerStone);
    shaft.position.y = 3.06;
    shaft.castShadow = true;
    f.add(shaft);
    addBox(0.82, 0.16, 0.82, mats.trim, 0, 4.02, 0, f);
    // weathered bronze soldier / angel monument
    const robe = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1.5, 7), mats.bronze);
    robe.position.y = 4.86;
    robe.castShadow = true;
    f.add(robe);
    addBox(0.62, 0.78, 0.42, mats.bronze, 0, 5.62, 0, f);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), mats.bronze);
    head.position.y = 6.2;
    head.castShadow = true;
    f.add(head);
    // raised sword arm
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.13, 1.0, 6), mats.bronze);
    arm.position.set(0.42, 6.0, 0.05);
    arm.rotation.z = -0.55;
    arm.castShadow = true;
    f.add(arm);
    const sword = addBox(0.08, 1.9, 0.16, mats.bronze, 0.76, 6.95, 0.05, f, true, true);
    sword.rotation.z = -0.12;
    addBox(0.44, 0.08, 0.14, mats.bronze, 0.68, 6.28, 0.05, f).rotation.z = -0.12;
    // a shield on the left arm
    const shield = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.1, 8), mats.bronze);
    shield.rotation.x = Math.PI / 2;
    shield.rotation.z = 0.3;
    shield.position.set(-0.48, 5.86, 0.3);
    shield.castShadow = true;
    f.add(shield);
    // decorative paving ring around the fountain
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.85, 3.35, 36), new THREE.MeshStandardMaterial({ color: 0x8d8069, roughness: 0.9 }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(FX, 0.012, FZ);
    ring.receiveShadow = true;
    root.add(ring);
    addAabbC(0, FZ, 2.15, 2.15, 0, 1.1, 'fountain');
    // ripple rings on the basin water (animated in update)
    const rippleMat = new THREE.MeshBasicMaterial({ color: 0xcfe0d2, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false });
    const ripples = [];
    for (let i = 0; i < 2; i++) {
      const rg = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.53, 28), rippleMat.clone());
      rg.rotation.x = -Math.PI / 2;
      rg.position.set(FX, 0.655, FZ);
      rg.renderOrder = 3;
      root.add(rg);
      ripples.push({ mesh: rg, phase: i * 0.5 });
    }
    fireState.ripples = ripples;
  }

  // ================================================================== market: stalls with striped awnings & produce
  const stallSpots = [];
  function addStall(cx, cz, yaw, w, d, awningMat, seed) {
    const r = makeRng(seed);
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const wp = (lx, lz) => [cx + lx * cos + lz * sin, cz - lx * sin + lz * cos];
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    g.rotation.y = yaw;
    root.add(g);
    // counter
    addBox(w - 0.5, 0.92, 0.72, mats.wood, 0, 0.5, 0.44, g);
    addBox(w - 0.3, 0.1, 0.92, mats.woodDark, 0, 1.0, 0.46, g);
    // back shelves
    addBox(w - 0.2, 1.9, 0.16, mats.woodDark, 0, 1.0, -d * 0.5 + 0.18, g);
    for (const k of [0.62, 1.2, 1.72]) addBox(w - 0.36, 0.07, 0.36, mats.wood, 0, k, -d * 0.5 + 0.36, g);
    // posts
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pz = sz > 0 ? d * 0.5 - 0.05 : -d * 0.5 + 0.08;
        const ph = sz > 0 ? 2.42 : 2.72;
        addBox(0.11, ph, 0.11, mats.woodDark, sx * (w * 0.5 - 0.1), ph / 2, pz, g);
      }
      // side shelf brackets
      addBox(0.07, 0.08, d - 0.2, mats.woodDark, sx * (w * 0.5 - 0.1), 1.28, 0, g);
    }
    // awning (slopes down toward the customer side) + scalloped valance
    const aw = addBox(w + 0.5, 0.055, d + 0.75, awningMat, 0, 2.82, 0.16, g, true, true);
    aw.rotation.x = 0.16;
    const val = addBox(w + 0.5, 0.3, 0.035, awningMat, 0, 2.48, d * 0.5 + 0.48, g, false, false);
    val.rotation.x = 0.08;
    for (let k = 0; k < Math.floor(w / 0.62); k++) {
      const sx = -w * 0.5 + 0.31 + k * 0.62;
      const flap = addBox(0.34, 0.26, 0.03, awningMat, sx, 2.2, d * 0.5 + 0.51, g, false, false);
      flap.rotation.z = (k % 2 ? 1 : -1) * 0.06;
    }
    // hanging sign board
    addBox(0.95, 0.42, 0.05, mats.woodDark, w * 0.5 - 0.62, 2.16, d * 0.5 + 0.18, g, false, false);
    addBox(0.82, 0.3, 0.03, mats.canvas, w * 0.5 - 0.62, 2.16, d * 0.5 + 0.21, g, false, false);
    // goods: crates, baskets & produce on the counter / shelves
    const putProduce = (lx, ly, lz, count, color) => {
      for (let k = 0; k < count; k++) {
        const [px, pz] = wp(lx + (r() - 0.5) * 0.42, lz + (r() - 0.5) * 0.2);
        const s = 0.8 + r() * 0.6;
        pushInst(inst.produce, M(px, ly + 0.08 + r() * 0.08, pz, 0, r() * TAU, 0, s, s * 0.85, s), color);
      }
    };
    const goodsCols = [0xb57436, 0x9a4434, 0x77824a, 0xc09a4e, 0x7f8a52];
    for (let i = 0; i < 3; i++) {
      const lx = -w * 0.5 + 0.7 + i * ((w - 1.4) / 2);
      // basket tray
      addBox(0.62, 0.14, 0.46, mats.woodDark, lx, 1.1, 0.48, g, false, true);
      putProduce(lx, 1.12, 0.48, 7, goodsCols[(i + seed) % goodsCols.length]);
    }
    // a few crates beside / on shelves
    const [c1x, c1z] = wp(-w * 0.5 + 0.45, -0.15);
    pushInst(inst.crates, M(c1x, 0.42, c1z, 0, yaw + 0.1, 0, 0.82, 0.82, 0.82), 0xe6d9c2);
    const [c2x, c2z] = wp(w * 0.5 - 0.55, -0.3);
    pushInst(inst.crates, M(c2x, 0.36, c2z, 0, yaw - 0.15, 0, 0.72, 0.72, 0.72), 0xd8cbb4);
    // collider (AABB of the stall footprint, a bit smaller than the awning)
    if (Math.abs(Math.sin(yaw)) > 0.5) {
      addAabbC(cx, cz, d * 0.5 + 0.3, w * 0.5 + 0.2, 0, 1.4, 'stall');
    } else {
      addAabbC(cx, cz, w * 0.5 + 0.2, d * 0.5 + 0.3, 0, 1.4, 'stall');
    }
    glowSpots.push({ x: cx + sin * (d * 0.5 + 0.4), y: 2.2, z: cz + cos * (d * 0.5 + 0.4), size: 2.0, color: 0xffb466, opacity: 0.38 });
    stallSpots.push({ x: cx, z: cz, yaw });
  }
  addStall(-12.6, 25.8, Math.PI / 2, 3.4, 2.2, mats.awningRed, 101);
  addStall(12.7, 25.4, -Math.PI / 2, 3.4, 2.2, mats.awningOlive, 102);
  addStall(-12.9, 9.9, Math.PI / 2, 3.4, 2.2, mats.awningOlive, 103);
  addStall(12.3, 9.6, -Math.PI / 2, 3.2, 2.2, mats.awningRed, 104);

  // ================================================================== supply caches (5) — crate stacks + lantern + collider
  const supplyPoints = [
    { id: 'market-west', x: -20.1, z: 15.0, label: 'MARKET CACHE' },
    { id: 'market-east', x: 20.1, z: 21.5, label: 'EAST CACHE' },
    { id: 'street-alley', x: -10.3, z: -11.2, label: 'STREET CACHE' },
    { id: 'ridge-east', x: 9.9, z: -50.2, label: 'RIDGE CACHE' },
    { id: 'nave', x: -5.8, z: -56.2, label: 'NAVE CACHE' },
  ];
  const supplyCrateDefs = [
    { cx: -21.55, cz: 15.0, face: Math.PI / 2 },   // faces +X
    { cx: 21.55, cz: 21.5, face: -Math.PI / 2 },  // faces -X
    { cx: -11.55, cz: -11.2, face: Math.PI / 2 },
    { cx: 11.45, cz: -50.2, face: -Math.PI / 2 },
    { cx: -7.35, cz: -56.2, face: Math.PI / 2 },
  ];
  for (let si = 0; si < supplyCrateDefs.length; si++) {
    const { cx, cz, face } = supplyCrateDefs[si];
    const nx = Math.sin(face), nz = Math.cos(face);
    const tx = Math.cos(face), tz = -Math.sin(face);
    const g = new THREE.Group();
    g.position.set(cx, 0, cz);
    root.add(g);
    // main crate (world-aligned) + companion + top crate
    pushInst(inst.crates, M(cx, 0.53, cz, 0, 0.03 * (si % 2 ? 1 : -1), 0, 1.06, 1.06, 1.06), 0xf2e9d6);
    pushInst(inst.crates, M(cx + tx * 0.82, 0.4, cz + tz * 0.82, 0, 0.22 * (si % 2 ? -1 : 1), 0, 0.8, 0.8, 0.8), 0xe2d5bd);
    pushInst(inst.crates, M(cx + 0.02, 1.36, cz + 0.02, 0, 0.1, 0, 0.64, 0.62, 0.64), 0xd9ccb4);
    // ammo stencil facing the player
    const mark = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.43), mats.supplyMark);
    mark.position.set(cx + nx * 0.545, 0.64, cz + nz * 0.545);
    mark.rotation.y = face;
    mark.renderOrder = 3;
    root.add(mark);
    // small oil-cloth cover draped on the top crate
    const tarp = addBox(0.7, 0.05, 0.5, mats.canvas, cx + 0.02, 1.69, cz + 0.02, root, false, true);
    tarp.rotation.y = 0.2;
    // lantern perched on top (glowing core visible between thin iron corner posts)
    addBox(0.27, 0.05, 0.27, mats.iron, cx, 1.97, cz, root, false, false);
    addBox(0.21, 0.35, 0.21, mats.embersBed, cx, 1.78, cz, root, false, false);
    for (const [ax, az] of [[-0.12, -0.12], [0.12, -0.12], [-0.12, 0.12], [0.12, 0.12]]) addBox(0.03, 0.34, 0.03, mats.iron, cx + ax, 1.78, cz + az, root, false, false);
    addBox(0.22, 0.04, 0.22, mats.iron, cx, 1.62, cz, root, false, false);
    glowSpots.push({ x: cx, y: 1.86, z: cz, size: 1.75, color: 0xffb45e, opacity: 0.5 });
    // small hanging supply sign on a little post beside the stack
    const px = cx - nx * 0.0 + tx * 1.18, pz = cz + tz * 1.18;
    addBox(0.07, 1.7, 0.07, mats.woodDark, px, 0.85, pz, root, true, true);
    addBox(0.62, 0.36, 0.05, mats.woodDark, px, 1.62, pz, root, false, false).rotation.y = face + Math.PI / 2;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.3), mats.supplyMark);
    sign.position.set(px + nx * 0.035, 1.62, pz + nz * 0.035);
    sign.rotation.y = face;
    root.add(sign);
    // collider around the crate stack (not the supply point itself)
    if (Math.abs(nx) > 0.5) {
      addAabb(cx - 0.56, cx + 0.56, 0, 1.72, cz - 1.06, cz + 1.06, 'cache');
    } else {
      addAabb(cx - 1.06, cx + 1.06, 0, 1.72, cz - 0.56, cz + 0.56, 'cache');
    }
  }

  // ================================================================== crates, sandbags, carts, barrels & small cover
  function addCrate(x, z, size, y = 0, rot = null) {
    pushInst(inst.crates, M(x, y + size * 0.46, z, 0, rot == null ? (rng() - 0.5) * 0.24 : rot, 0, size, size * 0.92, size * 0.95), [0xffffff, 0xefe4cf, 0xe2d5bd, 0xd9ccb4][Math.floor(rng() * 4)]);
  }
  function crateCluster(defs, minX, maxX, minZ, maxZ, y1 = 1.78) {
    for (const d of defs) addCrate(d[0], d[1], d[2], d[3] || 0);
    addAabb(minX, maxX, 0, y1, minZ, maxZ, 'crates');
  }
  // village
  crateCluster([[-5.9, 60.0, 1.15], [-5.85, 60.95, 0.85], [-5.9, 60.2, 0.8, 1.06]], -6.6, -5.15, 59.4, 61.45, 1.8);
  crateCluster([[5.9, 52.5, 1.1], [5.8, 51.75, 0.85], [5.9, 52.5, 0.8, 0.98]], 5.1, 6.6, 51.2, 53.2, 1.75);
  crateCluster([[-5.95, 38.2, 1.05], [-5.85, 37.45, 0.85], [-5.95, 38.2, 0.74, 0.93]], -6.6, -5.2, 36.95, 38.95, 1.65);
  crateCluster([[5.88, 38.6, 1.05], [5.8, 39.45, 0.85], [5.88, 38.6, 0.74, 0.93]], 5.15, 6.58, 38.05, 40.0, 1.65);
  // market
  crateCluster([[-16.0, 21.2, 1.15], [-15.9, 20.35, 0.85], [-16.0, 21.2, 0.8, 1.06]], -16.7, -15.15, 19.8, 21.9, 1.8);
  crateCluster([[14.75, 28.1, 1.1], [14.65, 27.35, 0.85], [14.75, 28.1, 0.8, 0.98]], 14.05, 15.45, 26.8, 28.85, 1.75);
  crateCluster([[-16.0, 11.5, 1.05], [-15.8, 10.65, 0.82], [-16.0, 11.5, 0.75, 0.92]], -16.65, -15.2, 10.1, 12.1, 1.65);
  crateCluster([[15.6, 11.1, 1.05], [15.55, 10.25, 0.82], [15.6, 11.1, 0.75, 0.92]], 15.0, 16.25, 9.7, 11.75, 1.65);
  // street
  crateCluster([[-5.95, -2.15, 1.05], [-5.9, -1.3, 0.8], [-5.95, -2.15, 0.75, 0.94]], -6.6, -5.2, -2.75, -0.75, 1.72);
  crateCluster([[5.9, 3.9, 1.08], [5.85, 4.75, 0.82], [5.9, 3.9, 0.76, 0.95]], 5.2, 6.6, 3.35, 5.05, 1.75);
  crateCluster([[5.9, -6.6, 1.08], [5.85, -5.75, 0.82], [5.9, -6.6, 0.78, 0.96]], 5.2, 6.6, -7.35, -5.25, 1.78);
  crateCluster([[-5.95, -21.7, 1.08], [-5.9, -22.55, 0.82], [-5.95, -21.7, 0.78, 0.96]], -6.6, -5.2, -22.95, -20.95, 1.78);
  crateCluster([[5.9, -14.4, 1.0], [5.85, -15.2, 0.8], [5.9, -14.4, 0.72, 0.9]], 5.25, 6.55, -15.65, -13.75, 1.65);
  // ridge (flanking the church front, clear of the east lane & supplies)
  crateCluster([[-7.5, -52.6, 1.05], [-7.45, -51.75, 0.82], [-7.5, -52.6, 0.74, 0.93]], -8.1, -6.9, -53.2, -51.35, 1.65);
  crateCluster([[7.5, -52.7, 1.05], [7.45, -51.85, 0.82], [7.5, -52.7, 0.74, 0.93]], 6.9, 8.1, -53.3, -51.45, 1.65);

  const sandPalette = [0xa6946c, 0x93825e, 0xb09d76, 0x8a7b5b, 0x9e8c67, 0x877a5d];
  function addSandbagWall(cx, cz, width, rows) {
    const yaw = (rng() - 0.5) * 0.09;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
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
        pushInst(inst.sandbags, M(wx, wy, wz, 0, yaw2, Math.PI / 2 + (rng() - 0.5) * 0.07, 1.0 + (rng() - 0.5) * 0.09, 0.9 + rng() * 0.18, 0.86 + rng() * 0.12), sandPalette[Math.floor(rng() * sandPalette.length)]);
      }
    }
    addAabbC(cx, cz, width * 0.5 + 0.16, 0.42, 0, rows * 0.44 + 0.06, 'sandbags');
  }
  // village
  addSandbagWall(-4.6, 54.4, 2.8, 3);
  addSandbagWall(4.9, 56.0, 2.8, 3);
  addSandbagWall(4.8, 44.6, 2.8, 3);
  addSandbagWall(-4.4, 41.2, 2.6, 3);
  // market
  addSandbagWall(-6.6, 21.0, 2.8, 3);
  addSandbagWall(7.0, 20.6, 2.6, 3);
  addSandbagWall(-7.2, 13.4, 2.6, 3);
  addSandbagWall(6.4, 15.6, 2.8, 3);
  addSandbagWall(-4.2, 8.0, 2.4, 3);
  // main street
  addSandbagWall(-4.4, 2.6, 2.8, 3);
  addSandbagWall(4.5, -0.8, 2.8, 3);
  addSandbagWall(-4.4, -5.4, 2.6, 3);
  addSandbagWall(4.6, -11.2, 2.8, 3);
  addSandbagWall(-4.2, -17.2, 2.8, 3);
  addSandbagWall(4.5, -19.6, 2.8, 3);
  addSandbagWall(-4.2, -24.6, 2.6, 3);
  // ridge
  addSandbagWall(-5.2, -38.4, 2.8, 3);
  addSandbagWall(5.6, -36.6, 2.8, 3);
  addSandbagWall(-8.6, -44.2, 2.4, 2);
  addSandbagWall(7.2, -46.8, 2.4, 2);
  addSandbagWall(8.2, -41.4, 2.2, 2);

  // handcart builder (street wreck + yard dressing)
  function addHandcart(x, z, yaw, sc = 1) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    g.scale.setScalar(sc);
    root.add(g);
    const bed = addBox(1.16, 0.14, 2.15, mats.wood, 0, 0.72, 0, g);
    bed.rotation.x = 0.03;
    for (const s of [-1, 1]) {
      addBox(0.06, 0.4, 2.15, mats.woodDark, s * 0.6, 0.94, 0, g);
      addBox(0.07, 0.07, 1.2, mats.woodDark, s * 0.44, 0.85, 1.55, g).rotation.x = -0.24;
      const wg = new THREE.Group();
      wg.position.set(s * 0.74, 0.52, 0.12);
      g.add(wg);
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
    addBox(1.16, 0.38, 0.06, mats.woodDark, 0, 0.94, -1.08, g);
    const sackGeo = new THREE.SphereGeometry(0.36, 8, 6);
    for (const [sx, sz, ry] of [[-0.22, 0.32, 0.2], [0.24, -0.32, -0.4], [0.16, 0.48, 0.7]]) {
      const sack = new THREE.Mesh(sackGeo, mats.sandbagPlain);
      sack.position.set(sx, 1.0, sz);
      sack.scale.set(1.0, 0.66, 1.2);
      sack.rotation.y = ry;
      sack.castShadow = true;
      sack.receiveShadow = true;
      g.add(sack);
    }
    return g;
  }
  addHandcart(5.55, -25.2, 0.12, 0.92);
  addAabb(4.44, 6.66, 0, 1.5, -27.4, -23.0, 'cart');

  // burning oil barrel in the street + a cold barrel near the market lorry
  {
    const barrel = new THREE.Group();
    barrel.position.set(5.95, 0, -16.6);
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
    addAabb(5.6, 6.3, 0, 1.08, -16.95, -16.25, 'barrel');
    // cold barrel
    const b2 = new THREE.Group();
    b2.position.set(9.95, 0, 19.75);
    root.add(b2);
    const d2 = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.33, 0.95, 10), mats.truckRed);
    d2.position.y = 0.475;
    d2.castShadow = true;
    d2.receiveShadow = true;
    b2.add(d2);
    for (const yy of [0.22, 0.74]) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.335, 0.335, 0.06, 10, 1, true), mats.iron);
      band.position.y = yy;
      b2.add(band);
    }
    addAabb(9.6, 10.3, 0, 1.02, 19.4, 20.1, 'barrel');
  }

  // well in the west village yard
  {
    const wx = -8.75, wz = 53.5;
    const wg = new THREE.Group();
    wg.position.set(wx, 0, wz);
    root.add(wg);
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.86, 0.95, 10), mats.wall[2]);
    ring.position.y = 0.475;
    ring.castShadow = true;
    ring.receiveShadow = true;
    wg.add(ring);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.09, 5, 12), mats.trim);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.97;
    wg.add(rim);
    const hole = new THREE.Mesh(new THREE.CircleGeometry(0.68, 14), mats.dark);
    hole.rotation.x = -Math.PI / 2;
    hole.position.y = 0.9;
    wg.add(hole);
    for (const s of [-1, 1]) addBox(0.09, 1.9, 0.09, mats.woodDark, s * 0.7, 1.85, 0, wg);
    addBox(1.6, 0.09, 0.09, mats.woodDark, 0, 2.78, 0, wg);
    const wr = addBox(1.9, 0.07, 1.2, mats.roof, 0, 3.05, 0, wg);
    wr.rotation.z = 0.05;
    const wr2 = addBox(0.07, 0.12, 1.2, mats.woodDark, 0, 3.38, 0, wg);
    addCyl(0.09, 0.09, 1.2, 8, mats.woodDark, 0, 2.45, 0, wg).rotation.z = Math.PI / 2;
    addBox(0.02, 0.9, 0.02, mats.rope, 0.96, 2.0, 0, wg);
    const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.13, 0.26, 8), mats.woodDark);
    bucket.position.set(0.96, 1.5, 0);
    bucket.castShadow = true;
    wg.add(bucket);
    addAabb(wx - 0.88, wx + 0.88, 0, 1.05, wz - 0.88, wz + 0.88, 'well');
  }
  // hay bales in the east village yard
  pushInst(inst.hayBales, M(9.15, 0.4, 44.25, 0, 0.12, Math.PI / 2, 1, 1, 1), 0xc9ab68);
  pushInst(inst.hayBales, M(9.12, 0.4, 45.15, 0, -0.08, Math.PI / 2, 1, 1, 1), 0xb99a5a);
  pushInst(inst.hayBales, M(9.15, 1.12, 44.7, 0, 0.05, Math.PI / 2, 0.94, 0.94, 0.94), 0xd0b270);
  addAabb(8.55, 9.55, 0, 1.36, 43.65, 45.65, 'hay');
  addCrate(9.1, 46.75, 0.82, 0, 0.14);
  addAabb(8.7, 9.6, 0, 0.86, 46.3, 47.2, 'crates');
  // broken barrier posts + yard walls
  for (const [side, z0, z1, yx, yz, type] of [
    [1, 43.6, 47.4, 8.2, 43.42, 's'], [1, 43.6, 47.4, 8.2, 47.58, 'n'], [1, 43.6, 47.4, 9.75, 45.5, 'e'],
    [-1, 51.6, 55.4, -8.2, 51.42, 's'], [-1, 51.6, 55.4, -8.2, 55.58, 'n'], [-1, 51.6, 55.4, -9.75, 53.5, 'e'],
  ]) {
    if (type === 's' || type === 'n') {
      stoneBox(3.1, 1.35, 0.3, mats.wall[2], yx, 0.675, yz);
      addBox(3.2, 0.14, 0.42, mats.trim, yx, 1.4, yz, root, true, true);
      addAabb(yx - 1.55, yx + 1.55, 0, 1.5, yz - 0.18, yz + 0.18, 'yard-wall');
    } else {
      stoneBox(0.3, 1.55, 3.8, mats.wall[2], yx, 0.775, yz);
      addBox(0.42, 0.14, 3.9, mats.trim, yx, 1.6, yz, root, true, true);
      addAabb(yx - 0.18, yx + 0.18, 0, 1.7, yz - 1.95, yz + 1.95, 'yard-wall');
    }
  }

  // ================================================================== poles, wires, bunting & lanterns
  const clothWireSpots = [];
  const wireGeos = [];
  function addWire(a, b, sag, radius = 0.021, segs = 12) {
    const mid = new THREE.Vector3((a.x + b.x) * 0.5, (a.y + b.y) * 0.5 - sag * 2, (a.z + b.z) * 0.5);
    const c = new THREE.QuadraticBezierCurve3(a, mid, b);
    wireGeos.push(new THREE.TubeGeometry(c, segs, radius, 4, false));
    return c;
  }
  function addPole(x, z, h) {
    pushInst(inst.poleBodies, M(x, h * 0.5, z, 0, 0, 0, 1, h, 1));
    pushInst(inst.poleArms, M(x, h - 0.72, z, 0, 0, 0, 2.0, 0.13, 0.14), 0xb9a487);
    pushInst(inst.poleArms, M(x, h - 1.32, z, 0, 0, 0, 1.3, 0.11, 0.12), 0xa48f72);
    for (const off of [-0.82, 0, 0.82]) pushInst(inst.insulators, M(x + off, h - 0.59, z, 0, 0, 0, 1, 1, 1), 0x9aa091);
    for (const off of [-0.5, 0.5]) pushInst(inst.insulators, M(x + off, h - 1.19, z, 0, 0, 0, 0.8, 0.8, 0.8), 0x8b9182);
    addAabb(x - 0.23, x + 0.23, 0, h, z - 0.23, z + 0.23, 'pole');
  }
  const LAMP = new THREE.MeshBasicMaterial({ color: 0xffbe6a, toneMapped: true });
  function addHangingLantern(x, y, z, dirX) {
    addBox(0.62, 0.055, 0.06, mats.iron, x + dirX * 0.31, y + 0.52, z, root, false, false);
    addBox(0.035, 0.28, 0.035, mats.iron, x + dirX * 0.6, y + 0.38, z, root, false, false);
    addBox(0.23, 0.05, 0.23, mats.iron, x + dirX * 0.6, y + 0.24, z, root, false, false);
    addBox(0.16, 0.24, 0.16, LAMP, x + dirX * 0.6, y + 0.1, z, root, false, false);
    for (const [ax, az] of [[-0.1, -0.1], [0.1, -0.1], [-0.1, 0.1], [0.1, 0.1]]) addBox(0.025, 0.28, 0.025, mats.iron, x + dirX * 0.6 + ax, y + 0.1, z + az, root, false, false);
    addBox(0.2, 0.04, 0.2, mats.iron, x + dirX * 0.6, y - 0.04, z, root, false, false);
    glowSpots.push({ x: x + dirX * 0.6, y: y + 0.1, z, size: 1.85, color: 0xffb45e, opacity: 0.5 });
  }
  // pole positions per section
  const polesLeft = [
    { x: -6.38, z: 66.2, h: 8.7 }, { x: -6.38, z: 58.0, h: 8.5 }, { x: -6.38, z: 44.2, h: 8.6 }, { x: -6.38, z: 36.6, h: 8.4 }, { x: -6.38, z: 31.6, h: 8.2 },
    { x: -16.3, z: 28.5, h: 8.6 }, { x: -16.3, z: 7.2, h: 8.5 },
    { x: -6.38, z: 4.6, h: 8.4 }, { x: -6.38, z: -7.6, h: 8.5 }, { x: -6.38, z: -18.4, h: 8.6 }, { x: -6.38, z: -23.2, h: 8.3 },
  ];
  const polesRight = [
    { x: 6.38, z: 64.8, h: 8.4 }, { x: 6.38, z: 57.8, h: 8.5 }, { x: 6.38, z: 43.0, h: 8.6 }, { x: 6.38, z: 36.0, h: 8.4 }, { x: 6.38, z: 31.2, h: 8.2 },
    { x: 16.3, z: 28.7, h: 8.7 }, { x: 16.3, z: 7.0, h: 8.5 },
    { x: 6.38, z: 5.75, h: 8.3 }, { x: 6.38, z: -2.6, h: 8.4 }, { x: 6.38, z: -8.8, h: 8.6 }, { x: 6.38, z: -13.0, h: 8.5 }, { x: 6.38, z: -21.0, h: 8.6 },
  ];
  for (const p of polesLeft) addPole(p.x, p.z, p.h);
  for (const p of polesRight) addPole(p.x, p.z, p.h);
  // same-side spans (3 wires each)
  for (const list of [polesLeft, polesRight]) {
    for (let i = 0; i + 1 < list.length; i++) {
      const pa = list[i], pb = list[i + 1];
      const span = Math.hypot(pa.x - pb.x, pa.z - pb.z);
      if (span > 27) continue;
      for (const off of [-0.82, 0, 0.82]) {
        addWire(new THREE.Vector3(pa.x + off, pa.h - 0.52, pa.z), new THREE.Vector3(pb.x + off, pb.h - 0.52, pb.z), 0.4 + span * 0.034 + rng() * 0.1, 0.02);
      }
    }
  }
  // cross-street wires (red rags hang from these)
  const crossV1 = addWire(new THREE.Vector3(-5.6, 8.0, 58.0), new THREE.Vector3(5.55, 7.98, 57.8), 0.95, 0.023);
  const crossV2 = addWire(new THREE.Vector3(-5.6, 7.9, 36.6), new THREE.Vector3(5.55, 7.86, 36.0), 1.0, 0.022);
  const crossS1 = addWire(new THREE.Vector3(-5.56, 7.88, 4.6), new THREE.Vector3(5.56, 7.76, 5.75), 0.92, 0.023);
  const crossS2 = addWire(new THREE.Vector3(-5.56, 8.08, -18.4), new THREE.Vector3(5.56, 8.08, -21.0), 1.05, 0.023);
  const crossS3 = addWire(new THREE.Vector3(-5.56, 7.98, -7.6), new THREE.Vector3(5.56, 8.08, -8.8), 0.9, 0.021);
  // snapped dangling wires
  {
    const d1 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(5.6, 7.9, -13.0), new THREE.Vector3(5.1, 6.3, -12.4),
      new THREE.Vector3(5.85, 4.7, -11.7), new THREE.Vector3(6.6, 3.3, -11.2),
    ]);
    wireGeos.push(new THREE.TubeGeometry(d1, 16, 0.021, 4, false));
    const d2 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-5.6, 8.0, -7.6), new THREE.Vector3(-6.3, 6.3, -7.2),
      new THREE.Vector3(-6.75, 4.5, -6.9), new THREE.Vector3(-6.8, 3.0, -7.1),
    ]);
    wireGeos.push(new THREE.TubeGeometry(d2, 16, 0.021, 4, false));
    const d3 = new THREE.CatmullRomCurve3([
      new THREE.Vector3(5.56, 7.9, 43.0), new THREE.Vector3(4.9, 6.2, 42.4),
      new THREE.Vector3(5.7, 4.6, 41.8), new THREE.Vector3(6.5, 3.4, 41.5),
    ]);
    wireGeos.push(new THREE.TubeGeometry(d3, 16, 0.021, 4, false));
  }
  // market bunting strings (wall to wall, with faded pennants)
  const bunt1 = addWire(new THREE.Vector3(-16.85, 7.35, 28.4), new THREE.Vector3(16.85, 7.35, 28.4), 1.15, 0.018, 18);
  const bunt2 = addWire(new THREE.Vector3(-16.85, 7.2, 17.9), new THREE.Vector3(16.85, 7.2, 17.9), 1.25, 0.018, 18);
  const bunt3 = addWire(new THREE.Vector3(-16.85, 7.1, 8.2), new THREE.Vector3(16.85, 7.1, 8.2), 1.05, 0.018, 18);
  {
    const pal = [0x9d3b2e, 0xc39a53, 0xd0bf9a, 0x6f7650, 0x8a5a46, 0x3f5a5c, 0xb78548];
    for (const [curve, n] of [[bunt1, 15], [bunt2, 17], [bunt3, 14]]) {
      for (let i = 0; i < n; i++) {
        const t = 0.06 + (i / (n - 1)) * 0.88;
        const p = curve.getPoint(t);
        pushInst(inst.bunting, M(p.x, p.y - 0.01, p.z, 0, (rng() - 0.5) * 0.55, (rng() - 0.5) * 0.3, 0.86 + rng() * 0.34, 0.8 + rng() * 0.34, 1), pal[Math.floor(rng() * pal.length)]);
      }
    }
    // a few ragged red streamers on the bunting
    clothWireSpots.push({ curve: bunt1, t: 0.34, w: 0.62, h: 1.15, seed: 71 }, { curve: bunt1, t: 0.66, w: 0.72, h: 1.35, seed: 72 },
      { curve: bunt2, t: 0.47, w: 0.82, h: 1.5, seed: 73 }, { curve: bunt3, t: 0.6, w: 0.58, h: 1.05, seed: 74 });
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
  // lanterns hung from selected poles (warm pools of light without extra point lights)
  addHangingLantern(-6.38, 5.0, 58.0, 1);
  addHangingLantern(6.38, 7.75, 57.8, -1);
  addHangingLantern(-16.3, 5.1, 28.5, 1);
  addHangingLantern(16.3, 5.1, 28.7, -1);
  addHangingLantern(-16.3, 5.0, 7.2, 1);
  addHangingLantern(16.3, 5.0, 7.0, -1);
  addHangingLantern(-6.38, 5.0, 4.6, 1);
  addHangingLantern(6.38, 4.85, 5.75, -1);
  addHangingLantern(6.38, 5.1, -8.8, -1);
  addHangingLantern(-6.38, 5.0, -18.4, 1);
  addHangingLantern(-6.38, 5.2, 66.2, 1);
  addHangingLantern(6.38, 4.9, 43.0, -1);

  // ================================================================== tattered crimson cloth & banners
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
      if (py <= -h * 0.5 + 0.001) {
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
    swayers.push({ mesh, baseX: -0.045, baseZ: 0, amp: opts.amp ?? 0.085, phase: opts.phase ?? rng() * 8 });
    return mesh;
  }
  {
    const wireRags = [
      [crossV1, 0.28, 0.6, 1.2], [crossV1, 0.52, 1.05, 1.7], [crossV1, 0.76, 0.62, 1.3],
      [crossV2, 0.3, 0.62, 1.25], [crossV2, 0.65, 0.86, 1.5],
      [crossS1, 0.3, 0.62, 1.3], [crossS1, 0.57, 0.98, 1.65], [crossS1, 0.8, 0.55, 1.1],
      [crossS2, 0.3, 0.7, 1.45], [crossS2, 0.65, 0.7, 1.4],
      [crossS3, 0.5, 0.6, 1.2],
    ];
    let k = 0;
    for (const [curve, t, w, h] of wireRags) {
      const p = curve.getPoint(t);
      addCloth(p.x, p.y - 0.03, p.z, w, h, 0, { seed: 300 + k++, phase: 0.4 + k * 0.7, amp: 0.085 + (k % 2) * 0.03 });
    }
    for (const spot of clothWireSpots) {
      const p = spot.curve.getPoint(spot.t);
      addCloth(p.x, p.y - 0.03, p.z, spot.w, spot.h, 0, { seed: spot.seed, phase: spot.seed * 0.3, amp: 0.1 });
    }
    // wall-hung banners (village / market / street)
    addCloth(-6.72, 6.9, 60.8, 0.98, 2.5, Math.PI / 2, { seed: 331, phase: 0.8, amp: 0.06 });
    addCloth(6.72, 6.7, 55.4, 0.9, 2.4, -Math.PI / 2, { seed: 332, phase: 2.0, amp: 0.06 });
    addCloth(-6.74, 6.8, 34.4, 0.95, 2.6, Math.PI / 2, { seed: 333, phase: 2.9, amp: 0.06 });
    addCloth(6.74, 6.6, 37.4, 0.85, 2.3, -Math.PI / 2, { seed: 334, phase: 4.0, amp: 0.06 });
    addCloth(-16.72, 7.4, 25.4, 1.15, 3.0, Math.PI / 2, { seed: 335, phase: 1.1, amp: 0.07 });
    addCloth(16.72, 7.2, 13.2, 1.05, 2.8, -Math.PI / 2, { seed: 336, phase: 3.4, amp: 0.07 });
    addCloth(-16.72, 7.0, 8.8, 0.9, 2.4, Math.PI / 2, { seed: 337, phase: 5.0, amp: 0.07 });
    addCloth(-6.76, 7.0, -1.0, 0.92, 2.5, Math.PI / 2, { seed: 338, phase: 1.9, amp: 0.06 });
    addCloth(6.76, 6.9, -15.9, 0.9, 2.6, -Math.PI / 2, { seed: 339, phase: 3.2, amp: 0.06 });
    addCloth(-6.76, 6.8, -21.8, 0.88, 2.4, Math.PI / 2, { seed: 340, phase: 4.6, amp: 0.06 });
    // church exterior banners flanking the portal
    addCloth(-5.9, 10.85, -53.9, 1.2, 3.5, 0, { seed: 341, phase: 1.2, amp: 0.09 });
    addCloth(5.9, 10.85, -53.9, 1.15, 3.6, 0, { seed: 342, phase: 3.0, amp: 0.09 });
    // banners hanging from the nave tie beams
    addCloth(-5.1, 11.05, -64.4, 1.15, 3.5, 0, { seed: 343, phase: 0.7, amp: 0.07 });
    addCloth(5.1, 11.05, -69.0, 1.15, 3.5, 0, { seed: 344, phase: 2.4, amp: 0.07 });
    addCloth(4.15, 8.6, -79.2, 1.05, 2.7, 0, { seed: 345, phase: 4.1, amp: 0.05 });
    // pennant on the tank whip antenna
    if (fireState.pennant) addCloth(fireState.pennant.x, fireState.pennant.y + 0.02, fireState.pennant.z, 0.64, 0.46, -0.32, { seed: 346, phase: 5.2, amp: 0.2, taper: 0.3 });
  }

  // ================================================================== rubble, loose bricks & splinters
  const rockPalette = [0x847b6d, 0x71695c, 0x918572, 0x675f53, 0x7e7365, 0x9b8d78];
  const brickPalette = [0x7e6555, 0x6f594b, 0x8a6e5a, 0x665248, 0x7a6253];
  function addRubblePile(cx, cz, radius, rocks = 14, bricks = 10) {
    const rc = Math.round(rocks * (low ? 0.55 : 1));
    for (let i = 0; i < rc; i++) {
      const a = rng() * TAU;
      const rr0 = Math.sqrt(rng()) * radius * 0.92;
      const s = (0.34 + rng() * 0.66) * (0.68 + radius * 0.24);
      pushInst(inst.rocks, M(cx + Math.cos(a) * rr0, s * 0.28 + rng() * 0.1, cz + Math.sin(a) * rr0, rng() * 3, rng() * TAU, rng() * 3, s * (0.9 + rng() * 0.6), s * (0.55 + rng() * 0.4), s * (0.9 + rng() * 0.5)), rockPalette[Math.floor(rng() * rockPalette.length)]);
    }
    const bc = Math.round(bricks * (low ? 0.5 : 1));
    for (let i = 0; i < bc; i++) {
      const a = rng() * TAU;
      const rr0 = Math.sqrt(rng()) * radius * 1.15;
      pushInst(inst.bricks, M(cx + Math.cos(a) * rr0, 0.07 + rng() * 0.2, cz + Math.sin(a) * rr0, rng() * 1.2, rng() * TAU, rng() * 0.8, 0.8 + rng() * 0.7, 0.8 + rng() * 0.6, 0.8 + rng() * 0.7), brickPalette[Math.floor(rng() * brickPalette.length)]);
    }
  }
  // collidable debris piles
  addRubblePile(6.3, 61.5, 0.85, 16, 11);
  addAabb(5.55, 7.0, 0, 0.9, 60.75, 62.25, 'rubble');
  addRubblePile(-16.2, 18.7, 0.8, 15, 10);
  addAabb(-16.95, -15.45, 0, 0.85, 17.95, 19.45, 'rubble');
  addRubblePile(-6.35, -14.65, 0.82, 16, 11);
  addAabb(-7.05, -5.65, 0, 0.85, -15.35, -13.95, 'rubble');
  addRubblePile(-10.9, -49.8, 0.78, 15, 10);
  addAabb(-11.6, -10.2, 0, 0.82, -50.55, -49.05, 'rubble');
  // visual-only piles tucked against walls / graves
  addRubblePile(-6.45, 63.8, 0.6, 8, 6);
  addRubblePile(6.45, 54.2, 0.55, 8, 5);
  addRubblePile(6.45, 42.2, 0.55, 7, 5);
  addRubblePile(-6.45, 39.2, 0.5, 7, 5);
  addRubblePile(-6.45, 33.8, 0.55, 7, 5);
  addRubblePile(6.45, 32.6, 0.55, 7, 5);
  addRubblePile(16.3, 20.2, 0.58, 8, 5);
  addRubblePile(-16.3, 23.4, 0.55, 8, 5);
  addRubblePile(6.45, -3.9, 0.52, 7, 5);
  addRubblePile(-6.45, -15.8, 0.55, 7, 5);
  addRubblePile(6.45, -18.2, 0.5, 7, 5);
  addRubblePile(-11.45, -43.2, 0.55, 8, 5);
  addRubblePile(11.35, -45.7, 0.55, 8, 5);
  addRubblePile(11.2, -38.5, 0.5, 7, 5);
  addRubblePile(-11.2, -37.0, 0.55, 8, 5);
  // loose bricks along kerbs, plaza & churchyard
  const looseBricks = low ? 40 : 86;
  for (let i = 0; i < looseBricks; i++) {
    const zone = rng();
    let x, z;
    if (zone < 0.38) {
      const s = rng() > 0.5 ? 1 : -1;
      z = 32 + rng() * 36;
      x = s * (5.5 + rng() * 1.2);
    } else if (zone < 0.7) {
      const s = rng() > 0.5 ? 1 : -1;
      z = -26 + rng() * 30;
      x = s * (5.5 + rng() * 1.2);
    } else if (zone < 0.86) {
      x = (rng() - 0.5) * 31;
      z = 7 + rng() * 22;
    } else {
      x = (rng() - 0.5) * 21;
      z = -52 + rng() * 18;
    }
    pushInst(inst.bricks, M(x, 0.07 + rng() * 0.06, z, 0, rng() * TAU, rng() * 0.5, 0.7 + rng() * 0.7, 0.7 + rng() * 0.5, 0.7 + rng() * 0.6), brickPalette[Math.floor(rng() * brickPalette.length)]);
  }
  // splintered timber in collapsed corners / alley mouths
  const splinterCols = [0x9c8568, 0x8a7459, 0xb09674];
  pushInst(inst.beams, M(7.5, 0.45, 44.5, 0.1, 0.4, 0.55, 2.0, 0.14, 0.2), splinterCols[0]);
  pushInst(inst.beams, M(-7.9, 0.4, 56.2, 0.12, -0.5, 0.45, 1.8, 0.12, 0.18), splinterCols[2]);
  pushInst(inst.beams, M(-8.6, 0.42, -13.7, 0.15, 0.5, 0.5, 2.2, 0.14, 0.2), splinterCols[1]);
  pushInst(inst.beams, M(-16.0, 0.36, 18.9, 0.1, -0.6, 0.45, 1.8, 0.12, 0.18), splinterCols[0]);
  pushInst(inst.beams, M(11.0, 0.36, -45.9, 0.15, 0.55, 0.45, 1.8, 0.12, 0.18), splinterCols[2]);
  pushInst(inst.beams, M(-10.8, 0.32, -49.9, 0.1, -0.4, 0.4, 1.7, 0.12, 0.18), splinterCols[1]);
  pushInst(inst.beams, M(-6.4, 0.36, -14.7, 0.2, 0.35, 0.55, 2.0, 0.14, 0.2), splinterCols[0]);

  // ================================================================== graveyard: headstones, crosses, trees, iron gate piers
  function addGrave(x, z, rot, cross = false, s = 1) {
    const col = [0x9a958a, 0x8b867b, 0x7e786d, 0xa9a396, 0x8f8a80][Math.floor(rng() * 5)];
    if (cross) pushInst(inst.graveCrosses, M(x, 0, z, (rng() - 0.5) * 0.1, rot, (rng() - 0.5) * 0.12, s, s, s), col);
    else pushInst(inst.graves, M(x, 0, z, (rng() - 0.5) * 0.12, rot, (rng() - 0.5) * 0.16, s, s, s), col);
    addAabbC(x, z, 0.34, 0.26, 0, 1.32 * s, 'grave');
  }
  {
    const west = [[-11.3, -48.0, 0, 1], [-10.2, -46.7, 2, 1], [-11.2, -45.4, 3, 1], [-10.1, -42.0, 4, 1], [-11.3, -40.6, 5, 1], [-10.2, -39.2, 6, 1], [-11.1, -36.2, 7, 1], [-10.0, -34.8, 8, 1], [-11.2, -33.4, 9, 0]];
    const east = [[11.3, -47.4, 3, 1], [10.1, -46.2, 5, 1], [11.15, -44.8, 7, 1], [10.0, -43.6, 2, 1], [11.2, -40.2, 8, 1], [10.1, -38.9, 4, 1], [11.3, -35.8, 6, 1], [10.0, -34.5, 1, 1], [11.25, -33.2, 9, 0]];
    for (const [x, z, h, c] of west) addGrave(x, z, 0.08 * ((h % 5) - 2), c === 1, 0.92 + (h % 4) * 0.07);
    for (const [x, z, h, c] of east) addGrave(x, z, 0.08 * ((h % 5) - 2), c === 1, 0.92 + (h % 4) * 0.07);
    // low stone kerbs outlining the two cemetery beds
    for (const s of [-1, 1]) {
      const ex = s * 10.75;
      const k1 = addBox(0.18, 0.16, 5.4, mats.trim, ex - 1.0 * s, 0.08, -46.0, root, false, true);
    }
  }

  function addDeadTree(x, z, height, seed, solid = true) {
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
    if (solid) addAabbC(x, z, 0.3, 0.3, 0, 2.6, 'tree');
    return g;
  }
  function addCypress(x, z, height, solid = false) {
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
    if (solid) addAabbC(x, z, 0.28, 0.28, 0, 2.2, 'tree');
    return g;
  }
  addDeadTree(7.32, 43.95, 6.4, 801, true);          // east yard
  addDeadTree(-7.22, 51.98, 6.0, 802, true);         // west yard
  addDeadTree(-11.3, -57.3, 7.6, 803, true);         // west church lane dead-end
  addDeadTree(11.45, -57.4, 7.0, 804, true);         // east lane corner
  addDeadTree(-13.6, -46.6, 9.2, 805, false);        // outside boundary wall
  addDeadTree(15.2, -43.8, 7.8, 806, false);
  addCypress(-11.25, -52.4, 10.2, true);
  addCypress(11.35, -33.2, 9.4, true);
  addCypress(-11.5, -82.4, 11.5, false);
  addCypress(10.6, -83.0, 10.6, false);
  addCypress(-9.2, 77.4, 12.0, false);
  addCypress(8.8, 77.9, 11.2, false);
  addCypress(19.4, 52.0, 11.0, false);
  addCypress(-19.8, 68.0, 11.5, false);

  // iron lamp posts by the church approach (warm pools at the ridge)
  for (const [lx, lz] of [[-8.3, -50.4], [8.3, -50.4]]) {
    const g = new THREE.Group();
    g.position.set(lx, 0, lz);
    root.add(g);
    addCyl(0.24, 0.34, 0.24, 8, mats.iron, 0, 0.12, 0, g);
    addCyl(0.055, 0.085, 3.0, 8, mats.iron, 0, 1.74, 0, g);
    addCyl(0.08, 0.08, 0.09, 8, mats.iron, 0, 2.95, 0, g);
    addBox(0.56, 0.055, 0.06, mats.iron, 0.22 * (lx < 0 ? 1 : -1), 3.16, 0, g);
    const dx = 0.48 * (lx < 0 ? 1 : -1);
    addBox(0.035, 0.2, 0.035, mats.iron, dx, 3.06, 0, g, false, false);
    addBox(0.24, 0.05, 0.24, mats.iron, dx, 2.96, 0, g, false, false);
    addBox(0.16, 0.26, 0.16, LAMP, dx, 2.8, 0, g, false, false);
    for (const [ax, az] of [[-0.1, -0.1], [0.1, -0.1], [-0.1, 0.1], [0.1, 0.1]]) addBox(0.025, 0.3, 0.025, mats.iron, dx + ax, 2.8, az, g, false, false);
    addBox(0.2, 0.04, 0.2, mats.iron, dx, 2.65, 0, g, false, false);
    addAabbC(lx, lz, 0.2, 0.2, 0, 3.2, 'lamp');
    glowSpots.push({ x: lx + dx, y: 2.8, z: lz, size: 2.3, color: 0xffb45e, opacity: 0.52 });
  }

  // ================================================================== wall posters & ivy (storytelling details)
  addPoster('curfew', 1.05, 1.6, -6.74, 2.75, 62.6, Math.PI / 2);
  addPoster('recruit', 1.1, 1.65, 6.74, 2.65, 53.6, -Math.PI / 2);
  addPoster('market', 1.05, 1.6, -6.74, 2.7, 35.2, Math.PI / 2);
  addPoster('curfew', 1.1, 1.65, -14.9, 3.05, 29.94, Math.PI);
  addPoster('recruit', 1.15, 1.7, 14.8, 3.05, 29.94, Math.PI);
  addPoster('market', 1.2, 1.8, -16.93, 3.1, 22.4, Math.PI / 2);
  addPoster('warden', 1.1, 1.65, 16.93, 3.0, 25.8, -Math.PI / 2);
  addPoster('curfew', 1.05, 1.55, 6.93, 2.9, -1.2, -Math.PI / 2);
  addPoster('recruit', 1.05, 1.6, -6.93, 2.9, -6.4, Math.PI / 2);
  addPoster('warden', 1.05, 1.6, 6.93, 2.9, -23.0, -Math.PI / 2);
  addPoster('market', 1.05, 1.6, -6.93, 2.9, -20.6, Math.PI / 2);

  addIvy(-6.74, 4.6, 64.6, 1.5, 3.2, Math.PI / 2);
  addIvy(6.74, 4.3, 63.4, 1.3, 2.8, -Math.PI / 2);
  addIvy(-6.74, 4.9, 47.4, 1.5, 3.2, Math.PI / 2);
  addIvy(6.74, 4.6, 49.4, 1.4, 3.0, -Math.PI / 2);
  addIvy(-16.9, 5.0, 25.4, 1.7, 3.2, Math.PI / 2);
  addIvy(16.9, 4.7, 12.4, 1.5, 3.4, -Math.PI / 2);
  addIvy(-6.9, 4.4, 1.8, 1.3, 3.0, Math.PI / 2);
  addIvy(6.9, 4.6, -10.4, 1.4, 3.0, -Math.PI / 2);
  addIvy(6.9, 4.9, -25.6, 1.2, 2.8, -Math.PI / 2);
  addIvy(-8.86, 4.9, -56.4, 1.4, 4.0, -Math.PI / 2);
  addIvy(8.86, 6.2, -60.6, 1.4, 3.6, Math.PI / 2);
  addIvy(16.92, 5.2, 9.2, 1.3, 3.0, -Math.PI / 2);
  addIvy(-6.74, 4.5, 30.7, 1.3, 2.8, Math.PI / 2);

  // ================================================================== distant skyline, ruins & chimneys (vista layers)
  {
    const farGroup = new THREE.Group();
    farGroup.name = 'far-skyline';
    root.add(farGroup);
    // distant silhouettes get a hazy masonry texture so nearby "beyond the wall" ruins don't read as flat grey blocks
    const farStoneMat = new THREE.MeshStandardMaterial({ map: clonedTex(TEX.stone, 3.2, 2.4), color: 0x9c9383, roughness: 1 });
    const farPlasterMat = new THREE.MeshStandardMaterial({ map: clonedTex(TEX.plaster, 3, 2), color: 0x8e8576, roughness: 1 });
    function farBlock(x, z, w, d, h, roofH = 0, yaw = 0) {
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      g.rotation.y = yaw;
      farGroup.add(g);
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), (Math.round(x + z) % 3 === 0) ? farPlasterMat : farStoneMat);
      b.position.y = h / 2;
      g.add(b);
      // simple gable roof
      if (roofH > 0) {
        const r = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 4), mats.farRoof);
        r.rotation.y = Math.PI / 4;
        r.scale.set(w * 0.74, roofH, d * 0.74);
        r.position.y = h + roofH / 2;
        g.add(r);
      }
      return g;
    }
    function farTower(x, z, w, h, spireH, yaw = 0) {
      const g = farBlock(x, z, w, w, h, 0, yaw);
      const sp = new THREE.Mesh(new THREE.ConeGeometry(w * 0.72, spireH, 4), mats.farRoof);
      sp.rotation.y = Math.PI / 4;
      sp.position.y = h + spireH / 2;
      g.add(sp);
      for (const s of [-1, 1]) {
        const o = new THREE.Mesh(new THREE.BoxGeometry(w * 0.16, h * 0.09, 0.2), mats.farDark);
        o.position.set(s * w * 0.2, h - 2.2, w / 2 + 0.03);
        g.add(o);
      }
      return g;
    }
    // west: a ruined sister belfry beyond the churchyard wall
    farTower(-27.6, -66.4, 7.0, 24.0, 9.5, 0.15);
    farBlock(-28.4, -73.5, 13.0, 9.0, 11.0, 3.4, 0.15);
    farBlock(-29.2, -55.6, 9.0, 8.0, 9.0, 3.0, 0.1);
    // south of the village: fading town roofs & a watch tower
    farBlock(12.5, 86.0, 14.0, 9.0, 10.0, 3.2);
    farBlock(-3.0, 90.0, 12.0, 9.0, 11.5, 3.6);
    farBlock(-18.0, 86.5, 12.0, 9.0, 10.0, 3.2);
    farTower(24.5, 80.0, 6.0, 19.0, 9.0, 0.2);
    farTower(-26.0, 58.0, 6.5, 17.5, 8.0, 0.3);
    farBlock(-28.0, 42.0, 10.0, 9.0, 10.5, 3.2, 0.1);
    // east: foundry chimney + warehouses behind the market
    farBlock(26.5, -9.5, 11.0, 9.0, 11.0, 3.6, 0.1);
    farBlock(28.5, 2.5, 9.0, 8.0, 12.0, 3.2);
    farBlock(30.5, -9.5, 4.4, 4.4, 22.0, 0, 0.1);
    farBlock(30.5, -9.5, 5.0, 5.0, 1.2, 0, 0.1).position.y = 22.0;
    farBlock(28.0, 34.0, 11.0, 9.0, 11.0, 3.4);
    farBlock(29.5, 47.0, 9.0, 8.0, 12.5, 3.8);
    farBlock(20.0, 32.0, 8.0, 8.0, 9.5, 3.0);
    // south-west blocks beyond the market & street
    farBlock(-28.0, 22.0, 10.0, 11.0, 11.0, 3.4);
    farBlock(-29.0, 2.0, 9.0, 10.0, 12.0, 3.6);
    farTower(-28.5, -26.0, 6.0, 17.0, 8.0, -0.2);
    farBlock(-25.5, -39.0, 11.0, 8.0, 10.0, 3.2);
    farBlock(-19.5, 36.5, 9.0, 8.0, 9.0, 3.0);
    // north beyond the church: abbey ruins
    farBlock(13.0, -103.0, 16.0, 10.0, 12.0, 4.0);
    farTower(23.0, -108.0, 6.5, 21.0, 8.0, -0.1);
    farBlock(-10.0, -106.0, 14.0, 9.0, 10.0, 3.5);
    farBlock(-21.0, -97.0, 9.0, 8.0, 13.0, 3.0);
    farBlock(4.0, -112.0, 10.0, 8.0, 14.0, 3.6, -0.1);
  }
  const farOrigins = [
    new THREE.Vector3(-24.0, 26.2, -66.0),
    new THREE.Vector3(30.5, 22.6, -9.5),
    new THREE.Vector3(-14.0, 9.4, 86.0),
    new THREE.Vector3(18.0, 20.0, -103.0),
    new THREE.Vector3(-27.0, 14.5, 28.0),
  ];

  // ================================================================== warm glow sprites (lanterns, candles, caches, stalls)
  {
    const cacheMat = {};
    for (const gs of glowSpots) {
      const key = gs.color + '_' + gs.opacity;
      let mat = cacheMat[key];
      if (!mat) {
        mat = new THREE.SpriteMaterial({ map: TEX.glow, color: gs.color, transparent: true, opacity: gs.opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false });
        cacheMat[key] = mat;
      }
      const sp = new THREE.Sprite(mat);
      sp.position.set(gs.x, gs.y, gs.z);
      sp.scale.set(gs.size, gs.size, 1);
      sp.renderOrder = 6;
      root.add(sp);
    }
  }

  // ================================================================== flush all instanced props
  function makeInstanced(list, geo, mat, cast = false, receive = false, name = '') {
    if (!list.length) return null;
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    for (let i = 0; i < list.length; i++) {
      im.setMatrixAt(i, list[i].m);
      if (list[i].c) im.setColorAt(i, list[i].c);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = !!cast;
    im.receiveShadow = !!receive;
    im.name = name;
    root.add(im);
    return im;
  }
  {
    const unitBox = new THREE.BoxGeometry(1, 1, 1);
    const sandbagGeo = new THREE.CapsuleGeometry(0.27, 0.42, 3, 7);
    const rockGeo = new THREE.DodecahedronGeometry(0.32, 0);
    const brickGeo = new THREE.BoxGeometry(0.36, 0.16, 0.2);
    const insulMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, metalness: 0.1 });
    const arcGeo = new THREE.TorusGeometry(0.62, 0.085, 4, 10, Math.PI);
    const poleGeo = new THREE.CylinderGeometry(0.11, 0.17, 1, 7);
    const insulGeo = new THREE.CylinderGeometry(0.06, 0.075, 0.16, 6);
    const produceMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, flatShading: true });
    const hayGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.85, 9);
    const hayMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true });
    const buntGeo = new THREE.BufferGeometry();
    buntGeo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0, -1.0, 0], 3));
    buntGeo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
    buntGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0.5, 0], 2));
    const graveShape = new THREE.Shape();
    graveShape.moveTo(-0.33, 0);
    graveShape.lineTo(-0.33, 0.72);
    graveShape.absarc(0, 0.72, 0.33, Math.PI, 0, true);
    graveShape.lineTo(0.33, 0);
    graveShape.closePath();
    const graveGeo = new THREE.ExtrudeGeometry(graveShape, { depth: 0.16, bevelEnabled: false, steps: 1, curveSegments: 8 });
    graveGeo.translate(0, 0, -0.08);
    const graveCrossGeo = mergeGeometries([
      new THREE.BoxGeometry(0.16, 1.28, 0.14).translate(0, 0.64, 0),
      new THREE.BoxGeometry(0.64, 0.16, 0.14).translate(0, 0.9, 0),
      new THREE.BoxGeometry(0.52, 0.14, 0.32).translate(0, 0.07, 0),
    ], false);
    const patchGeo = new THREE.PlaneGeometry(1, 1);
    const candleStickGeo = new THREE.CylinderGeometry(0.04, 0.05, 0.36, 6);
    const candleFlameGeo = new THREE.ConeGeometry(0.04, 0.13, 6);
    const pipeGeo = new THREE.CylinderGeometry(0.055, 0.065, 1, 8);
    const produceGeo = new THREE.SphereGeometry(0.12, 7, 5);
    makeInstanced(inst.archDark, archGeo, mats.dark, false, false, 'openings-dark');
    makeInstanced(inst.archLit, archGeo, mats.lit, false, false, 'openings-lit');
    makeInstanced(inst.archWood, archGeo, mats.woodDoor, false, false, 'doors-wood');
    makeInstanced(inst.churchGlass, archGeo, mats.stained, false, false, 'stained-glass');
    makeInstanced(inst.frameBox, unitBox, mats.trim, true, true, 'stone-trim');
    makeInstanced(inst.frameArc, arcGeo, mats.trim, true, false, 'stone-arches');
    makeInstanced(inst.mullion, unitBox, mats.woodDark, false, false, 'window-bars');
    makeInstanced(inst.boards, unitBox, mats.woodInstance, true, false, 'window-boards');
    makeInstanced(inst.shutters, unitBox, mats.woodInstance, true, false, 'shutters');
    makeInstanced(inst.beams, unitBox, mats.woodInstance, true, true, 'timber');
    makeInstanced(inst.ironBars, unitBox, mats.iron, true, false, 'ironwork');
    makeInstanced(inst.sandbags, sandbagGeo, mats.sandbag, true, true, 'sandbags');
    makeInstanced(inst.rocks, rockGeo, mats.rock, castShadows, true, 'rubble-rocks');
    makeInstanced(inst.bricks, brickGeo, mats.brickLoose, false, true, 'rubble-bricks');
    makeInstanced(inst.crates, unitBox, mats.crate, true, true, 'crates');
    makeInstanced(inst.poleBodies, poleGeo, mats.pole, true, false, 'telegraph-poles');
    makeInstanced(inst.poleArms, unitBox, mats.woodInstance, true, false, 'pole-crossarms');
    makeInstanced(inst.insulators, insulGeo, insulMat, false, false, 'insulators');
    makeInstanced(inst.chimneys, unitBox, mats.brickUnit, true, false, 'chimneys');
    makeInstanced(inst.chimneyCaps, unitBox, mats.trim, true, false, 'chimney-caps');
    makeInstanced(inst.graves, graveGeo, mats.graveStone, true, true, 'gravestones');
    makeInstanced(inst.graveCrosses, graveCrossGeo, mats.graveStone, true, true, 'grave-crosses');
    makeInstanced(inst.bunting, buntGeo, mats.bunting, false, false, 'bunting');
    makeInstanced(inst.pipes, pipeGeo, mats.brass, false, false, 'organ-pipes');
    makeInstanced(inst.produce, produceGeo, produceMat, false, true, 'market-produce');
    makeInstanced(inst.hay, unitBox, hayMat, false, false, 'flower-boxes');
    makeInstanced(inst.hayBales, hayGeo, hayMat, true, true, 'hay-bales');
    makeInstanced(inst.patches, patchGeo, mats.brickPatch, false, true, 'brick-patches');
    makeInstanced(inst.fenceBars, unitBox, mats.iron, false, false, 'churchyard-bars');
    makeInstanced(inst.candleSticks, candleStickGeo, mats.wax, false, false, 'candles');
    makeInstanced(inst.candleFlames, candleFlameGeo, mats.candleFlame, false, false, 'candle-flames');
  }

  // ================================================================== lights (total 8 incl. hemi + sun)
  const tankLight = new THREE.PointLight(0xff7b34, 30, 17, 2);
  tankLight.position.copy(fireState.tankSpot).add(new THREE.Vector3(0, 0.35, 0));
  root.add(tankLight);
  const marketLight = new THREE.PointLight(0xff7b34, 26, 16, 2);
  marketLight.position.copy(fireState.truckSpot).add(new THREE.Vector3(0, 0.4, 0));
  root.add(marketLight);
  const streetLight = new THREE.PointLight(0xff8a3a, 14, 12, 2);
  streetLight.position.set(5.95, 1.9, -16.6);
  root.add(streetLight);
  const naveLightA = new THREE.PointLight(0xffb066, 38, 24, 2);
  naveLightA.position.set(0, 8.6, -62.4);
  root.add(naveLightA);
  const naveLightB = new THREE.PointLight(0xffb066, 42, 21, 2);
  naveLightB.position.set(0, 6.5, -73.6);
  root.add(naveLightB);
  const zoneLight = new THREE.PointLight(0xffb24a, 0, 24, 2);
  zoneLight.position.set(0, 2.4, 18);
  root.add(zoneLight);

  // ================================================================== fire / smoke / ash particle pools
  const smoke = createParticleSystem(root, { count: low ? 84 : 184, texture: TEX.smoke, additive: false, opacity: 0.94, maxSize: 280, renderOrder: 7 });
  const embers = createParticleSystem(root, { count: low ? 46 : 98, texture: TEX.ember, additive: true, opacity: 1, maxSize: 90, renderOrder: 8 });
  const farSmoke = createParticleSystem(root, { count: low ? 46 : 80, texture: TEX.smoke, additive: false, opacity: 0.9, maxSize: 390, renderOrder: 6 });
  const ash = createAshSystem(root, low ? 48 : 108, TEX.ash);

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
  addFlame(fireState.tank.x, fireState.tank.y + 0.42, fireState.tank.z, 2.35, 0.3, 0xffb25e);
  addFlame(fireState.tank.x - 0.5, fireState.tank.y + 0.15, fireState.tank.z + 0.35, 1.5, 1.9, 0xff9948);
  addFlame(fireState.tank.x + 0.5, fireState.tank.y + 0.25, fireState.tank.z + 0.15, 1.25, 3.3, 0xffbe70);
  addFlame(fireState.truck.x, fireState.truck.y + 0.42, fireState.truck.z, 2.15, 0.6, 0xffb25e);
  addFlame(fireState.truck.x - 0.45, fireState.truck.y + 0.15, fireState.truck.z + 0.25, 1.35, 2.2, 0xff9948);
  addFlame(fireState.truck.x + 0.45, fireState.truck.y + 0.2, fireState.truck.z - 0.1, 1.0, 3.8, 0xffbe70);
  addFlame(fireState.barrel.x, 1.72, fireState.barrel.z, 1.3, 0.7, 0xffab55);
  addFlame(fireState.barrel.x + 0.07, 1.5, fireState.barrel.z + 0.05, 0.82, 2.5, 0xffc070);

  const fx = { tankSmoke: 0, truckSmoke: 0, barrelSmoke: 0, tankEmber: 0, truckEmber: 0, barrelEmber: 0, far: 0 };
  function emitBigSmoke(origin, preAge = 0, k = 1) {
    const life = 3.2 + Math.random() * 2.4;
    smoke.spawn({
      x: origin.x + (Math.random() - 0.5) * 0.8,
      y: origin.y + (Math.random() - 0.5) * 0.35,
      z: origin.z + (Math.random() - 0.5) * 0.7,
      vx: (0.55 + Math.random() * 0.85) * k,
      vy: 0.9 + Math.random() * 0.85,
      vz: 0.2 + Math.random() * 0.55,
      life,
      size0: 0.75 + Math.random() * 0.5,
      size1: (3.8 + Math.random() * 2.1) * k,
      cr: 0.062 + Math.random() * 0.04, cg: 0.055 + Math.random() * 0.035, cb: 0.048 + Math.random() * 0.03,
      dr: 0.12, dg: 0.105, db: 0.086,
      a0: 0.5 + Math.random() * 0.22,
      fadeIn: 0.3, fadePow: 1.5, drag: 0.16, grav: 0.2,
    }, preAge);
  }
  function emitBarrelSmoke(preAge = 0) {
    const life = 2.0 + Math.random() * 1.6;
    smoke.spawn({
      x: fireState.barrel.x + (Math.random() - 0.5) * 0.36,
      y: 1.35 + Math.random() * 0.3,
      z: fireState.barrel.z + (Math.random() - 0.5) * 0.36,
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
      x: o.x + (Math.random() - 0.5) * 1.2,
      y: o.y + Math.random() * 1.2,
      z: o.z + (Math.random() - 0.5) * 1.2,
      vx: 0.7 + Math.random() * 0.8,
      vy: 2.5 + Math.random() * 1.3,
      vz: 0.18 + Math.random() * 0.4,
      life,
      size0: 2.6 + Math.random() * 1.2,
      size1: 11.0 + Math.random() * 4.5,
      cr: 0.08 + Math.random() * 0.04, cg: 0.072 + Math.random() * 0.035, cb: 0.062 + Math.random() * 0.03,
      dr: 0.17, dg: 0.15, db: 0.128,
      a0: 0.42 + Math.random() * 0.16,
      fadeIn: 1.1, fadePow: 0.85, drag: 0.06, grav: 0.06,
    }, preAge);
  }
  function emitEmber(origin, preAge = 0, k = 1) {
    embers.spawn({
      x: origin.x + (Math.random() - 0.5) * 0.85,
      y: origin.y + 0.15 + Math.random() * 0.4,
      z: origin.z + (Math.random() - 0.5) * 0.75,
      vx: 0.25 + Math.random() * 0.9,
      vy: 0.9 + Math.random() * 2.0,
      vz: 0.1 + Math.random() * 0.6,
      life: 0.45 + Math.random() * 0.75,
      size0: (0.13 + Math.random() * 0.24) * k, size1: 0.02,
      cr: 1.0, cg: 0.64, cb: 0.26, dr: 0.9, dg: 0.2, db: 0.05,
      a0: 0.95, fadeIn: 0.03, fadePow: 1.15, drag: 0.5, grav: 0.35,
    }, preAge);
  }
  function prewarmFx() {
    for (let i = 0; i < (low ? 9 : 16); i++) emitBigSmoke(fireState.tankSmoke, Math.random() * 3.9, 1.0);
    for (let i = 0; i < (low ? 7 : 12); i++) emitBigSmoke(fireState.truckSmoke, Math.random() * 3.9, 0.92);
    for (let i = 0; i < 4; i++) emitBarrelSmoke(Math.random() * 2.5);
    for (let i = 0; i < (low ? 10 : 22); i++) emitFarSmoke(Math.random() * 6.2, i % farOrigins.length);
    for (let i = 0; i < (low ? 5 : 10); i++) emitEmber(fireState.tank, Math.random() * 0.7, 1);
    for (let i = 0; i < (low ? 4 : 8); i++) emitEmber(fireState.truck, Math.random() * 0.7, 1);
    for (let i = 0; i < 3; i++) emitEmber(fireState.barrel, Math.random() * 0.5, 0.8);
    smoke.update(0.0001);
    farSmoke.update(0.0001);
    embers.update(0.0001);
  }
  prewarmFx();

  // ================================================================== capture zones (three subtle rings + slim pillars)
  const zoneFx = {};
  {
    const defs = [
      { id: 'market', def: ZONES.market, pr: 6.0, axis: false, ph: 8.0 },
      { id: 'ridge', def: ZONES.ridge, pr: 5.0, axis: false, ph: 7.6 },
      { id: 'tower', def: ZONES.tower, pr: 5.0, axis: true, ph: 6.6 },
    ];
    for (const zd of defs) {
      const z = zd.def;
      const r = z.radius;
      const g = new THREE.Group();
      g.position.set(z.x, 0, z.z);
      g.visible = false;
      g.name = 'zone-' + zd.id;
      root.add(g);
      const mOuter = new THREE.MeshBasicMaterial({ color: 0xffb95c, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
      const mInner = mOuter.clone();
      const mDisc = new THREE.MeshBasicMaterial({ color: 0xffb95c, transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
      const mBeam = new THREE.MeshBasicMaterial({ map: TEX.beam, color: 0xffb95c, transparent: true, opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
      const mCore = new THREE.MeshBasicMaterial({ color: 0xffd28a, transparent: true, opacity: 0.24, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false });
      const mPillar = new THREE.MeshBasicMaterial({ map: TEX.beam, color: 0xffb95c, transparent: true, opacity: 0.42, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false });
      const mTick = new THREE.MeshBasicMaterial({ color: 0xffd08a, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false });
      const ringOuter = new THREE.Mesh(new THREE.RingGeometry(r - 0.28, r, 72), mOuter);
      ringOuter.rotation.x = -Math.PI / 2;
      ringOuter.position.y = 0.06;
      g.add(ringOuter);
      const ringInner = new THREE.Mesh(new THREE.RingGeometry(r - 0.72, r - 0.64, 64), mInner);
      ringInner.rotation.x = -Math.PI / 2;
      ringInner.position.y = 0.065;
      g.add(ringInner);
      const disc = new THREE.Mesh(new THREE.CircleGeometry(r - 0.06, 48), mDisc);
      disc.rotation.x = -Math.PI / 2;
      disc.position.y = 0.036;
      disc.renderOrder = 3;
      g.add(disc);
      const spin = new THREE.Group();
      g.add(spin);
      const ticks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.012, 0.09), mTick, 28);
      for (let i = 0; i < 28; i++) {
        const a = (i / 28) * TAU;
        ticks.setMatrixAt(i, M(Math.sin(a) * (r - 0.52), 0.075, Math.cos(a) * (r - 0.52), 0, a, 0, i % 7 === 0 ? 1.7 : 1, 1, 1));
      }
      ticks.instanceMatrix.needsUpdate = true;
      spin.add(ticks);
      // 4 slim corner light shafts
      const pillars = [];
      const pGeo = new THREE.CylinderGeometry(0.035, 0.11, 1, 8, 1, true);
      const heights = [0.86, 1.02, 0.93, 1.08];
      for (let i = 0; i < 4; i++) {
        const a = (zd.axis ? i * Math.PI / 2 : Math.PI / 4 + i * Math.PI / 2);
        const sy = heights[i] * (zd.ph / 7.6);
        const p = new THREE.Mesh(pGeo, mPillar);
        p.scale.y = sy;
        p.position.set(Math.sin(a) * zd.pr, (zd.ph * heights[i]) / 2, Math.cos(a) * zd.pr);
        p.renderOrder = 4;
        g.add(p);
        pillars.push(p);
      }
      // barely-there soft centre haze + a slim beacon line
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.62, zd.ph * 1.35, 20, 1, true), mBeam);
      beam.position.y = zd.ph * 0.675;
      beam.renderOrder = 4;
      g.add(beam);
      const core = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.05, zd.ph * 1.1, 8, 1, true), mCore);
      core.position.y = zd.ph * 0.55;
      core.renderOrder = 4;
      g.add(core);
      zoneFx[zd.id] = { id: zd.id, def: z, group: g, mats: { outer: mOuter, inner: mInner, disc: mDisc, beam: mBeam, core: mCore, pillar: mPillar, tick: mTick }, ringOuter, ringInner, beam, core, spin, pillars };
    }
  }
  let activeZone = null;
  let activeMode = 'capture';
  let activeRef = null;
  function zoneColors(mode) {
    if (mode === 'hold') return { base: 0xffa23c, core: 0xffc070, tick: 0xffc070, light: 0xffa040 };
    if (mode === 'boss') return { base: 0xff7a4e, core: 0xffb27a, tick: 0xffb07a, light: 0xff8a52 };
    return { base: 0xffb95c, core: 0xffd28a, tick: 0xffd08a, light: 0xffb24a };
  }
  function setActiveZone(zoneId, mode = 'capture') {
    let id = zoneId;
    if (id === true) id = 'ridge';
    if (id === false || id === undefined || id === null || id === 'off') id = null;
    if (!id || !zoneFx[id]) {
      for (const k in zoneFx) zoneFx[k].group.visible = false;
      activeZone = null;
      activeMode = 'capture';
      activeRef = null;
      zoneLight.intensity = 0;
      return;
    }
    const modeN = mode === 'hold' || mode === 'boss' ? mode : 'capture';
    for (const k in zoneFx) zoneFx[k].group.visible = (k === id);
    activeZone = id;
    activeMode = modeN;
    activeRef = zoneFx[id];
    const c = zoneColors(modeN);
    const M = activeRef.mats;
    M.outer.color.setHex(c.base);
    M.inner.color.setHex(c.base);
    M.disc.color.setHex(c.base);
    M.beam.color.setHex(c.base);
    M.pillar.color.setHex(c.base);
    M.core.color.setHex(c.core);
    M.tick.color.setHex(c.tick);
    M.outer.opacity = 0.42;
    M.inner.opacity = 0.36;
    M.disc.opacity = 0.09;
    M.beam.opacity = 0.06;
    M.core.opacity = 0.24;
    M.pillar.opacity = 0.42;
    M.tick.opacity = 0.62;
    zoneLight.color.setHex(c.light);
    zoneLight.position.set(activeRef.def.x, 2.4, activeRef.def.z);
    zoneLight.intensity = modeN === 'hold' ? 15 : modeN === 'boss' ? 17 : 11;
  }

  // ================================================================== spawn points
  const P = (x, z) => ({ x, z });
  const spawnPoints = {
    village: [P(1.4, 54.4), P(3.8, 51.8), P(-2.4, 45.2), P(2.4, 43.6), P(-4.4, 40.0), P(2.0, 40.2)],
    marketDefenders: [P(-6.6, 22.1), P(7.2, 21.7), P(-7.7, 14.8), P(6.3, 17.0)],
    marketWaves: [
      [P(-5.0, 28.9), P(5.0, 29.0), P(1.8, 27.6)],
      [P(-19.2, 16.9), P(19.2, 20.2), P(11.6, 28.4)],
    ],
    street: [P(2.2, 4.4), P(-2.0, 0.6), P(1.6, -3.4), P(-1.4, -8.8), P(1.6, -15.0), P(-1.8, -21.6)],
    ridgeDefenders: [P(-6.6, -46.2), P(5.5, -47.9), P(2.4, -44.9)],
    ridgeWaves: [
      [P(-3.4, -32.2), P(3.6, -32.0), P(0.4, -34.8)],
      [P(-2.0, -21.2), P(1.4, -24.8), P(0.3, -28.6)],
    ],
    towerElites: [P(-5.4, -62.4), P(5.4, -62.4), P(-5.4, -69.6), P(5.4, -69.6)],
    towerBoss: P(0, -74.4),
    towerWave: [P(-1.6, -52.2), P(1.7, -52.0), P(10.3, -55.6), P(10.4, -52.6)],
  };

  // ================================================================== queries
  function raycast(origin, dir, maxDist = 220) {
    if (!origin || !dir) return null;
    let dx = dir.x, dy = dir.y, dz = dir.z;
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 1e-9)) return null;
    dx /= len; dy /= len; dz /= len;
    const limit = Number.isFinite(maxDist) ? Math.max(0, maxDist) : 220;
    if (!(limit > 0)) return null;
    const ox = origin.x, oy = origin.y, oz = origin.z;
    let best = limit;
    let bestTag = null;
    let bestKind = null;
    for (let i = 0; i < colliders.length + rayOnly.length; i++) {
      const c = i < colliders.length ? colliders[i] : rayOnly[i - colliders.length];
      let t0 = 0, t1 = best;
      if (Math.abs(dx) < 1e-9) { if (ox < c.minX || ox > c.maxX) continue; }
      else { let ta = (c.minX - ox) / dx, tb = (c.maxX - ox) / dx; if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; } if (ta > t0) t0 = ta; if (tb < t1) t1 = tb; if (t0 > t1) continue; }
      if (Math.abs(dy) < 1e-9) { if (oy < c.minY || oy > c.maxY) continue; }
      else { let ta = (c.minY - oy) / dy, tb = (c.maxY - oy) / dy; if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; } if (ta > t0) t0 = ta; if (tb < t1) t1 = tb; if (t0 > t1) continue; }
      if (Math.abs(dz) < 1e-9) { if (oz < c.minZ || oz > c.maxZ) continue; }
      else { let ta = (c.minZ - oz) / dz, tb = (c.maxZ - oz) / dz; if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; } if (ta > t0) t0 = ta; if (tb < t1) t1 = tb; if (t0 > t1) continue; }
      if (t0 < best) { best = t0; bestTag = c.tag; bestKind = 'world'; }
    }
    if (dy < -1e-7) {
      const tg = -oy / dy;
      if (tg >= 0 && tg < best) { best = tg; bestTag = 'ground'; bestKind = 'ground'; }
    }
    if (bestKind == null) return null;
    return { distance: best, point: new THREE.Vector3(ox + dx * best, oy + dy * best, oz + dz * best), tag: bestTag, kind: bestKind };
  }

  function segmentBlocked(a, b) {
    if (!a || !b) return false;
    const ax = a.x, ay = a.y, az = a.z;
    const dx = b.x - ax, dy = b.y - ay, dz = b.z - az;
    for (let i = 0; i < colliders.length + rayOnly.length; i++) {
      const c = i < colliders.length ? colliders[i] : rayOnly[i - colliders.length];
      let t0 = 0, t1 = 1;
      if (Math.abs(dx) < 1e-9) { if (ax < c.minX || ax > c.maxX) continue; }
      else { let ta = (c.minX - ax) / dx, tb = (c.maxX - ax) / dx; if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; } if (ta > t0) t0 = ta; if (tb < t1) t1 = tb; if (t0 > t1) continue; }
      if (Math.abs(dy) < 1e-9) { if (ay < c.minY || ay > c.maxY) continue; }
      else { let ta = (c.minY - ay) / dy, tb = (c.maxY - ay) / dy; if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; } if (ta > t0) t0 = ta; if (tb < t1) t1 = tb; if (t0 > t1) continue; }
      if (Math.abs(dz) < 1e-9) { if (az < c.minZ || az > c.maxZ) continue; }
      else { let ta = (c.minZ - az) / dz, tb = (c.maxZ - az) / dz; if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; } if (ta > t0) t0 = ta; if (tb < t1) t1 = tb; if (t0 > t1) continue; }
      if (t0 <= t1 && t1 > 0.001 && t0 < 0.999) return true;
    }
    return false;
  }

  // ================================================================== per-frame update
  let elapsed = 0;
  const RATES_HIGH = { tankSmoke: 15, truckSmoke: 12, barrelSmoke: 4, tankEmber: 26, truckEmber: 20, barrelEmber: 8, farSmoke: 5.0 };
  const RATES_LOW = { tankSmoke: 8, truckSmoke: 7, barrelSmoke: 2.5, tankEmber: 14, truckEmber: 11, barrelEmber: 5, farSmoke: 3.0 };
  function update(dt, time, playerPos) {
    const d = Number.isFinite(dt) ? clamp(dt, 0, 0.05) : 0.016;
    const t = Number.isFinite(time) ? time : (elapsed += d);

    // fire lights flicker
    tankLight.intensity = 32 * (0.8 + 0.2 * Math.sin(t * 11.3) + 0.12 * Math.sin(t * 23.7 + 1.3) + 0.07 * Math.sin(t * 5.1 + 0.4));
    marketLight.intensity = 27 * (0.78 + 0.22 * Math.sin(t * 10.1 + 1.1) + 0.13 * Math.sin(t * 21.3 + 0.2) + 0.06 * Math.sin(t * 4.3));
    streetLight.intensity = 14 * (0.78 + 0.22 * Math.sin(t * 9.7 + 2.0) + 0.14 * Math.sin(t * 19.3 + 0.4));
    naveLightA.intensity = 36 * (0.86 + 0.14 * Math.sin(t * 3.1 + 0.5));
    naveLightB.intensity = 42 * (0.82 + 0.18 * Math.sin(t * 4.7 + 1.7) + 0.06 * Math.sin(t * 13.1));

    for (const f of flames) {
      const k = 1 + 0.2 * Math.sin(t * 11 + f.phase) + 0.12 * Math.sin(t * 17.3 + f.phase * 2.1);
      f.sp.scale.set(f.base * k, f.base * f.aspect * (0.86 + 0.2 * Math.sin(t * 13.4 + f.phase)), 1);
      f.mat.opacity = 0.68 + 0.24 * Math.sin(t * 8.7 + f.phase * 1.3);
      f.sp.position.x = f.x + 0.07 * Math.sin(t * 7.1 + f.phase);
      f.sp.position.y = f.y + 0.09 * Math.sin(t * 5.3 + f.phase);
    }

    const rates = low ? RATES_LOW : RATES_HIGH;
    fx.tankSmoke += d * rates.tankSmoke;
    while (fx.tankSmoke >= 1) { fx.tankSmoke -= 1; emitBigSmoke(fireState.tankSmoke, 0, 1.0); }
    fx.truckSmoke += d * rates.truckSmoke;
    while (fx.truckSmoke >= 1) { fx.truckSmoke -= 1; emitBigSmoke(fireState.truckSmoke, 0, 0.92); }
    fx.barrelSmoke += d * rates.barrelSmoke;
    while (fx.barrelSmoke >= 1) { fx.barrelSmoke -= 1; emitBarrelSmoke(0); }
    fx.tankEmber += d * rates.tankEmber;
    while (fx.tankEmber >= 1) { fx.tankEmber -= 1; emitEmber(fireState.tank, 0, 1); }
    fx.truckEmber += d * rates.truckEmber;
    while (fx.truckEmber >= 1) { fx.truckEmber -= 1; emitEmber(fireState.truck, 0, 1); }
    fx.barrelEmber += d * rates.barrelEmber;
    while (fx.barrelEmber >= 1) { fx.barrelEmber -= 1; emitEmber(fireState.barrel, 0, 0.8); }
    fx.far += d * rates.farSmoke;
    while (fx.far >= 1) { fx.far -= 1; emitFarSmoke(0); }
    smoke.update(d);
    farSmoke.update(d);
    embers.update(d);
    ash.update(d, t, playerPos);

    for (const s of swayers) {
      s.mesh.rotation.x = s.baseX + Math.sin(t * 1.65 + s.phase) * s.amp;
      s.mesh.rotation.z = s.baseZ + Math.sin(t * 1.05 + s.phase * 1.7) * s.amp * 0.65;
    }

    // fountain water shimmer + ripples
    TEX.water.offset.x = (t * 0.013) % 1;
    TEX.water.offset.y = (t * 0.021) % 1;
    if (fireState.ripples) {
      for (const rp of fireState.ripples) {
        const k = (t * 0.3 + rp.phase) % 1;
        rp.mesh.scale.setScalar(0.55 + k * 2.7);
        rp.mesh.material.opacity = 0.2 * (1 - k);
      }
    }

    // active capture zone pulse (subtle, never a curtain)
    if (activeRef) {
      const speed = activeMode === 'hold' ? 4.2 : activeMode === 'boss' ? 4.8 : 2.7;
      const pulse = 0.5 + 0.5 * Math.sin(t * speed);
      const pulse2 = 0.5 + 0.5 * Math.sin(t * speed * 2 + 1.1);
      const zr = activeRef;
      zr.mats.outer.opacity = 0.28 + pulse * 0.26;
      zr.mats.inner.opacity = 0.2 + pulse2 * 0.24;
      zr.mats.disc.opacity = 0.035 + pulse * 0.055;
      zr.mats.beam.opacity = 0.035 + pulse * 0.05;
      zr.mats.core.opacity = 0.14 + pulse * 0.16;
      zr.mats.pillar.opacity = 0.3 + pulse * 0.22;
      zr.mats.tick.opacity = 0.42 + pulse2 * 0.25;
      const s = 1 + 0.016 * Math.sin(t * speed + 0.4);
      zr.ringOuter.scale.set(s, s, 1);
      zr.ringInner.scale.set(2 - s, 2 - s, 1);
      zr.beam.scale.set(1 + 0.05 * pulse, 1, 1 + 0.05 * pulse);
      zr.beam.rotation.y = t * 0.35;
      zr.spin.rotation.y = -t * 0.3;
      for (let i = 0; i < zr.pillars.length; i++) {
        const k = 0.9 + 0.1 * Math.sin(t * (2.8 + i * 0.37) + i * 1.7);
        zr.pillars[i].scale.x = k;
        zr.pillars[i].scale.z = k;
      }
      zoneLight.intensity = (activeMode === 'hold' ? 16 : activeMode === 'boss' ? 18 : 12) * (0.68 + 0.32 * pulse);
    }
  }

  // ================================================================== reset
  function reset() {
    smoke.clear();
    farSmoke.clear();
    embers.clear();
    ash.reset();
    fx.tankSmoke = 0; fx.truckSmoke = 0; fx.barrelSmoke = 0;
    fx.tankEmber = 0; fx.truckEmber = 0; fx.barrelEmber = 0; fx.far = 0;
    elapsed = 0;
    setActiveZone(null);
    prewarmFx();
    tankLight.intensity = 30;
    marketLight.intensity = 26;
    streetLight.intensity = 14;
    naveLightA.intensity = 38;
    naveLightB.intensity = 42;
    for (const s of swayers) {
      s.mesh.rotation.x = s.baseX;
      s.mesh.rotation.z = s.baseZ;
    }
    if (fireState.ripples) {
      for (const rp of fireState.ripples) {
        rp.mesh.scale.setScalar(0.55);
        rp.mesh.material.opacity = 0.2;
      }
    }
  }

  // ================================================================== static batching
  // Merge every opaque, non-instanced, non-animated mesh into one mesh per material.
  // Drops main-pass draw calls from ~1000 to ~45 while keeping shader variation and shadows.
  {
    const groups = new Map();
    root.updateMatrixWorld(true);
    const toRemove = [];
    root.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh) return;
      const mat = o.material;
      if (!mat || mat.transparent) return;
      if (mat.side === THREE.BackSide) return;
      if (o.name === 'cloth' || o.name === 'light-shaft') return;
      let p = o.parent;
      while (p && p !== root) {
        if (p.name && p.name.startsWith('zone-')) return;
        p = p.parent;
      }
      const g = o.geometry;
      if (!g || !g.attributes || !g.attributes.position) return;
      let grp = groups.get(mat.uuid);
      if (!grp) {
        grp = { mat, list: [], cast: false, receive: false };
        groups.set(mat.uuid, grp);
      }
      grp.cast = grp.cast || !!o.castShadow;
      grp.receive = grp.receive || !!o.receiveShadow;
      let gg = g.index ? g.toNonIndexed() : g.clone();
      for (const name of Object.keys(gg.attributes)) {
        if (name !== 'position' && name !== 'normal' && name !== 'uv') gg.deleteAttribute(name);
      }
      if (!gg.attributes.normal) gg.computeVertexNormals();
      if (!gg.attributes.uv) gg.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(gg.attributes.position.count * 2), 2));
      gg.morphAttributes = {};
      gg.clearGroups();
      gg.applyMatrix4(o.matrixWorld);
      grp.list.push(gg);
      toRemove.push(o);
    });
    for (const o of toRemove) if (o.parent) o.parent.remove(o);
    for (const grp of groups.values()) {
      let merged = null;
      try {
        merged = grp.list.length === 1 ? grp.list[0] : mergeGeometries(grp.list, false);
      } catch (err) {
        merged = null;
      }
      if (!merged) {
        for (const gg of grp.list) {
          const mm = new THREE.Mesh(gg, grp.mat);
          mm.castShadow = grp.cast;
          mm.receiveShadow = grp.receive;
          root.add(mm);
        }
        continue;
      }
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      const mm = new THREE.Mesh(merged, grp.mat);
      mm.castShadow = grp.cast;
      mm.receiveShadow = grp.receive;
      mm.name = 'batch-' + (grp.mat.name || grp.mat.uuid.slice(0, 6));
      root.add(mm);
    }
  }

  const result = {
    colliders,
    limits: { minX: LIMITS.minX, maxX: LIMITS.maxX, minZ: LIMITS.minZ, maxZ: LIMITS.maxZ },
    start: { x: START.x, z: START.z },
    zones: {
      market: { x: ZONES.market.x, z: ZONES.market.z, radius: ZONES.market.radius },
      ridge: { x: ZONES.ridge.x, z: ZONES.ridge.z, radius: ZONES.ridge.radius },
      tower: { x: ZONES.tower.x, z: ZONES.tower.z, radius: ZONES.tower.radius },
    },
    spawnPoints,
    supplyPoints,
    raycast,
    segmentBlocked,
    update,
    setActiveZone,
    reset,
  };
  // v0.1 compatibility accessor: world.zone -> zones.ridge
  Object.defineProperty(result, 'zone', { get() { return result.zones.ridge; }, enumerable: true });
  return result;
}
