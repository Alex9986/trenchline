// Capture documentation screenshots from the real build at normal quality.
// Usage: node test/capture.mjs   (writes docs/screenshots/*.png)
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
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
const url = pathToFileURL(join(root, 'index.html')).href;

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
async function openPage(query) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(url + query, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__TL, null, { timeout: 60000 });
  return page;
}

try {
  // --- normal quality: start menu, live combat, ridge objective ---
  let page = await openPage('?debug=1');
  await page.waitForTimeout(3200);
  await page.screenshot({ path: join(outDir, '01-start-menu.png') });
  console.log('captured start menu');

  await page.evaluate(() => window.__TL.start());
  await page.waitForTimeout(1300);
  await page.evaluate(() => window.__TL.aimAtEnemy(null, true));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(outDir, '02-gameplay.png') });
  console.log('captured gameplay');

  await page.evaluate(() => {
    const api = window.__TL;
    api.setInvulnerable(true);
    api.killAll(); // clear the lower village -> ridge phase
    api.killAll(); // clear the two ridge defenders so the zone is uncontested
    const z = api.worldInfo.zone;
    api.teleport(0.6, z.z + 4.2, 0.03, 0.02);
    api.step(5.2);
  });
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(outDir, '03-ridge-capture.png') });
  console.log('captured ridge objective');
  await page.close();

  // --- fresh page for the victory debrief (keeps GPU memory use low) ---
  page = await openPage('?debug=1&quality=low');
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const api = window.__TL;
    api.start();
    api.setInvulnerable(true);
    api.aimAtEnemy(null, true);
    api.fire(true);       // one real headshot for representative accuracy / headshot stats
    api.step(0.3);
    api.killAll();        // clear the village -> ridge phase
    api.killAll();        // kill the two ridge defenders
    const z = api.worldInfo.zone;
    api.teleport(0, z.z + 1.0, 0, 0);
    api.step(19.0);       // capture -> hold starts
    api.step(5.3);        // wave 1 spawns
    api.killAll();
    api.step(10.5);       // wave 2 spawns
    api.killAll();
    api.step(21);         // relief arrives -> victory
  });
  // Headless software rendering throttles CSS transitions; snap overlays to their final state for the still.
  await page.addStyleTag({ content: '*,*::before,*::after{transition-duration:0.001s!important;transition-delay:0s!important;animation-duration:0.001s!important;animation-delay:0s!important}' });
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(outDir, '04-victory.png') });
  console.log('captured victory; state =', await page.evaluate(() => window.__TL.state));
  console.log('console errors:', errors.length ? errors.slice(0, 6).join(' | ') : 'none');
  await page.close();
} finally {
  await browser.close();
}
