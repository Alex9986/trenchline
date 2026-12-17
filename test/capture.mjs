// Capture v0.2 documentation screenshots from the real build.
// Usage: node test/capture.mjs (normal quality for gameplay; low quality for the final overlay still).
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const chromePath = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean).find((p) => existsSync(p));
if (!chromePath) throw new Error('Chrome/Edge not found.');
const outDir = join(root, 'docs', 'screenshots');
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (f.endsWith('.png')) unlinkSync(join(outDir, f));
const url = pathToFileURL(join(root, 'index.html')).href;

const browser = await chromium.launch({
  executablePath: chromePath, headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
async function openPage(query) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(url + query, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__TL, null, { timeout: 60000 });
  return page;
}
const shot = async (page, name, wait = 800) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: join(outDir, name), timeout: 120000 });
  console.log('captured', name);
};
// Headless software rendering starves CSS/timer animations; clear the big phase banner for clean stills.
const clearTransient = async (page) => page.evaluate(() => {
  for (const sel of ['#notify', '#hint', '#report']) document.querySelector(sel)?.classList.remove('show');
});

try {
  // ---- 1) normal quality: start menu, village M1, M1911, Kukri, market, ridge, Warden ----
  // Normal quality (shadows + bloom + film grade) with MSAA 0: software WebGL is too slow for 4x MSAA.
  let page = await openPage('?debug=1&msaa=0&quality=high');
  await shot(page, '01-start-menu.png', 3200);

  await page.evaluate(() => {
    const a = window.__TL;
    a.start();
    a.setInvulnerable(true);
    a.teleport(0, 62.0, 0, -0.025);
    a.step(0.3);
  });
  await clearTransient(page);
  await shot(page, '02-village-m1.png', 1100);

  await page.evaluate(() => {
    const a = window.__TL;
    a.selectSlot(2);
    a.step(0.42);
    a.aimAtEnemy(null, false);
    a.step(0.08);
  });
  await clearTransient(page);
  await shot(page, '03-m1911.png', 700);

  await page.evaluate(() => {
    const a = window.__TL;
    a.selectSlot(3);
    a.step(0.42);
    a.teleport(0, 62.0, 0, -0.025);
    a.step(0.08);
  });
  await clearTransient(page);
  await shot(page, '04-kukri.png', 700);

  await page.evaluate(() => {
    const a = window.__TL;
    const z = a.worldInfo.zones.market;
    a.selectSlot(1); a.step(0.42);
    a.killAll(); a.step(0.15);   // village -> market capture
    a.killAll(); a.step(0.12);   // clear defenders
    a.teleport(z.x - 5.0, z.z + 6.0, 0, -0.015);
    a.lookAt(0.6, 2.3, z.z - 0.5);
    a.step(6.4);                 // ~40% captured
  });
  await clearTransient(page);
  await shot(page, '05-market-square.png', 900);

  await page.evaluate(() => {
    const a = window.__TL;
    const z = a.worldInfo.zones;
    a.teleport(z.market.x - 4.2, z.market.z + 3.6, 0, -0.01);
    a.lookAt(0.0, 2.3, z.market.z);
    a.step(10.0);                // finish capture + enter hold
    a.step(4.35);                // wave 1
    a.killAll(); a.step(0.1);
    a.step(8.2);                 // wave 2
    a.killAll(); a.step(0.1);
    a.step(12.6);                // hold ends -> street
    a.killAll(); a.step(0.15);   // street -> ridge capture
    a.killAll(); a.step(0.12);
    a.teleport(z.ridge.x, z.ridge.z + 6.2, 0, -0.005);
    a.step(6.2);                 // ~34% captured
  });
  await clearTransient(page);
  await shot(page, '06-church-ridge.png', 900);

  await page.evaluate(() => {
    const a = window.__TL;
    const z = a.worldInfo.zones;
    a.teleport(z.ridge.x, z.ridge.z, 0, 0);
    a.step(12.0);                // finish capture + hold start
    a.step(5.2);                 // wave 1
    a.killAll(); a.step(0.1);
    a.step(10.2);                // wave 2
    a.killAll(); a.step(0.1);
    a.step(15.6);                // -> Clock Tower boss
    a.teleport(0, -69.2, 0, 0.04);
    a.step(0.25);
  });
  await clearTransient(page);
  await shot(page, '07-warden-boss.png', 400);
  await page.close();

  // ---- 2) low-quality fresh page for the victory debrief + complete stats ----
  page = await openPage('?debug=1&quality=low');
  await page.evaluate(() => {
    const a = window.__TL;
    a.start(); a.setInvulnerable(true);
    a.aimAtEnemy(null, true); a.fire(true); a.step(0.35);
    a.step(0.2);
    const z = a.worldInfo.zones;
    a.killAll(); a.step(0.15); a.killAll(); a.step(0.12);
    a.teleport(z.market.x, z.market.z, 0, 0);
    a.step(16.3); a.step(4.35); a.killAll(); a.step(0.1); a.step(8.2); a.killAll(); a.step(0.1); a.step(12.8);
    a.killAll(); a.step(0.15); a.killAll(); a.step(0.12);
    a.teleport(z.ridge.x, z.ridge.z, 0, 0);
    a.step(18.3); a.step(5.2); a.killAll(); a.step(0.1); a.step(10.2); a.killAll(); a.step(0.1); a.step(15.8);
    a.killAll(); a.step(0.15);
    a.teleport(z.tower.x, z.tower.z, 0, 0);
    a.step(20.3); a.step(4.2); a.killAll(); a.step(0.1); a.step(16.8);
  });
  await page.addStyleTag({ content: '*,*::before,*::after{transition-duration:0.001s!important;transition-delay:0s!important;animation-duration:0.001s!important;animation-delay:0s!important}' });
  await page.waitForTimeout(900);
  console.log('victory state:', await page.evaluate(() => window.__TL.state));
  await page.screenshot({ path: join(outDir, '08-victory.png'), timeout: 120000 });
  console.log('captured 08-victory.png');
  console.log('console errors:', errors.length ? errors.slice(0, 6).join(' | ').slice(0, 1500) : 'none');
  await page.close();
} finally {
  await browser.close();
}
