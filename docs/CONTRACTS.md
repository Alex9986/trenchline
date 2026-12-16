# TRENCHLINE v0.1 — Module contracts

Lead owns `src/main.js`, `src/audio.js`, `build.mjs`, `serve.mjs`, `test/`, `README.md`, `index.html` (built output).
Teammates only edit the files in their own write scope. Do not edit another module.

Visual target: `reference/02-trenchline.png` and its source `reference/02-trenchline.html`.
The same world is now a real, playable, warm sepia/olive low-poly 3D FPS.
Everything is procedural: no external images, models, fonts or audio assets.

## Build

`esbuild` bundles `src/main.js` into a single inline `<script>` inside `src/template.html`; `src/style.css` is
injected into the same HTML. Output is a self-contained `index.html`. All modules are ES modules importing
`three` (and optionally `three/addons/...`). Browser: desktop Chrome/Edge, pointer lock + keyboard/mouse.

`window.__TL` is exposed only when the page URL has `?debug=1`; lead implements it in `main.js`.

---

## `src/world.js` (owner: world)

```js
export function buildWorld(scene, renderer, options = {}) // options: { lowQuality?: boolean }
```

Builds the complete static 3D battlefield into `scene` (sky dome, fog, lights, street, ruins, church, tank,
sandbags, rubble, smoke/fire particles, capture-zone ring). Returns:

```js
{
  colliders: [{ minX, maxX, minY, maxY, minZ, maxZ, tag }],
  limits: { minX: -7.15, maxX: 7.15, minZ: -61, maxZ: 31.5 },
  zone: { x: 0, z: -45.5, radius: 6.0 },
  spawnPoints: {
    initial: [{ x, z }, { x, z }, { x, z }, { x, z }],   // lower-village enemies, all reachable/clear
    ridge:   [{ x, z }, { x, z }],                        // church-ridge defenders
    holdWaves: [[{ x, z }, { x, z }, { x, z }], [{ x, z }, { x, z }, { x, z }]]
  },
  raycast(origin, dir, maxDist = 160), // => null | { distance, point: THREE.Vector3, tag, kind: 'world'|'ground' }
  segmentBlocked(a, b),                 // bool: true if any collider AABB blocks segment a→b (for enemy LOS)
  update(dt, time, playerPos),          // animate particles/fire, keep ash near player
  setZoneActive(show, mode = 'ridge'),  // show pulsing ring + beacon at capture zone
  reset()
}
```

World layout (street axis Z, street runs from z=+31 toward church at z≈-53; player starts near x=0,z=28 looking −Z):
- Playable corridor: x∈[−7.15, 7.15], z∈[−61, 31.5]. Side building façades near x≈±7.4; limits already constrain movement.
- Warm late-afternoon sun from front-right, dusty haze/fog, desaturated sepia + olive palette, flat-shaded low-poly.
- Left & right ruined stone facades with arched openings, broken parapets, timbers/boards, balconies, rubble.
- Church + clock tower centered around z≈−53 (front face ≈ −49.8). Capture zone at (0, −45.5), radius 6.
- Cover: sandbag barricades, wrecked tank on the left near z≈1 (with embers/smoke), crates/cart, rubble piles.
- All colliders are world-space AABBs. Cover should block movement & shots; make sure there is a clear walking
  lane and that every returned spawn point is free, on the ground and inside limits.
- Colliders must let the player walk from z=28 to the zone and around most cover. Spawn points must not sit inside colliders.
- Keep performance reasonable (target < ~450 draw calls; merge or share geometry/material where easy; only meaningful
  objects cast shadows). Support `lowQuality` by reducing shadows/particle counts.
- Do not add DOM, HUD, camera, or input. Do not set renderer.toneMapping/clearColor (lead does).

## `src/weapon.js` (owner: weapon)

```js
export function createWeapon(camera, options = {}) // options: { lowQuality?: boolean }
```

Creates an M1-Garand-style first-person rifle (procedural geometry + materials) attached to the camera. Returns:

```js
{
  group,                         // THREE.Group added to camera
  update(dt, state),             // state: { time, speed, ads, lookDX, lookDY, reloading, reloadProgress, sprinting }
  fire(),                        // kick, muzzle flash/light, smoke, ejected casing (visual only)
  startReload(duration),         // animate bolt/rifle dip over duration seconds
  finishReload(),
  getMuzzleWorldPosition(target = new THREE.Vector3()), // world-space current muzzle tip
  isReloadingVisual,             // getter bool
  setVisible(visible)
}
```

- Hip pose bottom-right, ADS pose centers the sights with FOV alignment (lead changes camera FOV to 52 on ADS).
- Gun points along camera −Z; muzzle roughly 1.0–1.2 m in front of camera.
- `update` eases ADS/holster/reload, breathing/movement bob, look sway, and recoil recovery.
- `fire()` plays a brief muzzle flash + point light + smoke puff + brass casing (self-contained in weapon module).
- `startReload`/`finishReload` handle only visuals. Lead handles ammo/timing & audio.
- Weapon must never appear in the start/pause menu if camera isn't visible? Lead controls setVisible().
- Materials with `depthTest` quirks: keep simple, avoid clipping through camera near plane.

## `src/enemies.js` (owner: enemies)

```js
export class EnemyManager {
  constructor({ scene, colliders, zone, limits, getPlayer, audio, onEnemyKilled, onPlayerDamaged, onEnemyFired })
  spawn(def, opts = {})          // def:{x,z}, opts:{role:'clear'|'ridge'|'hold', advanceTo:{x,z}|null, name}
  update(dt, time)
  raycast(origin, dir, maxDist = 120) // => null | { enemy, damage, part:'head'|'body'|'legs', point:Vector3, distance }
  reset()
  get aliveCount()
  get aliveInZone()              // count of alive enemies within zone.radius (+0.8) of zone center
  get list()                     // enemies [{id,name,alive,hp,maxHp,state,role,position:Vector3(center ~1.15),headPosition:Vector3}]
}
```

- `getPlayer()` returns `{ position: Vector3 (feet), eye: Vector3, velocity: Vector3, crouch, sprinting, ads, alive }`.
- `colliders` & `limits` & `zone` come from world. `audio` has `enemyShot(distance, pan)` (optional use).
- Low-poly, stylized enemy riflemen in grey-green uniforms/helmets, facing their local +Z. Articulated legs/arms
  if feasible; at least leg-swing while moving and a clear death fall. Around 1.75–1.85 m tall.
- Hitboxes in enemy-local space: head (centre y≈1.68, radius .24), torso/arms (y .70..1.55, |x|<.36, |z|<.32),
  legs (y .08...70, |x|<.30, |z|<.28). Damage: head 140, body 58, legs 34. `hp` max 100.
  `raycast` returns nearest alive enemy across all enemies; builds `point` in world space.
- AI: aggro when player fires/hits them, or within sight/distance; if `advanceTo` is set, move toward it until within
  ~1.3 m, then hold & engage. Initial/ridge enemies without advanceTo hold their spawn area (small strafes ok).
  Must not walk through colliders or leave limits. Face player when engaged.
- Fire pattern: after a short telegraph, one shot every ~1.7–2.8 s with LOS within ~42 m. Hit probability starts
  ~0.34, falls with distance, further reduced when player is crouched/moving/sprinting. Damage on hit 6–11.
  Call `onPlayerDamaged(amount, enemy)` only on hit, never when `getPlayer().alive` is false.
  `onEnemyFired({ enemy, from:Vector3, to:Vector3, hit:boolean, blocked:boolean })` for tracer FX (lead draws).
- `onEnemyKilled(enemy, { part, damage })` exactly once on death. Corpses may remain; reset() removes all.
- Enemy fire is blocked by colliders: use segment test from muzzle to target. Enemies must not shoot through walls.
- `audio.enemyShot(distance, pan)` can be called on fire. `reset()` must clear groups, timers and DOM side effects if any (none).
- Do not add DOM/tags/HUD; lead handles markers via manager.list.

## `src/hud.js`, `src/style.css`, `src/template.html` (owner: hud)

`src/template.html`: full HTML document. Must include `<canvas id="game"></canvas>`, UI root, overlays and
`<style>/*__STYLE__*/</style>`, `<script>/*__SCRIPT__*/</script>` placeholders for the build.
`src/style.css`: all presentation, matching the TRENCHLINE reference (sepia/bone/amber/olive; Bahnschrift Condensed,
Impact, Cascadia Mono, Georgia; dark translucent panels, paper/metal texture, vignette, film grain, scratches).
`src/hud.js`:

```js
export class HUD {
  constructor()
  bindHandlers({ onDeploy, onResume, onRestart })
  setMode(mode, payload = {}) // 'menu'|'playing'|'paused'|'victory'|'dead'
  updateMission(state)       // { phase:'clear'|'ridge'|'hold'|'victory', killed, clearTotal, capture, holdTime,
                             //   contested, inZone, aliveHostiles }
  updateVitals({ health, maxHealth = 100, bandages, pulse })
  updateAmmo({ clip, clipSize = 8, reserve, reloading, reloadProgress })
  updateCompass(degrees)     // true heading 0..360
  updateSquad({ playerHealth })
  updateTags(tags)           // [{ id, x, y, distance, hp, maxHp, name, state }] in 1920×1080 virtual coords
  updateWorldMarker(marker)  // null | { x, y, distance, label, state:'active'|'contested' } in 1920×1080 coords
  hitmarker(kill = false, headshot = false)
  damageFlash(intensity = 1) // red edge flash, intensity 0..1
  report(title, meta, tone = 'kill') // bottom-centre fading report
  notify(title, subtitle, tone = 'info', duration = 2600) // big centre announcement, auto hides
  hint(text, duration = 1800) // small bottom-centre help text
  setMuted(muted)
}
```

- HUD is designed at 1920×1080 then uniformly scaled with CSS transform to fit the window, centered. The 3D canvas
  fills the entire window behind it. Main computes `x,y` in 1920×1080 virtual pixels for tags/marker.
- Must look like the reference: top-left mission card + live objectives, top-centre compass (dynamic labels/ticks,
  carets, centre heading plate), top-right squad roster, bottom-left field health (20 segments, bandages, pulse),
  bottom-right M1 GARAND ammo card (huge number, 8 clip pips, SEMI, reload prompt), reticle at centre with hit X,
  target tags, bottom-centre neutralization report, objective/capture bar (in ridge/hold phases), vignette/grain/scratches.
- Overlays (siblings or layers; own design): start screen with big TRENCHLINE title, subtitle, mission brief,
  controls (WASD 移动 / 鼠标 瞄准 / 左键 射击 / 右键 瞄准 / R 装填 / SHIFT 冲刺 / C 蹲伏 / Q 绷带 / M 静音 / ESC 暂停),
  a prominent “部署 DEPLOY” button; pause overlay; death overlay; victory overlay with stats (kills, score,
  accuracy, elapsed time, headshots). Buttons call the bound handlers. Overlay visuals should feel like a 1940s
  field dossier / film poster, not generic web UI.
- Combat HUD is hidden on start screen and fully visible while playing; overlays dim the scene behind.
- `updateMission` drives all objective text/status, progress bar, timer, contested/in-zone messages; keep copy
  consistent with phases: clear village → take church ridge → hold for relief → secured.
- Use only system fonts. No network assets. Do not import Three.js.

## Lead integration (`src/main.js`)

Lead handles camera, input, pointer lock, raycast/shooting, mission state, player health, tracers/impact FX,
composer/post-processing, `window.__TL` debug API, and calls the module APIs above. If a contract needs changing,
message the lead instead of editing files outside your scope.
