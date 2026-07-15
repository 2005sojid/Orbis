import { chromium } from 'playwright';

// Must match the dev server port in vite.config.ts (override with SHOT_URL when
// Vite falls back to another port because 5173 is taken).
const URL = process.env.SHOT_URL || 'http://localhost:5173/';
const OUT = process.env.SHOT_OUT || 'shot.png';
const CLICK = process.env.SHOT_CLICK; // "x,y" — click a building before the shot
const WAIT = Number(process.env.SHOT_WAIT || 7000);

const errors = [];
const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + (e?.stack || e?.message)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(URL, { waitUntil: 'load' });
await page.waitForTimeout(WAIT); // tiles + cinematic reveal + building extrusion

if (process.env.SHOT_LANDMARK) {
  try {
    await page.click(`text=${process.env.SHOT_LANDMARK}`, { timeout: 3000 });
    await page.waitForTimeout(3200); // fly-to + tiles at destination
  } catch (e) {
    console.log('landmark click failed:', e.message);
  }
}

if (process.env.SHOT_SEARCH) {
  try {
    await page.fill('.search-field input', process.env.SHOT_SEARCH);
    await page.waitForTimeout(2400); // debounce + Nominatim
  } catch (e) {
    console.log('search failed:', e.message);
  }
}

if (CLICK) {
  const [x, y] = CLICK.split(',').map(Number);
  await page.mouse.click(x, y);
  await page.waitForTimeout(2800); // let the OSM enrichment resolve
}

if (process.env.SHOT_ZOOMIN) {
  for (let i = 0; i < Number(process.env.SHOT_ZOOMIN); i++) {
    try {
      await page.locator('.maplibregl-ctrl-zoom-in').click({ timeout: 1500 });
    } catch {
      /* ignore */
    }
    await page.waitForTimeout(350);
  }
  await page.waitForTimeout(1800);
}

await page.screenshot({ path: OUT });
await browser.close();

console.log('errors (' + errors.length + '):');
for (const e of errors.slice(0, 15)) console.log('  - ' + e.slice(0, 240));
