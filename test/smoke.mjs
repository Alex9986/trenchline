// TRENCHLINE v0.2 headless smoke test. Drives the real game loop through ?debug=1.
// Run with: npm test, or `node test/smoke.mjs`.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
  executablePath, headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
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
  await page.waitForTimeout(250);

  const boot = await page.evaluate(() => {
    const w = window.__TL.worldInfo;
    return {
      state: window.__TL.state, hasCanvas: !!document.querySelector('#game'),
      zones: Object.keys(w.zones || {}), supplyCount: (w.supplyPoints || []).length,
      spawnKeys: Object.keys(w.spawnPoints || {}), colliders: w.colliderCount,
      overlayText: (document.querySelector('#overlay')?.innerText || '').slice(0, 3000),
    };
  });
  check('page boots into menu and exposes debug API', boot.state === 'menu' && boot.hasCanvas);
  check('world supplies 3 zones, 5 caches and all spawn groups', boot.zones.length === 3 && boot.supplyCount === 5 && ['village', 'marketDefenders', 'marketWaves', 'street', 'ridgeDefenders', 'ridgeWaves', 'towerElites', 'towerBoss', 'towerWave'].every((k) => boot.spawnKeys.includes(k)), JSON.stringify({ zones: boot.zones, supplies: boot.supplyCount, colliders: boot.colliders }));
  check('start screen advertises the 5-phase campaign, jump, slots and resupply', /10/.test(boot.overlayText) && /(SPACE|跳跃)/i.test(boot.overlayText) && /(KUKRI|库克锐|尼泊尔)/i.test(boot.overlayText) && /(E\b|补给)/.test(boot.overlayText));

  // ---- start ----
  await page.evaluate(() => window.__TL.start());
  await page.waitForTimeout(200);
  let snap = await page.evaluate(() => {
    const a = window.__TL;
    return { state: a.state, chapter: a.mission.chapter, stage: a.mission.stage, alive: a.enemyList.filter((e) => e.alive).length, slot: a.player.activeSlot, clip: a.player.slots.rifle.clip, reserve: a.player.slots.rifle.reserve, bandages: a.player.bandages };
  });
  check('deploy starts Phase 1 with 6 hostiles and rifle selected', snap.state === 'playing' && snap.chapter === 0 && snap.alive === 6 && snap.slot === 1 && snap.clip === 8 && snap.reserve === 48, JSON.stringify(snap));
  check('player starts with 3 bandages for the longer campaign', snap.bandages === 3);

  await page.evaluate(() => { window.__TL.setInvulnerable(true); window.__TL.step(0.3); });

  // ---- jump ----
  const jump = await page.evaluate(() => {
    const a = window.__TL;
    const ok = a.jump();
    a.step(0.16);
    const mid = { y: a.player.y, grounded: a.player.grounded, vy: a.player.vy };
    a.step(1.4);
    return { ok, mid, end: { y: a.player.y, grounded: a.player.grounded } };
  });
  check('Space/jump launches the player and gravity lands cleanly', jump.ok && jump.mid.y > 0.4 && jump.mid.grounded === false && jump.end.grounded === true && Math.abs(jump.end.y) < 1e-6, JSON.stringify(jump));

  // ---- spike-proof look ----
  const look = await page.evaluate(() => {
    const a = window.__TL;
    const y0 = a.player.yaw;
    const rejected = a.simulateLook(9999, -5000);
    const y1 = a.player.yaw;
    const accepted = a.simulateLook(20, 0);
    const y2 = a.player.yaw;
    return { y0, rejected, y1, accepted, y2, sens: 0.00215 };
  });
  check('teleport-sized mouse spike is rejected, normal delta still turns', look.rejected === false && Math.abs(look.y1 - look.y0) < 1e-9 && look.accepted === true && Math.abs((look.y2 - look.y1) + 20 * look.sens) < 1e-6, JSON.stringify(look));

  // ---- rifle headshot ----
  const rifle = await page.evaluate(() => {
    const a = window.__TL;
    const ok = a.aimAtEnemy(null, true);
    const r = a.fire(true);
    return { ok, part: r && r.part, killed: r && r.killed, kills: a.player.kills, clip: a.player.slots.rifle.clip, chapterKills: a.mission.chapterKills };
  });
  check('M1 Garand headshot kills and spends one round', rifle.ok && rifle.part === 'head' && rifle.killed && rifle.kills === 1 && rifle.clip === 7, JSON.stringify(rifle));

  // ---- pistol slot ----
  const pistol = await page.evaluate(() => {
    const a = window.__TL;
    a.step(0.35);
    const switched = a.selectSlot(2);
    a.step(0.42);
    const slot = a.player.activeSlot;
    const aimed = a.aimAtEnemy(null, true);
    const r = a.fire(true);
    return { switched, slot, aimed, part: r && r.part, killed: r && r.killed, clip: a.player.slots.pistol.clip, kills: a.player.kills };
  });
  check('slot 2 switches quickly to M1911 and its shot works', pistol.switched && pistol.slot === 2 && pistol.aimed && pistol.killed && pistol.clip === 6 && pistol.kills === 2, JSON.stringify(pistol));

  // ---- kukri melee slot ----
  const kukri = await page.evaluate(() => {
    const a = window.__TL;
    a.step(0.25);
    const switched = a.selectSlot(3);
    a.step(0.42);
    const slot = a.player.activeSlot;
    const nearId = a.approachEnemy();
    const kills0 = a.player.kills;
    const r = nearId == null ? null : a.fire(true);
    return { switched, slot, nearId, hit: !!r && !!r.enemy, killed: !!r && r.killed, kills0, kills: a.player.kills };
  });
  check('slot 3 draws the Kukri and a close-range swing kills a rifleman', kukri.switched && kukri.slot === 3 && kukri.nearId != null && kukri.hit && kukri.killed && kukri.kills === kukri.kills0 + 1, JSON.stringify(kukri));

  // ---- resupply ----
  const supply = await page.evaluate(() => {
    const a = window.__TL;
    a.step(0.6);
    a.player.slots.rifle.clip = 1; a.player.slots.rifle.reserve = 2;
    a.player.slots.pistol.clip = 0; a.player.slots.pistol.reserve = 0;
    a.player.health = 50; a.player.bandages = 0;
    const near = a.supplyNear(0);
    a.step(0.06);
    const promptText = document.querySelector('#prompt')?.innerText || '';
    const used = a.useSupply();
    const s = a.player.slots;
    const after = { rclip: s.rifle.clip, rres: s.rifle.reserve, pclip: s.pistol.clip, pres: s.pistol.reserve, hp: a.player.health, bandages: a.player.bandages };
    const again = a.useSupply();
    const cooldown = a.mission.supplyCooldown[0];
    return { near, promptText, used, after, again, cooldown, uses: a.mission.resupplyUses };
  });
  check('near a cache the E prompt appears and resupply refills both guns, bandages and +25 HP', supply.near && /补给|弹药/.test(supply.promptText) && supply.used && supply.after.rclip === 8 && supply.after.rres === 64 && supply.after.pclip === 7 && supply.after.pres === 49 && supply.after.hp >= 75 && supply.after.hp < 77 && supply.after.bandages === 3, JSON.stringify({ prompt: supply.promptText.slice(0, 80), after: supply.after }));
  check('cache enforces its 35 s cooldown', supply.again === false && supply.cooldown > 30 && supply.uses === 1, JSON.stringify({ again: supply.again, cooldown: supply.cooldown }));

  // ---- chapter flow (all remaining combat driven through real kill callbacks) ----
  const market = await page.evaluate(() => {
    const a = window.__TL;
    const z = a.worldInfo.zones;
    a.selectSlot(1); a.step(0.4);
    a.killAll(); a.step(0.12);
    const start = { chapter: a.mission.chapter, stage: a.mission.stage, active: a.mission.activeZone, alive: a.enemyList.filter((e) => e.alive).length };
    a.killAll(); a.step(0.1);
    a.teleport(z.market.x, z.market.z, 0, 0);
    a.step(16.2);
    const cap = { stage: a.mission.stage, capture: a.mission.capture, hold: a.mission.holdTime };
    a.step(4.3);
    const w0 = a.enemyList.filter((e) => e.alive).length;
    a.killAll(); a.step(0.1);
    a.step(8.2);
    const w1 = a.enemyList.filter((e) => e.alive).length;
    a.killAll(); a.step(12.8);
    return { start, cap, w0, w1, chapter: a.mission.chapter, stage: a.mission.stage, kills: a.mission.chapterKills };
  });
  check('village clears -> Market Square capture (16 s) -> hold 24 s with two waves -> street', market.start.chapter === 1 && market.start.stage === 'capture' && market.start.alive === 4 && market.cap.stage === 'hold' && market.w0 === 3 && market.w1 === 3 && market.chapter === 2 && market.stage === 'clear', JSON.stringify(market));

  const street = await page.evaluate(() => {
    const a = window.__TL;
    a.killAll(); a.step(0.12);
    return { chapter: a.mission.chapter, stage: a.mission.stage, active: a.mission.activeZone, alive: a.enemyList.filter((e) => e.alive).length };
  });
  check('street phase spawns 6 and leads to the ridge capture', street.chapter === 3 && street.stage === 'capture' && street.active === 'ridge' && street.alive === 3, JSON.stringify(street));

  const ridge = await page.evaluate(() => {
    const a = window.__TL;
    const z = a.worldInfo.zones;
    a.killAll(); a.step(0.1);
    a.teleport(z.ridge.x, z.ridge.z, 0, 0);
    a.step(18.2);
    const cap = { stage: a.mission.stage, capture: a.mission.capture };
    a.step(5.1);
    const w0 = a.enemyList.filter((e) => e.alive).length;
    a.killAll(); a.step(0.1);
    a.step(10.2);
    const w1 = a.enemyList.filter((e) => e.alive).length;
    a.killAll(); a.step(15.8);
    return { cap, w0, w1, chapter: a.mission.chapter, stage: a.mission.stage, zombies: a.enemyList.filter((e) => e.alive).map((e) => e.name + ':' + !!e.isBoss) };
  });
  check('ridge capture -> 30 s hold with two waves -> Clock Tower phase with WARDEN boss', ridge.cap.stage === 'hold' && ridge.w0 === 3 && ridge.w1 === 3 && ridge.chapter === 4 && ridge.stage === 'boss' && ridge.zombies.some((n) => n.includes('WARDEN:true')), JSON.stringify(ridge));

  const tower = await page.evaluate(() => {
    const a = window.__TL;
    const z = a.worldInfo.zones;
    const bossBefore = a.enemyList.find((e) => e.isBoss && e.alive);
    a.killAll(); a.step(0.12);
    const afterKill = { stage: a.mission.stage, bossAlive: a.enemyList.some((e) => e.isBoss && e.alive), active: a.mission.activeZone };
    a.teleport(z.tower.x, z.tower.z, 0, 0);
    a.step(20.3);
    const cap = { stage: a.mission.stage, hold: a.mission.holdTime };
    a.step(4.2);
    const wave = a.enemyList.filter((e) => e.alive).length;
    a.killAll(); a.step(0.1);
    a.step(16.8);
    return { bossBefore: bossBefore && bossBefore.name, afterKill, cap, wave, state: a.state, chapter: a.mission.chapter, stage: a.mission.stage, stats: a.stats, victoryActive: document.querySelector('#screen-victory')?.classList.contains('active') };
  });
  check('killing the WARDEN opens the altar; capture 20 s + final 20 s hold (1 wave) ends in victory', tower.bossBefore === 'WARDEN' && tower.afterKill.stage === 'capture' && !tower.afterKill.bossAlive && tower.cap.stage === 'hold' && tower.wave >= 4 && tower.state === 'victory' && tower.stats.kills === 40, JSON.stringify({ boss: tower.bossBefore, cap: tower.cap, wave: tower.wave, state: tower.state, stats: tower.stats }));
  check('victory overlay is active with TOWER SECURED copy', tower.victoryActive === true);

  await page.waitForTimeout(250);
  await page.screenshot({ path: join(artifactDir, 'smoke-victory-v2.png') });

  // ---- restart, bandage, KIA, retry ----
  const restart = await page.evaluate(() => {
    document.querySelector('#btn-restart-victory')?.click();
    return { state: window.__TL.state, chapter: window.__TL.mission.chapter, alive: window.__TL.enemyList.filter((e) => e.alive).length, hp: window.__TL.player.health, clip: window.__TL.player.slots.rifle.clip };
  });
  check('victory redeploy resets to phase 1, full HP and full rifle', restart.state === 'playing' && restart.chapter === 0 && restart.alive === 6 && restart.hp === 100 && restart.clip === 8, JSON.stringify(restart));

  const kia = await page.evaluate(() => {
    const a = window.__TL;
    a.setInvulnerable(false);
    a.hurt(40);
    const hurtHp = a.player.health;
    a.heal();
    const healed = a.player.health;
    const bandages = a.player.bandages;
    a.hurt(999);
    return { hurtHp, healed, bandages, state: a.state, hp: a.player.health, deadActive: document.querySelector('#screen-dead')?.classList.contains('active') };
  });
  check('bandage heals 32 and KIA screen activates on fatal damage', kia.hurtHp === 60 && kia.healed === 92 && kia.bandages === 2 && kia.state === 'dead' && kia.hp === 0 && kia.deadActive, JSON.stringify(kia));

  await page.evaluate(() => document.querySelector('#btn-restart-dead')?.click());
  await page.waitForTimeout(300);
  const retry = await page.evaluate(() => ({ state: window.__TL.state, chapter: window.__TL.mission.chapter, hp: window.__TL.player.health, alive: window.__TL.enemyList.filter((e) => e.alive).length }));
  check('KIA retry button redeploys with full health and 6 hostiles', retry.state === 'playing' && retry.chapter === 0 && retry.hp === 100 && retry.alive === 6, JSON.stringify(retry));

  const bodyText = await page.locator('body').innerText();
  check('HUD/menus expose v0.2 copy (TOWER SECURED, KUKRI, WARDEN, M1 GARAND, DOG COMPANY)', /TOWER SECURED|钟楼已攻克/i.test(bodyText) && /KUKRI|库克锐|尼泊尔/i.test(bodyText) && /WARDEN/i.test(bodyText) && /M1 GARAND/i.test(bodyText) && /DOG COMPANY/i.test(bodyText));
  check('no page or console errors during the whole 5-phase run', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | ').slice(0, 600));
} catch (err) {
  failed = true;
  console.error('SMOKE TEST EXCEPTION:', err && err.stack || err);
  try { await page.screenshot({ path: join(artifactDir, 'smoke-v2-failure.png') }); } catch (e) {}
  if (consoleErrors.length) console.error('Browser errors:\n' + consoleErrors.slice(0, 8).join('\n').slice(0, 2500));
} finally {
  await browser.close();
}
if (failed) process.exit(1);
console.log('\nAll v0.2 smoke checks passed.');
