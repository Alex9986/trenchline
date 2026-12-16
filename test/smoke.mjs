// Headless smoke test: boots the single-file build, then drives the real shooting and mission loop
// through the ?debug=1 API. Run with: npm test
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const candidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));
if (!executablePath) throw new Error('No Chrome/Edge executable found for the smoke test.');

const index = join(root, 'index.html');
if (!existsSync(index)) throw new Error('index.html is missing. Run `npm run build` first.');

const artifactDir = join(root, 'test', 'artifacts');
if (!existsSync(artifactDir)) mkdirSync(artifactDir, { recursive: true });

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required',
  ],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(`console: ${msg.text()}`); });

let failed = false;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) failed = true;
};

try {
  await page.goto(pathToFileURL(index).href + '?debug=1&quality=low', { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__TL, null, { timeout: 30000 });
  await page.waitForTimeout(300);

  const boot = await page.evaluate(() => ({
    state: window.__TL.state,
    enemies: window.__TL.enemyList.map((e) => ({ name: e.name, hp: e.hp })),
    world: window.__TL.worldInfo,
    hasCanvas: !!document.querySelector('#game'),
  }));
  check('page boots and exposes debug API', boot.state === 'menu' && boot.hasCanvas);
  check('world returned colliders, zone and spawn points', boot.world.colliderCount > 8 && boot.world.spawnPoints.initial.length === 4, `colliders=${boot.world.colliderCount}`);

  // Starting a run should spawn the 4 lower-village enemies.
  await page.evaluate(() => window.__TL.start());
  await page.waitForTimeout(350);
  let snap = await page.evaluate(() => ({ state: window.__TL.state, enemies: window.__TL.enemyInfo(), mission: window.__TL.mission, ammo: window.__TL.player.clip }));
  check('deploy starts Clear phase with 4 live hostiles', snap.state === 'playing' && snap.enemies.length === 4 && snap.enemies.every((e) => e.alive), JSON.stringify(snap.enemies.map((e) => [e.x, e.z])));
  check('initial ammo is 8 / 48', snap.ammo === 8 && (await page.evaluate(() => window.__TL.player.reserve)) === 48);

  await page.evaluate(() => window.__TL.setInvulnerable(true));
  await page.waitForTimeout(300);

  // Movement through the live player controller (WASD keys tracked by the game).
  const moved = await page.evaluate(() => {
    const a = window.__TL.player.position.z;
    window.__TL.keys.KeyW = true;
    window.__TL.step(0.6);
    window.__TL.keys.KeyW = false;
    window.__TL.step(0.25);
    return { before: a, after: window.__TL.player.position.z };
  });
  check('W movement advances toward the village', moved.after < moved.before - 0.6, `z ${moved.before.toFixed(2)} → ${moved.after.toFixed(2)}`);

  // Real hitscan headshot via camera-aim + fireWeapon({exact:true}).
  const headshot = await page.evaluate(() => {
    const api = window.__TL;
    const ok = api.aimAtEnemy(null, true);
    const r = api.fire(true);
    return { ok, hit: !!r && !!r.enemy, part: r && r.part, kills: api.player.kills, clip: api.player.clip, mission: { ...api.mission } };
  });
  check('hitscan headshot kills an enemy and spends one round', headshot.ok && headshot.hit && headshot.part === 'head' && headshot.kills === 1 && headshot.clip === 7, JSON.stringify({ part: headshot.part, kills: headshot.kills, clip: headshot.clip }));
  check('kill advances Clear objective count', headshot.mission.clearKills === 1 && headshot.mission.phase === 'clear');

  // Two body shots (with cooldown + re-aim) should be lethal at 58 damage each.
  const body = await page.evaluate(() => {
    const api = window.__TL;
    api.step(0.3); // let the semi-auto fire cooldown settle after the headshot
    const first = api.aimAtEnemy(null, false);
    const r1 = api.fire(true);
    api.step(0.3);
    api.aimAtEnemy(null, false);
    const r2 = api.fire(true);
    return { first, part1: r1 && r1.part, part2: r2 && r2.part, kills: api.player.kills, clip: api.player.clip };
  });
  check('two aimed body hits kill a rifleman', body.kills === 2 && body.part1 === 'body' && body.part2 === 'body', JSON.stringify(body));

  // Reload logic and ammo accounting.
  const reload = await page.evaluate(() => {
    const api = window.__TL;
    api.reload();
    const during = api.player.reloading;
    api.step(2.05);
    return { during, reloading: api.player.reloading, clip: api.player.clip, reserve: api.player.reserve };
  });
  check('R reload refills the clip from reserve', reload.during && !reload.reloading && reload.clip === 8 && reload.reserve === 45, JSON.stringify(reload));

  // Clear the lower village -> ridge phase + 2 defenders.
  const ridge = await page.evaluate(() => {
    const api = window.__TL;
    api.killAll();
    return { phase: api.mission.phase, enemies: api.enemyInfo(), capture: api.mission.capture };
  });
  check('clearing the village advances to Ridge and spawns 2 defenders', ridge.phase === 'ridge' && ridge.enemies.filter((e) => e.alive).length === 2, JSON.stringify({ phase: ridge.phase, alive: ridge.enemies.filter((e) => e.alive).length }));

  // Clear defenders, stand in the zone, let capture finish, then let hold phase start.
  const hold = await page.evaluate(() => {
    const api = window.__TL;
    api.killAll();
    const z = api.worldInfo.zone;
    api.teleport(z.x, z.z + 1.5, 0, 0);
    api.step(18.6);
    return { phase: api.mission.phase, capture: api.mission.capture, holdTime: api.mission.holdTime, inZone: api.mission.inZone, contested: api.mission.contested, wave: api.mission.waveIndex, alive: api.enemyList.filter((e) => e.alive).length };
  });
  check('standing in the uncontested zone captures the ridge and starts Hold', hold.phase === 'hold' && hold.inZone && !hold.contested && hold.holdTime > 25 && hold.holdTime < 30, JSON.stringify(hold));

  // First reinforcement wave arrives after 5s; kill it, wait, then kill second wave.
  const waves = await page.evaluate(() => {
    const api = window.__TL;
    api.step(5.3);
    const w0 = api.enemyList.filter((e) => e.alive).length;
    api.killAll();
    api.step(10.4);
    const w1 = api.enemyList.filter((e) => e.alive).length;
    api.killAll();
    return { w0, w1, waveIndex: api.mission.waveIndex, kills: api.player.kills, score: api.player.score };
  });
  check('two counter-attack waves spawn during Hold', waves.w0 >= 3 && waves.w1 >= 3 && waves.waveIndex === 2, JSON.stringify(waves));

  // Let the relief timer run down in the zone -> victory.
  const victory = await page.evaluate(() => {
    const api = window.__TL;
    api.step(22);
    return { state: api.state, phase: api.mission.phase, stats: api.stats, holdTime: api.mission.holdTime };
  });
  check('relief timer completes the mission', victory.state === 'victory' && victory.phase === 'victory' && victory.holdTime <= 0.001, JSON.stringify(victory));

  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifactDir, 'smoke-victory.png') });

  // Restart puts everything back to the initial state.
  const restart = await page.evaluate(() => {
    window.__TL.restart();
    return { state: window.__TL.state, phase: window.__TL.mission.phase, kills: window.__TL.player.kills, enemies: window.__TL.enemyList.filter((e) => e.alive).length, hp: window.__TL.player.health };
  });
  check('restart resets the mission cleanly', restart.state === 'playing' && restart.phase === 'clear' && restart.kills === 0 && restart.enemies === 4 && restart.hp === 100, JSON.stringify(restart));

  await page.waitForTimeout(350);
  await page.screenshot({ path: join(artifactDir, 'smoke-restart.png') });

  // Bandage + fatal damage + death overlay + retry button.
  const firstAid = await page.evaluate(() => {
    const api = window.__TL;
    api.setInvulnerable(false);
    api.hurt(40);
    const hurtHp = api.player.health;
    api.heal();
    return { hurtHp, healedHp: api.player.health, bandages: api.player.bandages };
  });
  check('bandage heals 32 and consumes one dressing', firstAid.hurtHp === 60 && firstAid.healedHp === 92 && firstAid.bandages === 1, JSON.stringify(firstAid));

  const death = await page.evaluate(() => {
    const api = window.__TL;
    api.hurt(999);
    return { state: api.state, hp: api.player.health, deadActive: document.querySelector('#screen-dead')?.classList.contains('active') };
  });
  check('fatal damage enters the dead state and activates the KIA screen', death.state === 'dead' && death.hp === 0 && death.deadActive, JSON.stringify(death));
  await page.evaluate(() => document.querySelector('#btn-restart-dead')?.click());
  await page.waitForTimeout(350);
  const retry = await page.evaluate(() => ({ state: window.__TL.state, hp: window.__TL.player.health, phase: window.__TL.mission.phase, alive: window.__TL.enemyList.filter((e) => e.alive).length }));
  check('KIA retry button redeploys with full health and 4 hostiles', retry.state === 'playing' && retry.hp === 100 && retry.phase === 'clear' && retry.alive === 4, JSON.stringify(retry));

  const bodyText = await page.locator('body').innerText();
  check('HUD shows combat copy (mission, ammo, squad)', /CROSSROADS|VILLAGE/i.test(bodyText) && /M1 GARAND/i.test(bodyText) && /DOG COMPANY/i.test(bodyText));
  check('no page/console errors during the run', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (err) {
  failed = true;
  console.error('SMOKE TEST EXCEPTION:', err && err.stack || err);
  try { await page.screenshot({ path: join(artifactDir, 'smoke-failure.png') }); } catch (e) {}
  if (consoleErrors.length) console.error('Browser errors:\n' + consoleErrors.join('\n'));
} finally {
  await browser.close();
}

if (failed) process.exit(1);
console.log('\nAll smoke checks passed.');
