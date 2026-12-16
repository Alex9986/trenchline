// TRENCHLINE — first-person M1 Garand (owner: weapon)
// ---------------------------------------------------------------------------
// Public API (see docs/CONTRACTS.md):
//   createWeapon(camera, { lowQuality } = {}) -> {
//     group, update(dt, state), fire(), startReload(duration), finishReload(),
//     getMuzzleWorldPosition(target), isReloadingVisual, setVisible(visible)
//   }
//
// Everything is procedural: geometries are shared/merged into a handful of
// meshes, textures are painted on off-screen canvases at construction time,
// FX sprites/casings are pooled. Only `three` is imported.
//
// Pose summary (weapon-local, camera looks down -Z):
//   hip  : position (0.29, -0.285, -0.495), euler (0.045, 0.155, -0.115)
//   ADS  : position (0, -0.075, -0.27),    euler (0, 0, 0)  -> sights on screen centre
//          (rifle pulled closer: the buttstock sits below the bottom edge of the view,
//           so only the wrist/stock emerges from the bottom like a real cheek weld;
//           under recoil it slides behind the near plane while still off-screen)
//   sight line: local (0, 0.075, -0.10 .. -0.614); muzzle tip local z = -0.668
// ---------------------------------------------------------------------------

import * as THREE from 'three';

/* ========================================================================== */
/* Constants & tiny math helpers                                              */
/* ========================================================================== */

const PI = Math.PI;
const SIGHT_Y = 0.075;            // local height of the iron-sight line above the bore
const MUZZLE_Z = -0.665;          // local z of the muzzle crown
const MUZZLE_TIP_Z = -0.668;      // anchor returned by getMuzzleWorldPosition()
const FLASH_DURATION = 0.06;      // muzzle flash lifetime (seconds)
const FLASH_LIGHT_PEAK = 24;      // point-light candela at t=0 (three r155+ units)
const FLASH_LIGHT_LOW = 10;
const FLASH_LIGHT_DISTANCE = 9;
const CASING_LIFE = 0.8;          // brass casing lifetime (seconds)
const CASING_GRAVITY = 5.2;
const BOLT_TRAVEL = 0.062;
const FIRE_BOLT_TIME = 0.15;

// Hip / ADS poses.  ADS puts the rear aperture at local (0, SIGHT_Y, -0.10) and
// the front-sight tip at local (0, 0.076, -0.614) exactly on the camera's -Z axis.
const HIP_POS = new THREE.Vector3(0.29, -0.285, -0.495);
const HIP_ROT = { x: 0.045, y: 0.155, z: -0.115 };
const ADS_POS = new THREE.Vector3(0.0, -SIGHT_Y, -0.27);
const ADS_ROT = { x: 0.0, y: 0.0, z: 0.0 };

// Offsets layered on top of the blended hip/ADS pose.
const SPRINT_POS = { x: 0.05, y: -0.05, z: 0.02 };
const SPRINT_ROT = { x: -0.16, y: 0.20, z: 0.34 };
const RELOAD_POS = { x: -0.03, y: -0.05, z: 0.028 };
const RELOAD_ROT = { x: -0.20, y: 0.16, z: 0.50 };

const RECOIL_K = 175;             // positional spring (stiffness / damping)
const RECOIL_C = 21;
const RECOIL_RK = 150;            // rotational spring
const RECOIL_RC = 18.5;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (cur, target, lambda, dt) => cur + (target - cur) * (1 - Math.exp(-lambda * dt));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const rand = (a, b) => a + Math.random() * (b - a);

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* ========================================================================== */
/* Procedural canvas textures (guarded so the module can be imported in Node)  */
/* ========================================================================== */

function createCanvasTexture(width, height, draw, repeat = true) {
  if (typeof document === 'undefined' || !document.createElement) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.anisotropy = 2;
  tex.needsUpdate = true;
  return tex;
}

function drawWood(ctx, w, h) {
  const rnd = makeRng(0x51a7c0de);
  // warm walnut base with a soft sheen band across the grain
  const base = ctx.createLinearGradient(0, 0, w, 0);
  base.addColorStop(0.0, '#53381f');
  base.addColorStop(0.22, '#74502e');
  base.addColorStop(0.46, '#8d623b');
  base.addColorStop(0.66, '#835935');
  base.addColorStop(0.86, '#6b482b');
  base.addColorStop(1.0, '#4e341e');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);

  // long wavy grain lines running along the stock (vertical = along local Z)
  for (let i = 0; i < 84; i++) {
    const x0 = rnd() * w;
    const amp = 1.2 + rnd() * 4.5;
    const freq = 0.008 + rnd() * 0.022;
    const phase = rnd() * 6.283;
    const dark = rnd() < 0.58;
    ctx.strokeStyle = dark
      ? `rgba(48,26,11,${(0.10 + rnd() * 0.24).toFixed(3)})`
      : `rgba(214,168,116,${(0.05 + rnd() * 0.15).toFixed(3)})`;
    ctx.lineWidth = 0.55 + rnd() * 2.1;
    ctx.beginPath();
    for (let y = -6; y <= h + 6; y += 7) {
      const x = x0 + Math.sin(y * freq + phase) * amp + (rnd() - 0.5) * 1.2;
      if (y === -6) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  // two small knots
  for (let k = 0; k < 2; k++) {
    const kx = 22 + rnd() * (w - 44);
    const ky = 40 + rnd() * (h - 80);
    const kr = 8 + rnd() * 7;
    const rg = ctx.createRadialGradient(kx, ky, 1, kx, ky, kr);
    rg.addColorStop(0, 'rgba(38,20,9,0.62)');
    rg.addColorStop(0.45, 'rgba(72,42,19,0.34)');
    rg.addColorStop(1, 'rgba(72,42,19,0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(kx, ky, kr * 0.62, kr * 1.45, 0.25, 0, 6.283);
    ctx.fill();
  }
  // subtle vertical wear highlights
  for (let i = 0; i < 7; i++) {
    const x = rnd() * w;
    const lg = ctx.createLinearGradient(x - 7, 0, x + 7, 0);
    lg.addColorStop(0, 'rgba(255,205,140,0)');
    lg.addColorStop(0.5, `rgba(250,214,164,${(0.035 + rnd() * 0.05).toFixed(3)})`);
    lg.addColorStop(1, 'rgba(250,214,164,0)');
    ctx.fillStyle = lg;
    ctx.fillRect(x - 7, 0, 14, h);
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
  // mottled wear patches
  for (let i = 0; i < 26; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 3 + rnd() * 11;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    const light = rnd() < 0.5;
    rg.addColorStop(0, light ? `rgba(214,184,140,${(0.10 + rnd() * 0.16).toFixed(3)})` : `rgba(52,34,19,${(0.12 + rnd() * 0.2).toFixed(3)})`);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 6.283);
    ctx.fill();
  }
  // fine pores / grain flecks
  for (let i = 0; i < 160; i++) {
    ctx.fillStyle = rnd() < 0.5 ? 'rgba(48,30,16,0.22)' : 'rgba(226,196,150,0.16)';
    ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 1.6, 1 + rnd() * 2.4);
  }
  // a stitched seam band
  ctx.strokeStyle = 'rgba(56,36,20,0.55)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.7);
  ctx.lineTo(w, h * 0.7);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(226,198,152,0.35)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.moveTo(0, h * 0.74);
  ctx.lineTo(w, h * 0.74);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawCanvasCloth(ctx, w, h) {
  const rnd = makeRng(0x0c0ffee1);
  const base = ctx.createLinearGradient(0, 0, w, h);
  base.addColorStop(0, '#7c7f53');
  base.addColorStop(0.5, '#696e49');
  base.addColorStop(1, '#585e3d');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  // woven twill texture
  for (let y = 0; y < h; y += 3) {
    ctx.fillStyle = `rgba(28,32,17,${(0.10 + rnd() * 0.12).toFixed(3)})`;
    ctx.fillRect(0, y, w, 1);
  }
  for (let x = 0; x < w; x += 4) {
    ctx.fillStyle = `rgba(190,196,150,${(0.04 + rnd() * 0.07).toFixed(3)})`;
    ctx.fillRect(x, 0, 1, h);
  }
  // soft fold highlights / dirt shadows
  for (let i = 0; i < 10; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = 8 + rnd() * 18;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    const light = rnd() < 0.45;
    rg.addColorStop(0, light ? 'rgba(198,198,150,0.13)' : 'rgba(22,26,14,0.20)');
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 6.283);
    ctx.fill();
  }
}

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
  // hot core
  const core = ctx.createRadialGradient(0, 0, 0, 0, 0, c * 0.42);
  core.addColorStop(0, 'rgba(255,255,250,1)');
  core.addColorStop(0.4, 'rgba(255,240,188,0.92)');
  core.addColorStop(1, 'rgba(255,178,76,0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, c * 0.42, 0, 6.283);
  ctx.fill();

  // long irregular spikes (yellow-white -> orange tips)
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
    ctx.beginPath();
    ctx.moveTo(0, -wid);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, wid);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  // thin secondary rays
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * 6.283 + 0.11;
    const len = (22 + ((i * 37) % 17)) / 64 * c;
    ctx.save();
    ctx.rotate(ang);
    const lg = ctx.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0, 'rgba(255,236,170,0.8)');
    lg.addColorStop(1, 'rgba(255,140,40,0)');
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.moveTo(0, -c * 0.028);
    ctx.lineTo(len, 0);
    ctx.lineTo(0, c * 0.028);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

function drawSmoke(ctx, w, h) {
  // soft, lumpy puff built from overlapping radial blobs on transparency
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
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 6.283);
    ctx.fill();
  }
}

/* ========================================================================== */
/* Geometry helpers                                                           */
/* ========================================================================== */

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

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

function sphere(batch, r, x, y, z, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0, ws = 8, hs = 6) {
  batch.add(new THREE.SphereGeometry(r, ws, hs), x, y, z, rx, ry, rz, sx, sy, sz);
}

/** Add a capsule spanning world/local points a -> b, no scaling of its radius. */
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
 * Each section: { z, w, top, bottom, c }.  UV: u around, v along the length (wood grain).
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
      const a0 = a + j;
      const a1 = a + j + 1;
      const b0 = b + j;
      const b1 = b + j + 1;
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

/** Rounded tube swept along a polyline (used for the canvas sleeve and cuff). */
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

/* ========================================================================== */
/* Shared materials                                                           */
/* ========================================================================== */

function createMaterials() {
  const woodMap = createCanvasTexture(128, 256, drawWood, true);
  const leatherMap = createCanvasTexture(64, 64, drawLeather, true);
  const clothMap = createCanvasTexture(64, 64, drawCanvasCloth, true);

  // Slight emissive lift keeps the weapon readable in deep shadow / against a
  // dark facade without turning it into a light source.
  const woodMat = new THREE.MeshStandardMaterial({
    map: woodMap,
    color: woodMap ? 0xffffff : 0x8a5a30,
    roughness: 0.74,
    metalness: 0.02,
    flatShading: true,
    emissive: 0x1c1109,
    emissiveIntensity: 0.24,
  });

  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x595e5f,
    roughness: 0.58,
    metalness: 0.38,
    flatShading: true,
    emissive: 0x0c0e0f,
    emissiveIntensity: 0.35,
  });

  const boltMat = new THREE.MeshStandardMaterial({
    color: 0xa2a59f,
    roughness: 0.42,
    metalness: 0.52,
    flatShading: true,
    emissive: 0x151615,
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

  return { woodMat, steelMat, boltMat, darkMat, gloveMat, gloveDarkMat, sleeveMat, cuffMat, brassMat };
}

/* ========================================================================== */
/* The rifle: M1 Garand-ish low-poly silhouette + gloved support hand         */
/* ========================================================================== */

function createRifle(group, mats) {
  const steel = new Batch();
  const wood = new Batch();
  const dark = new Batch();
  const glove = new Batch();
  const gloveDark = new Batch();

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

  /* ---------------- metal bands around the wood ---------------- */
  steel.add(loftGeometry([
    { z: -0.116, w: 0.0300, top: 0.052, bottom: -0.056, c: 0.55 },
    { z: -0.136, w: 0.0300, top: 0.052, bottom: -0.056, c: 0.55 },
  ]));
  steel.add(loftGeometry([
    { z: -0.472, w: 0.0260, top: 0.066, bottom: -0.042, c: 0.55 },
    { z: -0.492, w: 0.0250, top: 0.062, bottom: -0.039, c: 0.55 },
  ]));

  /* ---------------- receiver ---------------- */
  box(steel, 0.052, 0.060, 0.175, 0, 0.012, -0.040);             // main receiver body
  box(steel, 0.008, 0.010, 0.142, -0.0205, 0.046, -0.020);       // left bolt rail
  box(steel, 0.008, 0.010, 0.142, 0.0205, 0.046, -0.020);        // right bolt rail
  box(steel, 0.006, 0.036, 0.105, -0.0275, 0.012, -0.050);       // left side plate (camera-facing)
  box(steel, 0.007, 0.018, 0.022, -0.0305, -0.002, -0.095);      // clip latch
  box(steel, 0.028, 0.008, 0.070, 0, 0.028, 0.068, 0.12, 0, 0);  // rear tang into the wrist
  // receiver pins on the camera-facing side
  cylX(steel, 0.0036, 0.0036, 0.006, 8, -0.0305, 0.025, -0.090);
  cylX(steel, 0.0036, 0.0036, 0.006, 8, -0.0305, 0.004, -0.052);
  cylX(steel, 0.0036, 0.0036, 0.006, 8, -0.0305, 0.022, 0.010);
  // ejection port (dark slot on the top right of the receiver)
  box(dark, 0.018, 0.004, 0.060, 0.009, 0.0445, -0.026);

  /* ---------------- barrel, gas cylinder, muzzle ---------------- */
  cylZ(steel, 0.0105, 0.0105, 0.55, 12, 0, 0, -0.390);           // barrel (mostly hidden by wood)
  cylZ(steel, 0.0128, 0.0132, 0.022, 12, 0, 0, -0.654);          // muzzle collar
  cylZ(steel, 0.0155, 0.0155, 0.19, 10, 0, -0.024, -0.535);      // gas cylinder under barrel
  cylZ(steel, 0.0175, 0.0175, 0.024, 10, 0, -0.024, -0.636);     // gas plug
  box(steel, 0.014, 0.016, 0.044, 0, -0.048, -0.596);            // bayonet lug
  box(steel, 0.020, 0.008, 0.020, 0, -0.057, -0.588);            // bayonet lug lip

  /* ---------------- front sight (blade + protective ears) ---------------- */
  box(steel, 0.030, 0.058, 0.028, 0, 0.016, -0.614);             // base block, spans y -0.013..0.045
  box(steel, 0.007, 0.034, 0.012, 0, 0.059, -0.614);             // blade: top exactly at SIGHT_Y + 0.001
  box(steel, 0.006, 0.042, 0.020, -0.0165, 0.057, -0.614, 0, 0, 0.10);
  box(steel, 0.006, 0.042, 0.020, 0.0165, 0.057, -0.614, 0, 0, -0.10);

  /* ---------------- rear aperture sight ---------------- */
  box(steel, 0.046, 0.010, 0.062, 0, 0.054, -0.086);             // base
  box(steel, 0.030, 0.012, 0.014, 0, 0.056, -0.100);             // tower under the ring
  steel.add(new THREE.TorusGeometry(0.013, 0.003, 6, 16), 0, SIGHT_Y, -0.100); // aperture ring (hole r=0.010)
  box(steel, 0.006, 0.042, 0.024, -0.0285, 0.072, -0.098, 0, 0, 0.06);   // left protective ear
  box(steel, 0.006, 0.042, 0.024, 0.0285, 0.072, -0.098, 0, 0, -0.06);   // right protective ear
  cylX(steel, 0.010, 0.010, 0.034, 10, 0, 0.059, -0.064);        // elevation drum (kept below sight line)
  cylX(steel, 0.0085, 0.0085, 0.012, 10, -0.0245, 0.059, -0.064); // elevation knob
  cylX(steel, 0.0085, 0.0085, 0.012, 10, 0.0245, 0.059, -0.064);  // windage knob

  /* ---------------- trigger group + magazine housing ---------------- */
  box(steel, 0.021, 0.005, 0.090, 0, -0.083, -0.010);            // trigger guard bow
  box(steel, 0.021, 0.038, 0.006, 0, -0.064, -0.055);            // front post
  box(steel, 0.021, 0.038, 0.006, 0, -0.064, 0.035);             // rear post
  box(steel, 0.006, 0.026, 0.007, 0, -0.061, -0.018, 0.28, 0, 0); // trigger
  box(steel, 0.038, 0.026, 0.038, 0, -0.049, -0.086);            // magazine housing (under receiver)
  box(steel, 0.042, 0.006, 0.044, 0, -0.063, -0.086);            // floorplate
  box(steel, 0.012, 0.006, 0.024, 0, -0.066, -0.086);            // floorplate tab

  /* ---------------- sling swivels + buttplate ---------------- */
  box(steel, 0.012, 0.010, 0.020, 0, -0.045, -0.482);            // front swivel lug
  steel.add(new THREE.TorusGeometry(0.010, 0.0022, 5, 10), 0, -0.056, -0.482, 0, PI / 2, 0);
  box(steel, 0.012, 0.012, 0.020, 0, -0.094, 0.150);             // rear swivel lug
  steel.add(new THREE.TorusGeometry(0.011, 0.0022, 5, 10), 0, -0.110, 0.150, 0, PI / 2, 0);
  box(steel, 0.059, 0.134, 0.008, 0, -0.034, 0.2125);            // buttplate
  cylZ(steel, 0.004, 0.004, 0.006, 8, 0, 0.008, 0.217);          // buttplate screws
  cylZ(steel, 0.004, 0.004, 0.006, 8, 0, -0.076, 0.217);

  /* ---------------- gloved left hand gripping the handguard ---------------- */
  // back of the hand / palm hugging the camera-facing (left) side of the forend
  glove.add(new THREE.SphereGeometry(0.5, 8, 6), -0.057, -0.026, -0.402, 0.12, 0, 0.28, 0.054, 0.098, 0.120);
  // knuckle guard across the back of the hand
  glove.add(new THREE.SphereGeometry(0.5, 8, 6), -0.047, 0.002, -0.408, 0.10, 0, 0.30, 0.040, 0.050, 0.108);
  // wrist stub running into the cuff
  addCapsule(glove, 0.039, new THREE.Vector3(-0.060, -0.062, -0.390), new THREE.Vector3(-0.066, -0.098, -0.342));

  // four segmented fingers wrapping over the top of the handguard
  const fingerZ = [-0.456, -0.426, -0.396, -0.366];
  const fingerR = [0.0116, 0.0120, 0.0114, 0.0102];
  const fingerTip = [0.0, 0.002, 0.005, 0.013];
  for (let f = 0; f < 4; f++) {
    const z = fingerZ[f];
    const r = fingerR[f];
    const drop = f === 3 ? 0.002 : 0;
    const p0 = new THREE.Vector3(-0.050, -0.004, z);
    const p1 = new THREE.Vector3(-0.035, 0.049 - drop, z);
    const p2 = new THREE.Vector3(-0.006, 0.072 - drop, z + 0.001);
    const p3 = new THREE.Vector3(0.016 - fingerTip[f], 0.063 - drop * 0.5, z + 0.004);
    addCapsule(glove, r, p0, p1);
    addCapsule(glove, r * 0.96, p1, p2);
    addCapsule(glove, r * 0.86, p2, p3);
    sphere(glove, r * 1.04, p1.x, p1.y, p1.z, 1, 1, 1, 0, 0, 0, 7, 5); // knuckle
    sphere(glove, r * 0.95, p2.x, p2.y, p2.z, 1, 1, 1, 0, 0, 0, 7, 5); // middle joint
  }
  // thumb wrapping the near/left side
  {
    const t0 = new THREE.Vector3(-0.065, -0.052, -0.396);
    const t1 = new THREE.Vector3(-0.056, -0.020, -0.378);
    const t2 = new THREE.Vector3(-0.040, 0.013, -0.364);
    addCapsule(glove, 0.0142, t0, t1);
    addCapsule(glove, 0.0120, t1, t2);
    sphere(glove, 0.0140, t1.x, t1.y, t1.z, 1, 1, 1, 0, 0, 0, 7, 5);
  }
  // stitched seam / strap on the back of the glove (darker leather)
  box(gloveDark, 0.004, 0.064, 0.009, -0.0835, -0.026, -0.402, 0.12, 0, 0.28);
  box(gloveDark, 0.016, 0.009, 0.078, -0.0735, 0.004, -0.405, 0.10, 0, 0.3);

  /* ---------------- olive sleeve + cuff, running off bottom-right ---------------- */
  const sleevePts = [
    new THREE.Vector3(-0.060, -0.092, -0.348),
    new THREE.Vector3(-0.032, -0.108, -0.318),
    new THREE.Vector3(0.004, -0.130, -0.280),
    new THREE.Vector3(0.042, -0.158, -0.236),
    new THREE.Vector3(0.076, -0.190, -0.192),
    new THREE.Vector3(0.112, -0.228, -0.140),
    new THREE.Vector3(0.150, -0.268, -0.086),
    new THREE.Vector3(0.192, -0.310, -0.026),
    new THREE.Vector3(0.240, -0.356, 0.044),
  ];
  const sleeveR = [0.039, 0.045, 0.042, 0.050, 0.047, 0.055, 0.052, 0.060, 0.065];
  const sleeveBatch = new Batch();
  sleeveBatch.add(tubeGeometry(sleevePts, sleeveR, 10, 1.6, 2.6));
  group.add(sleeveBatch.build(mats.sleeveMat, 'weapon-sleeve'));

  const cuffBatch = new Batch();
  cuffBatch.add(tubeGeometry([
    new THREE.Vector3(-0.084, -0.058, -0.402),
    new THREE.Vector3(-0.074, -0.074, -0.376),
    new THREE.Vector3(-0.062, -0.090, -0.352),
    new THREE.Vector3(-0.050, -0.104, -0.332),
  ], [0.048, 0.052, 0.055, 0.056], 10, 1.2, 2.0));
  // rolled hem at the open end of the cuff
  cuffBatch.add(tubeGeometry([
    new THREE.Vector3(-0.052, -0.102, -0.335),
    new THREE.Vector3(-0.042, -0.114, -0.320),
  ], [0.058, 0.0595], 10, 1.0, 2.0));
  group.add(cuffBatch.build(mats.cuffMat, 'weapon-cuff'));

  /* ---------------- assemble the merged static meshes ---------------- */
  group.add(wood.build(mats.woodMat, 'weapon-wood'));
  group.add(steel.build(mats.steelMat, 'weapon-steel'));
  group.add(dark.build(mats.darkMat, 'weapon-dark'));
  group.add(glove.build(mats.gloveMat, 'weapon-glove'));
  group.add(gloveDark.build(mats.gloveDarkMat, 'weapon-glove-seams'));

  /* ---------------- dynamic bolt group (bolt + charging handle + op-rod) ---------------- */
  const boltGroup = new THREE.Group();
  boltGroup.name = 'weapon-bolt';
  const bolt = new Batch();
  cylZ(bolt, 0.010, 0.010, 0.100, 10, 0, 0.047, -0.020);          // bolt body
  box(bolt, 0.016, 0.010, 0.032, 0, 0.056, 0.000);               // bolt lug
  box(bolt, 0.036, 0.010, 0.020, -0.033, 0.024, -0.024);         // charging-handle arm
  cylX(bolt, 0.0115, 0.0115, 0.030, 10, -0.060, 0.024, -0.024);  // handle stem
  sphere(bolt, 0.0128, -0.076, 0.024, -0.024, 1, 1, 1.2, 0, 0, 0, 10, 7); // round handle knob
  cylZ(bolt, 0.0055, 0.0055, 0.40, 8, -0.036, 0.004, -0.250);    // operating rod along left side
  box(bolt, 0.012, 0.012, 0.024, -0.036, 0.004, -0.445);         // op-rod front guide
  const boltMesh = bolt.build(mats.boltMat, 'weapon-bolt-mesh');
  boltGroup.add(boltMesh);
  group.add(boltGroup);

  /* ---------------- reload-only en-bloc clip (pooled single group) ---------------- */
  const clipGroup = new THREE.Group();
  clipGroup.name = 'weapon-clip';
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
  clipGroup.add(clipSteel.build(mats.steelMat, 'weapon-clip-steel'));
  clipGroup.add(clipBrass.build(mats.brassMat, 'weapon-clip-brass'));
  group.add(clipGroup);

  /* ---------------- muzzle anchor (for world-space FX queries) ---------------- */
  const muzzleAnchor = new THREE.Object3D();
  muzzleAnchor.name = 'weapon-muzzle';
  muzzleAnchor.position.set(0, 0.0, MUZZLE_TIP_Z);
  group.add(muzzleAnchor);

  return { boltGroup, clipGroup, muzzleAnchor };
}

/* ========================================================================== */
/* FX: muzzle flash (layered additive sprites + point light), smoke, casings   */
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

function createFx(group, lowQuality) {
  /* ---------- flash textures + layered sprites ---------- */
  const glowTex = createCanvasTexture(128, 128, drawGlow, false);
  const starTex = createCanvasTexture(128, 128, drawStar, false);
  const smokeTex = createCanvasTexture(96, 96, drawSmoke, false);

  const flashRoot = new THREE.Group();
  flashRoot.name = 'weapon-flash';
  flashRoot.position.set(0, 0.002, MUZZLE_Z - 0.016);
  group.add(flashRoot);

  function makeFlashSprite(map, color, size, order) {
    const material = new THREE.SpriteMaterial({
      map,
      color,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      opacity: 0,
      toneMapped: false,
      fog: false,
    });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(size, size, 1);
    sprite.renderOrder = order;
    sprite.visible = false;
    sprite.frustumCulled = false;
    flashRoot.add(sprite);
    return sprite;
  }

  const halo = makeFlashSprite(glowTex, 0xff8a2c, 0.72, 20);    // orange outer bloom
  const star = makeFlashSprite(starTex, 0xffffff, 0.60, 21);    // yellow/white star burst
  const core = makeFlashSprite(glowTex, 0xfff4d2, 0.22, 22);    // hot white core

  // dynamic point light at the muzzle
  const peakIntensity = lowQuality ? FLASH_LIGHT_LOW : FLASH_LIGHT_PEAK;
  const light = new THREE.PointLight(0xffb060, 0, FLASH_LIGHT_DISTANCE, 2);
  light.name = 'weapon-muzzle-light';
  light.position.set(0, 0.012, MUZZLE_Z - 0.035);
  light.visible = false;
  light.castShadow = false;
  group.add(light);

  let flashT = 0;
  let flashScale = 1;

  function applyFlash(f) {
    if (f <= 0) {
      halo.visible = star.visible = core.visible = false;
      light.intensity = 0;
      light.visible = false;
      return;
    }
    const grow = 0.72 + 0.55 * (1 - f);
    halo.visible = star.visible = core.visible = true;
    halo.scale.set(0.72 * grow * flashScale, 0.72 * grow * flashScale, 1);
    star.scale.set(0.60 * grow * flashScale, 0.60 * grow * flashScale, 1);
    core.scale.set(0.22 * grow * flashScale, 0.22 * grow * flashScale, 1);
    halo.material.opacity = Math.pow(f, 2.0) * 0.85;
    star.material.opacity = Math.pow(f, 1.25);
    core.material.opacity = Math.pow(f, 0.9);
    light.intensity = peakIntensity * Math.pow(f, 1.9);
    light.visible = true;
  }

  /* ---------- muzzle smoke pool (expanding, fading sprites) ---------- */
  const smokeCount = lowQuality ? 3 : 6;
  const smokeSpawn = lowQuality ? 2 : 4;
  const smokeColors = [0xd8d0bc, 0xc9c0aa, 0xbfb49c, 0xe2dac6, 0xaca38f];
  const smokePool = [];
  for (let i = 0; i < smokeCount; i++) {
    const mat = new THREE.SpriteMaterial({
      map: smokeTex,
      color: 0xc9c0aa,
      transparent: true,
      opacity: 0,
      blending: THREE.NormalBlending,
      depthWrite: false,
      depthTest: true,
      toneMapped: true,
      fog: false,
      rotation: 0,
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

  function spawnSmoke() {
    for (let i = 0; i < smokeSpawn; i++) {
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
      slot.delay = i * (lowQuality ? 0.035 : 0.022) + Math.random() * 0.012;
      slot.life = 0.58 + Math.random() * 0.4;
      // x = sideways, y = up, z = forward (-)
      slot.pos.set(
        (Math.random() - 0.5) * 0.022,
        0.004 + Math.random() * 0.014,
        MUZZLE_Z - 0.035 - i * 0.016,
      );
      slot.vel.set(
        (Math.random() - 0.3) * 0.16,
        0.05 + Math.random() * 0.12,
        -(0.26 + Math.random() * 0.34),
      );
      slot.s0 = 0.06 + Math.random() * 0.04;
      slot.s1 = 0.26 + Math.random() * 0.16;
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

  /* ---------- brass casing pool ---------- */
  const casingGeo = makeCasingGeometry();
  const casingMat = new THREE.MeshStandardMaterial({
    color: 0xd7b05a,
    roughness: 0.3,
    metalness: 0.72,
    flatShading: true,
    emissive: 0x3a2a0c,
    emissiveIntensity: 0.42,
  });
  const casingCount = lowQuality ? 2 : 4;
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
      mesh, active: false, age: 0, life: CASING_LIFE,
      pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: new THREE.Vector3(),
    });
  }

  function spawnCasing() {
    let slot = null;
    for (const c of casings) {
      if (!c.active) {
        slot = c;
        break;
      }
    }
    if (!slot) {
      slot = casings[0];
      for (const c of casings) if (c.age > slot.age) slot = c;
    }
    slot.active = true;
    slot.age = 0;
    slot.pos.set(0.038 + Math.random() * 0.006, 0.054 + Math.random() * 0.006, -0.085);
    slot.vel.set(0.20 + Math.random() * 0.34, 0.95 + Math.random() * 0.4, 0.10 + Math.random() * 0.24);
    slot.spin.set((Math.random() - 0.5) * 22, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 18);
    slot.mesh.position.copy(slot.pos);
    slot.mesh.rotation.set(Math.random() * 6.283, Math.random() * 6.283, Math.random() * 6.283);
    slot.mesh.scale.setScalar(1);
    slot.mesh.visible = true;
  }

  /* ---------- public controls ---------- */
  function fire() {
    flashT = FLASH_DURATION;
    flashScale = 0.86 + Math.random() * 0.34;
    star.material.rotation = Math.random() * PI * 2;
    core.material.rotation = Math.random() * PI * 2;
    halo.material.rotation = 0;
    flashRoot.position.set(
      (Math.random() - 0.5) * 0.012,
      0.002 + (Math.random() - 0.5) * 0.008,
      MUZZLE_Z - 0.016,
    );
    applyFlash(1);
    spawnSmoke();
    spawnCasing();
  }

  function update(dt) {
    // muzzle flash + light decay
    if (flashT > 0) {
      flashT = Math.max(0, flashT - dt);
      applyFlash(flashT / FLASH_DURATION);
    }

    // smoke puffs: rise/drift, expand and fade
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

    // brass casings: ballistic arc with spin, ~0.8 s lifetime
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
      c.mesh.scale.setScalar(Math.max(0.01, fade));
    }
  }

  return { fire, update };
}

/* ========================================================================== */
/* Public factory                                                             */
/* ========================================================================== */

export function createWeapon(camera, options = {}) {
  if (!camera || !camera.isObject3D || typeof camera.add !== 'function') {
    throw new TypeError('createWeapon(camera, options): camera must be a THREE.Object3D (e.g. PerspectiveCamera)');
  }
  const lowQuality = !!(options && options.lowQuality);

  const group = new THREE.Group();
  group.name = 'trenchline-weapon';
  camera.add(group);

  const mats = createMaterials();
  const { boltGroup, clipGroup, muzzleAnchor } = createRifle(group, mats);
  const fx = createFx(group, lowQuality);

  // ----- animation state -----
  let clock = 0;
  let adsBlend = 0;
  let sprintBlend = 0;
  let dipBlend = 0;

  let reloadingInternal = false;   // driven by startReload(duration)
  let reloadingExternal = false;   // driven by state.reloading + state.reloadProgress
  let reloadDuration = 2.3;
  let reloadElapsed = 0;

  let swayX = 0;
  let swayY = 0;

  let fireBoltT = 0;
  let boltOffset = 0;

  const recPos = new THREE.Vector3();
  const recPosVel = new THREE.Vector3();
  const recRot = new THREE.Vector3();
  const recRotVel = new THREE.Vector3();

  /* ------------------------------------------------------------------ */
  /* fire(): visual kick, flash, light, smoke, casing                    */
  /* ------------------------------------------------------------------ */
  function fire() {
    // spring impulse: back toward the camera (+z), up (+y), muzzle pitches up (+rx)
    const adsK = 1 - 0.22 * adsBlend;
    recPosVel.z += 1.32 * adsK;
    recPosVel.y += 0.42 * adsK;
    recPosVel.x += rand(-0.16, 0.16) * adsK;
    recRotVel.x += 1.72 * adsK;
    recRotVel.y += rand(-0.36, 0.36);
    recRotVel.z += rand(-0.55, 0.55);

    fireBoltT = FIRE_BOLT_TIME;
    fx.fire();
  }

  /* ------------------------------------------------------------------ */
  /* reload (visual only)                                                */
  /* ------------------------------------------------------------------ */
  function startReload(duration) {
    reloadDuration = Number.isFinite(duration) ? clamp(duration, 0.3, 8) : 2.3;
    reloadElapsed = 0;
    reloadingInternal = true;
    reloadingExternal = false;
    fireBoltT = 0;
  }

  function finishReload() {
    reloadingInternal = false;
    reloadingExternal = false;
    reloadElapsed = reloadDuration;
  }

  /* ------------------------------------------------------------------ */
  /* update(dt, state)                                                   */
  /* ------------------------------------------------------------------ */
  function update(dt, state) {
    const s = state || {};
    dt = Number.isFinite(dt) ? clamp(dt, 0, 0.05) : 0.016;
    clock += dt;
    const time = Number.isFinite(s.time) ? s.time : clock;

    // ---- blends ----
    const adsTarget = clamp(typeof s.ads === 'boolean' ? (s.ads ? 1 : 0) : (Number.isFinite(s.ads) ? s.ads : 0), 0, 1);
    adsBlend = damp(adsBlend, adsTarget, 13.5, dt);
    if (Math.abs(adsBlend - adsTarget) < 0.0006) adsBlend = adsTarget;

    const sprintTarget = s.sprinting ? 1 : 0;
    sprintBlend = damp(sprintBlend, sprintTarget, 8, dt);
    if (Math.abs(sprintBlend - sprintTarget) < 0.001) sprintBlend = sprintTarget;

    // ---- reload progress: external (state.reloading + reloadProgress) or internal timer ----
    const extReload = !!(s.reloading && Number.isFinite(s.reloadProgress));
    let p = 0;
    let reloadActive = false;
    if (extReload) {
      p = clamp(s.reloadProgress, 0, 1);
      reloadElapsed = p * reloadDuration;
      reloadActive = p < 1;
      reloadingExternal = reloadActive;
      if (!reloadActive) reloadingInternal = false;
    } else {
      reloadingExternal = false;
      if (reloadingInternal) {
        reloadElapsed += dt;
        p = clamp(reloadElapsed / reloadDuration, 0, 1);
        reloadActive = reloadElapsed < reloadDuration;
        if (!reloadActive) reloadingInternal = false;
      }
    }
    const dipTarget = reloadActive ? smoothstep(0, 0.22, p) * (1 - smoothstep(0.8, 1, p)) : 0;
    dipBlend = damp(dipBlend, dipTarget, 16, dt);
    if (dipTarget === 0 && dipBlend < 0.0005) dipBlend = 0;

    // ---- mouse-look lag (lookDX / lookDY are per-frame pixel deltas) ----
    const lookDX = Number.isFinite(s.lookDX) ? s.lookDX : 0;
    const lookDY = Number.isFinite(s.lookDY) ? s.lookDY : 0;
    const swayDecay = Math.exp(-9.5 * dt);
    swayX = clamp(swayX * swayDecay - clamp(lookDX, -90, 90) * 0.00065, -0.038, 0.038);
    swayY = clamp(swayY * swayDecay + clamp(lookDY, -90, 90) * 0.00055, -0.032, 0.032);

    // ---- recoil springs (sub-stepped for stability) ----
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
      recPos.x = clamp(recPos.x, -0.08, 0.09);
      recPos.y = clamp(recPos.y, -0.05, 0.07);
      recPos.z = clamp(recPos.z, -0.04, 0.085);
      recRot.x = clamp(recRot.x, -0.06, 0.12);
      recRot.y = clamp(recRot.y, -0.07, 0.07);
      recRot.z = clamp(recRot.z, -0.09, 0.09);
    }

    // ---- bolt travel: fire cycle + reload pull/hold/release ----
    let boltTarget = 0;
    if (fireBoltT > 0) {
      fireBoltT = Math.max(0, fireBoltT - dt);
      const u = 1 - fireBoltT / FIRE_BOLT_TIME;
      const shape = u < 0.32 ? u / 0.32 : 1 - smoothstep(0.32, 1, u);
      boltTarget = shape * BOLT_TRAVEL;
    }
    if (reloadActive) {
      const pull = smoothstep(0.30, 0.42, p) * (1 - smoothstep(0.58, 0.66, p));
      boltTarget = Math.max(boltTarget, pull * (BOLT_TRAVEL + 0.008));
    }
    boltOffset = damp(boltOffset, boltTarget, 42, dt);
    if (boltOffset < 0.00005 && boltTarget === 0) boltOffset = 0;
    boltGroup.position.z = boltOffset;

    // ---- reload-only en-bloc clip: descends into the receiver, then pushes in ----
    let clipShow = false;
    if (reloadActive && p > 0.09 && p < 0.445) {
      clipShow = true;
      let off;
      if (p < 0.24) off = lerp(0.135, 0.0, smoothstep(0.09, 0.24, p));
      else if (p < 0.345) off = 0;
      else off = lerp(0, -0.052, smoothstep(0.345, 0.445, p));
      clipGroup.position.set(0, 0.072 + off, -0.022);
    }
    if (clipGroup.visible !== clipShow) clipGroup.visible = clipShow;

    // ---- compose pose ----
    let px = lerp(HIP_POS.x, ADS_POS.x, adsBlend);
    let py = lerp(HIP_POS.y, ADS_POS.y, adsBlend);
    let pz = lerp(HIP_POS.z, ADS_POS.z, adsBlend);
    let rx = lerp(HIP_ROT.x, ADS_ROT.x, adsBlend);
    let ry = lerp(HIP_ROT.y, ADS_ROT.y, adsBlend);
    let rz = lerp(HIP_ROT.z, ADS_ROT.z, adsBlend);

    // sprint: lower and cant the rifle across the body
    const sp = sprintBlend * (1 - 0.9 * adsBlend) * (1 - 0.3 * dipBlend);
    px += SPRINT_POS.x * sp;
    py += SPRINT_POS.y * sp;
    pz += SPRINT_POS.z * sp;
    rx += SPRINT_ROT.x * sp;
    ry += SPRINT_ROT.y * sp;
    rz += SPRINT_ROT.z * sp;
    const sprintBounce = Math.sin(time * 13.0) * 0.007 * sp;

    // reload: dip the rifle, roll it toward the camera and wobble slightly
    const d = dipBlend;
    const wob = reloadActive ? Math.sin(p * PI * 5.0) * d : 0;
    px += RELOAD_POS.x * d;
    py += RELOAD_POS.y * d + Math.sin(p * PI * 4.0) * 0.004 * d;
    pz += RELOAD_POS.z * d;
    rx += RELOAD_ROT.x * d + wob * 0.012;
    ry += RELOAD_ROT.y * d;
    rz += RELOAD_ROT.z * d + wob * 0.035;

    // movement bob (walk / sprint), strongly reduced while aiming or reloading
    const speed = clamp(Number.isFinite(s.speed) ? s.speed : 0, 0, 10);
    const moveAmp = clamp(speed / 4.4, 0, 1.45);
    const loco = Math.max(moveAmp, sprintBlend * 0.8);
    const bobScale = loco * (1 - 0.72 * adsBlend) * (1 - 0.55 * dipBlend);
    const phase = time * (7.6 + 0.8 * Math.min(loco, 1.5));
    const bobX = Math.sin(phase) * 0.0125 * bobScale;
    const bobY = Math.sin(phase * 2 + 0.6) * 0.0082 * bobScale;
    const bobRX = Math.sin(phase * 2 + 0.2) * 0.010 * bobScale;
    const bobRY = Math.sin(phase) * 0.014 * bobScale;
    const bobRZ = Math.sin(phase + 0.4) * 0.022 * bobScale;

    // idle breathing — almost switched off while aiming so the peep sight stays on centre
    const breathScale = (1 - 0.3 * Math.min(1, loco)) * (1 - 0.25 * dipBlend) * (1 - 0.86 * adsBlend);
    const brX = Math.sin(time * 0.9) * 0.0018 * breathScale;
    const brY = Math.sin(time * 1.55 + 0.5) * 0.0032 * breathScale;
    const brRX = Math.sin(time * 1.55 + 1.1) * 0.0035 * breathScale;
    const brRZ = Math.sin(time * 0.8 + 0.3) * 0.0055 * breathScale;

    // look lag: strong at the hip, softened while aiming down the sights
    const swP = 1 - 0.68 * adsBlend;
    px += bobX + brX + swayX * 0.85 * swP;
    py += bobY + brY + sprintBounce + swayY * 0.8 * swP;
    rx += bobRX + brRX + swayY * 1.35 * swP;
    ry += bobRY + swayX * 1.55 * swP;
    rz += bobRZ + brRZ - swayX * 0.85 * swP;

    // recoil kick
    px += recPos.x;
    py += recPos.y;
    pz += recPos.z;
    rx += recRot.x;
    ry += recRot.y;
    rz += recRot.z;

    group.position.set(px, py, pz);
    group.rotation.set(rx, ry, rz, 'XYZ');

    // ---- FX lifecycles ----
    fx.update(dt);
  }

  /* ------------------------------------------------------------------ */
  /* muzzle world position (uses current recoil / pose / camera matrices) */
  /* ------------------------------------------------------------------ */
  function getMuzzleWorldPosition(target = new THREE.Vector3()) {
    camera.updateMatrixWorld();
    group.updateWorldMatrix(true, false);
    return muzzleAnchor.localToWorld(target);
  }

  function setVisible(visible) {
    group.visible = !!visible;
  }

  return {
    group,
    update,
    fire,
    startReload,
    finishReload,
    getMuzzleWorldPosition,
    get isReloadingVisual() {
      return reloadingInternal || reloadingExternal;
    },
    setVisible,
  };
}
