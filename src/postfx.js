// TRENCHLINE v0.2 — post-processing pipeline (fx-dev).
//
// Normal quality pass order:
//   RenderPass (linear HDR -> HalfFloat target, MSAA)
//   -> UnrealBloomPass (soft bloom, threshold .85, strength .17, radius .56)
//   -> OutputPass (ACES tone mapping + sRGB transfer, reads renderer settings)
//   -> TrenchlineFilmGradeShader (display-referred grade; NO tone mapping here)
//   -> screen
//
// The scene is rendered into a HalfFloat render target, so three.js keeps it in
// linear working space and skips tone mapping (WebGLPrograms only applies the
// renderer's tone mapping when currentRenderTarget === null). OutputPass is the
// only place where ACES + sRGB happen. The final ShaderPass runs AFTER
// OutputPass, therefore its tDiffuse already holds display-referred sRGB values:
// we sample it directly, grade in that space and write gl_FragColor without any
// colour-space chunk or second tone mapping. That is exactly the arrangement the
// v0.1 GradeShader used in main.js.
//
// Usage (lead / main.js):
//   const postfx = createPostFX(renderer, scene, camera, { lowQuality });
//   postfx.setSize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
//   // per frame:
//   postfx.setDamage(damage);       // persistent 0..1, caller decays hit pulses
//   postfx.setFlash(1);             // momentary 0..1; auto-fades in render()
//   postfx.render(dt, time);
//   // on shutdown: postfx.dispose();
//
// lowQuality=true: no composer, no bloom, no shader; render() calls
// renderer.render(scene, camera) directly and `enabled` is false.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

// ---- tunables (overridable through the options object; defaults are the tested look)
export const POSTFX_DEFAULTS = {
  bloomStrength: 0.17,
  bloomRadius: 0.56,
  bloomThreshold: 0.85,
  msaa: 4,
  flashDecay: 9.5,
  maxPixelRatio: 4,
};

const TrenchlineFilmGradeShader = {
  name: 'TrenchlineFilmGradeShader',
  uniforms: {
    tDiffuse: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uTime: { value: 0 },
    uDamage: { value: 0 },
    uFlash: { value: 0 },
    uGrain: { value: 1.0 },
    uVignette: { value: 1.0 },
    uChroma: { value: 1.0 },
    uSharpen: { value: 1.0 },
    uWarmth: { value: 1.0 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  // Plain GLSL ES 1.00 (three.js compiles ShaderMaterial shaders as ES 1.00 even
  // on WebGL2 contexts). No #include chunks are used, so there is nothing that
  // can be redefined or double-included.
  fragmentShader: /* glsl */`
    varying vec2 vUv;

    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uDamage;
    uniform float uFlash;
    uniform float uGrain;
    uniform float uVignette;
    uniform float uChroma;
    uniform float uSharpen;
    uniform float uWarmth;

    // cheap, stable 2D hash (avoids the sin() banding of the old grain)
    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    vec3 fetch(vec2 uv) {
      return texture2D(tDiffuse, clamp(uv, vec2(0.0005), vec2(0.9995))).rgb;
    }

    void main() {
      vec2 uv = vUv;
      vec2 res = max(uResolution, vec2(1.0));
      vec2 texel = 1.0 / res;
      vec2 c = uv - 0.5;
      float r2 = dot(c, c);

      // ---- lens: subtle radial chromatic dispersion (R/B sampled apart, G stays put)
      vec2 ca = c * (0.0009 + r2 * 0.0036) * uChroma;
      vec3 base = fetch(uv);
      vec3 col;
      col.r = fetch(uv + ca).r;
      col.g = base.g;
      col.b = fetch(uv - ca).b;

      // ---- unsharp mask: cross kernel from the unshifted base so fringing is not amplified
      vec3 n1 = fetch(uv + vec2(texel.x, 0.0));
      vec3 n2 = fetch(uv - vec2(texel.x, 0.0));
      vec3 n3 = fetch(uv + vec2(0.0, texel.y));
      vec3 n4 = fetch(uv - vec2(0.0, texel.y));
      vec3 soft = (n1 + n2 + n3 + n4) * 0.25;
      col += (base - soft) * uSharpen;
      col = max(col, vec3(0.0));

      // ---- display-referred film grade (input is already ACES + sRGB from OutputPass)
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float shadowW = 1.0 - smoothstep(0.015, 0.44, lum);
      float highW = smoothstep(0.44, 0.96, lum);

      // cool teal shadows / warm amber highlights, plus a faint teal lift in the darks
      col *= mix(vec3(1.0), vec3(0.88, 1.00, 1.08), shadowW * 0.55 * uWarmth);
      col *= mix(vec3(1.0), vec3(1.10, 1.01, 0.86), highW * 0.62 * uWarmth);
      col += vec3(0.003, 0.008, 0.013) * shadowW * uWarmth;

      // weathered field-photo saturation trim
      lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(lum), col, 0.94);

      // contrast + soft S-curve anchored just below mid-grey (keeps dusk detail)
      col = (col - 0.42) * 1.055 + 0.42;
      col = clamp(col, 0.0, 1.0);
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.26);

      // ---- lens vignette (elliptical in UV space; never a reversed smoothstep)
      float vig = smoothstep(0.30, 0.88, length(c * vec2(1.08, 1.0)));
      col *= 1.0 - uVignette * 0.46 * vig;

      // ---- damage: red rim + gentle tunnel, slightly pulsing; persistent until changed
      float dmg = clamp(uDamage, 0.0, 1.0);
      if (dmg > 0.0001) {
        float dEdge = length(c * vec2(1.10, 1.0));
        float edge = smoothstep(0.24, 0.70, dEdge);
        float pulse = 0.86 + 0.14 * sin(uTime * 6.2 + 0.6);
        float k = clamp(dmg * edge * pulse * 0.88, 0.0, 0.9);
        vec3 blood = vec3(0.46, 0.045, 0.032) + col * vec3(0.62, 0.30, 0.28);
        col = mix(col, blood, k);
        col *= 1.0 - 0.16 * dmg * smoothstep(0.34, 0.78, dEdge);
      }

      // ---- muzzle / explosion flash: warm lift + a touch of white, no hard clip
      float fl = clamp(uFlash, 0.0, 1.0);
      if (fl > 0.0001) {
        col += vec3(1.0, 0.82, 0.58) * (fl * 0.12);
        col = mix(col, vec3(1.0, 0.94, 0.83), fl * 0.07);
      }

      // ---- film grain: animated at 24 fps, stronger in shadows, plus faint exposure flicker
      float gt = floor(uTime * 24.0);
      vec2 gp = floor(uv * res / 1.5);
      float n = hash21(gp + vec2(gt * 13.7, gt * 7.3));
      float gLum = dot(col, vec3(0.299, 0.587, 0.114));
      float gAmt = uGrain * mix(0.058, 0.018, smoothstep(0.02, 0.82, gLum));
      col += (n - 0.5) * gAmt;
      col *= 1.0 + (hash21(vec2(gt, 11.3)) - 0.5) * 0.02;

      col = clamp(col, 0.0, 1.0);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

function numberOr(value, fallback) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/**
 * Create the post-processing pipeline.
 *
 * @param {import('three').WebGLRenderer} renderer
 * @param {import('three').Scene} scene
 * @param {import('three').Camera} camera
 * @param {{ lowQuality?: boolean, bloomStrength?: number, bloomRadius?: number, bloomThreshold?: number, msaa?: number, flashDecay?: number }} [options]
 * @returns {{ enabled: boolean, lowQuality: boolean, render(dt?: number, time?: number): void, setSize(width: number, height: number, pixelRatio?: number): void, setDamage(value: number): void, setFlash(value: number): void, dispose(): void }}
 */
export function createPostFX(renderer, scene, camera, options = {}) {
  if (!renderer || typeof renderer.render !== 'function' || !scene || !camera) {
    throw new Error('createPostFX(renderer, scene, camera): renderer, scene and camera are required.');
  }

  const opts = options && typeof options === 'object' ? options : {};
  const lowQuality = !!opts.lowQuality;

  const defaults = POSTFX_DEFAULTS;
  const bloomStrength = Math.max(0, numberOr(opts.bloomStrength, defaults.bloomStrength));
  const bloomRadius = Math.min(1, Math.max(0, numberOr(opts.bloomRadius, defaults.bloomRadius)));
  const bloomThreshold = Math.max(0, numberOr(opts.bloomThreshold, defaults.bloomThreshold));
  const requestedMsaa = Math.max(0, Math.min(8, Math.round(numberOr(opts.msaa, defaults.msaa))));
  const flashDecay = Math.max(0.1, numberOr(opts.flashDecay, defaults.flashDecay));

  let composer = null;
  let renderPass = null;
  let bloomPass = null;
  let outputPass = null;
  let gradePass = null;

  let width = 1;
  let height = 1;
  let pixelRatio = 1;

  let damage = 0;
  let flash = 0;
  let internalTime = 0;

  // -------------------------------------------------------------- build pipeline
  const readSize = renderer.getSize(new THREE.Vector2());
  width = Math.max(1, Math.floor(numberOr(readSize && readSize.x, 1)));
  height = Math.max(1, Math.floor(numberOr(readSize && readSize.y, 1)));
  pixelRatio = Math.min(defaults.maxPixelRatio, Math.max(0.25, numberOr(renderer.getPixelRatio(), 1)));

  function teardownPipeline() {
    for (const pass of [gradePass, outputPass, bloomPass, renderPass]) {
      try { if (pass && typeof pass.dispose === 'function') pass.dispose(); } catch (err) { /* best effort */ }
    }
    try { if (composer && typeof composer.dispose === 'function') composer.dispose(); } catch (err) { /* best effort */ }
    composer = null;
    renderPass = null;
    bloomPass = null;
    outputPass = null;
    gradePass = null;
  }

  const api = {
    // false => lowQuality direct path (or a runtime fallback after a pipeline error)
    enabled: !lowQuality,
    lowQuality,
    render,
    setSize,
    setDamage,
    setFlash,
    dispose,
  };

  if (!lowQuality) {
    try {
      // EffectComposer's own HalfFloat targets are reused; enable MSAA on the
      // target that RenderPass draws into so the composer path keeps geometric
      // anti-aliasing (no extra FXAA/SMAA pass).
      //
      // With this fixed pass chain (RenderPass/Bloom needsSwap=false, OutputPass
      // and GradePass needsSwap=true) RenderPass ALWAYS renders into
      // renderTarget2 (= readBuffer) and OutputPass always writes to
      // renderTarget1; GradePass then reads renderTarget1. So only RT2 needs
      // MSAA (+depth), and RT1 can stay a plain, depth-less colour buffer. That
      // roughly halves the MSAA VRAM/bandwidth compared to multisampling both.
      composer = new EffectComposer(renderer);
      const maxSamples = Math.round(numberOr(renderer.capabilities && renderer.capabilities.maxSamples, 0));
      const samples = maxSamples > 0 ? Math.min(requestedMsaa, maxSamples) : 0;
      if (samples > 0) {
        composer.renderTarget2.samples = samples;
        composer.renderTarget1.samples = 0;
        composer.renderTarget1.depthBuffer = false;
      }
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);

      renderPass = new RenderPass(scene, camera);
      composer.addPass(renderPass);

      bloomPass = new UnrealBloomPass(new THREE.Vector2(width * pixelRatio, height * pixelRatio), bloomStrength, bloomRadius, bloomThreshold);
      composer.addPass(bloomPass);

      outputPass = new OutputPass();
      composer.addPass(outputPass);

      gradePass = new ShaderPass(TrenchlineFilmGradeShader);
      gradePass.uniforms.uResolution.value.set(Math.max(1, Math.floor(width * pixelRatio)), Math.max(1, Math.floor(height * pixelRatio)));
      gradePass.uniforms.uDamage.value = 0;
      gradePass.uniforms.uFlash.value = 0;
      composer.addPass(gradePass);
    } catch (err) {
      // Never take the game down because post-processing could not be built.
      console.warn('[postfx] pipeline setup failed; falling back to direct rendering.', err);
      api.enabled = false;
      teardownPipeline();
    }
  }

  // -------------------------------------------------------------- frame
  function render(dt, time) {
    const d = Math.min(0.1, Math.max(0, numberOr(dt, 0)));
    internalTime += d;
    const reported = Number(time);
    const t = Number.isFinite(reported) ? reported : internalTime;

    if (api.enabled && composer && gradePass) {
      gradePass.uniforms.uTime.value = t;
      gradePass.uniforms.uDamage.value = damage;
      gradePass.uniforms.uFlash.value = flash;
      try {
        composer.render(d);
      } catch (err) {
        console.warn('[postfx] composer.render failed; falling back to direct rendering.', err);
        api.enabled = false;
        try { renderer.setRenderTarget(null); } catch (e) { /* ignore */ }
        renderer.render(scene, camera);
      }
    } else {
      // lowQuality (or fallback): straight to the canvas, no bloom, no grade pass.
      renderer.render(scene, camera);
    }

    // Flash is momentary: fade it after applying this frame's value. Callers can
    // either setFlash(1) once per shot or keep setting a level each frame.
    if (flash > 0) {
      flash *= Math.exp(-flashDecay * d);
      if (flash < 0.002) flash = 0;
    }
  }

  // -------------------------------------------------------------- sizing
  function setSize(w, h, pr) {
    const nextW = Math.max(1, Math.floor(numberOr(w, width)));
    const nextH = Math.max(1, Math.floor(numberOr(h, height)));
    let nextPr = Number(pr);
    if (!Number.isFinite(nextPr) || nextPr <= 0) nextPr = pixelRatio;
    nextPr = Math.min(defaults.maxPixelRatio, Math.max(0.25, nextPr));

    // Cheap idempotent call: safe for callers that sync size every frame.
    if (nextW === width && nextH === height && nextPr === pixelRatio) return;

    width = nextW;
    height = nextH;
    pixelRatio = nextPr;

    if (composer) {
      // setPixelRatio() alone keeps the previous logical size, so set it first
      // (the second resize below applies the new logical size at the new ratio).
      composer.setPixelRatio(pixelRatio);
      composer.setSize(width, height);
    }
    if (gradePass) {
      gradePass.uniforms.uResolution.value.set(
        Math.max(1, Math.floor(width * pixelRatio)),
        Math.max(1, Math.floor(height * pixelRatio)),
      );
    }
  }

  // -------------------------------------------------------------- feedback setters
  // Damage is persistent: pass the current hit-pulse / low-health amount every
  // frame (0..1). Invalid or NaN values reset to 0 rather than getting stuck.
  function setDamage(value) {
    damage = clamp01(value);
  }

  // Flash is set to a 0..1 level; render() applies it and then decays it
  // exponentially (default ~0.3 s to settle) so a single setFlash(1) is enough.
  function setFlash(value) {
    flash = clamp01(value);
  }

  // -------------------------------------------------------------- cleanup
  function dispose() {
    api.enabled = false;
    teardownPipeline();
    damage = 0;
    flash = 0;
  }

  return api;
}

export default createPostFX;
