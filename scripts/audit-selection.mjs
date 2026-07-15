/**
 * Selection quality gate.
 *
 * Clicks buildings all over the city, at several zooms, in a real browser, and
 * asserts the highlight is honest. It exists because the ways a 3D selection can
 * quietly go wrong are not the ways a unit test looks for: a shell that floats
 * above its roof, spills onto the neighbours, or invents a volume the map never
 * drew, all while every function returns exactly what it promised.
 *
 * For every click:
 *   1. clicking a building selects it — a card *and* at least one highlight piece;
 *   2. every piece stands at a height the vector tiles actually draw inside it
 *      (sampled at several interior points, since a footprint is often only partly
 *      covered by tile geometry) — no invented volume;
 *   3. nothing throws.
 *
 * Needs the dev server running:  npm run dev   (then)  npm run audit-selection
 */
import { chromium } from 'playwright';

const URL = process.env.AUDIT_URL || 'http://localhost:5173/';

const AREAS = [
  ['центр (Амир Темур)', 69.28327, 41.31267],
  ['Tashkent City', 69.25292, 41.31588],
  ['Чорсу', 69.23516, 41.32678],
  ['телебашня', 69.28482, 41.34568],
  ['Юнусабад', 69.30038, 41.32180],
  ['юг (Куйлюк)', 69.33026, 41.25313],
];
const ZOOMS = [15.8, 16.6, 17.4];
/** Pitch matters: a building has to be clickable from any angle, and picking a
 * prism from a low angle is exactly where it used to fail. */
const PITCHES = [20, 58, 74];

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });

const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e.message).slice(0, 120)));
// Console errors are captured and truncated *inside* the page: a MapLibre error
// carries the tile that failed, and shipping that over the CDP pipe blows up.
await page.addInitScript(() => {
  window.__errs = [];
  const orig = console.error;
  console.error = (...a) => {
    window.__errs.push(a.map((x) => String(x && x.message ? x.message : x)).join(' ').slice(0, 120));
    orig.call(console, '[error captured]');
  };
  window.__inRing = (ring, x, y) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  /** Points spread across the inside of a ring (its centroid may be in a courtyard). */
  window.__insidePoints = (ring, limit = 8) => {
    let cx = 0;
    let cy = 0;
    for (const [x, y] of ring) {
      cx += x / ring.length;
      cy += y / ring.length;
    }
    const out = [];
    if (window.__inRing(ring, cx, cy)) out.push([cx, cy]);
    const step = Math.max(1, Math.floor(ring.length / limit));
    for (let i = 0; i < ring.length && out.length < limit; i += step) {
      const [vx, vy] = ring[i];
      for (const t of [0.5, 0.25, 0.75]) {
        const px = cx + (vx - cx) * t;
        const py = cy + (vy - cy) * t;
        if (window.__inRing(ring, px, py)) {
          out.push([px, py]);
          break;
        }
      }
    }
    return out;
  };
});

await page.goto(URL, { waitUntil: 'load' });
await page.waitForTimeout(9000);

let clicks = 0;
let buildings = 0;
let roads = 0;
let nothing = 0;
const problems = [];

for (const [area, lng, lat] of AREAS) {
  for (const zoom of ZOOMS) {
    const pitch = PITCHES[ZOOMS.indexOf(zoom) % PITCHES.length];
    await page.keyboard.press('Escape');
    await page.evaluate(
      ([lng, lat, zoom, pitch]) => {
        window.__map.flyTo({ center: [lng, lat], zoom, pitch, bearing: -22, duration: 700 });
      },
      [lng, lat, zoom, pitch],
    );
    await page.waitForTimeout(3800);

    const points = await page.evaluate(() => {
      const m = window.__map;
      const seen = new Set();
      const out = [];
      for (let y = 260; y < 800 && out.length < 5; y += 55) {
        for (let x = 420; x < 1080 && out.length < 5; x += 85) {
          if (!(document.elementFromPoint(x, y) instanceof HTMLCanvasElement)) continue;
          const f = m.queryRenderedFeatures([x, y], { layers: ['building-3d'] });
          if (!f.length) continue;
          const key = String(f[0].geometry.coordinates[0]?.[0]);
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ x, y });
        }
      }
      return out;
    });

    for (const pt of points) {
      await page.keyboard.press('Escape');
      await page.mouse.click(pt.x, pt.y);
      await page
        .waitForFunction(() => {
          const card = document.querySelector('.building-card');
          return !card || !document.querySelector('.bc-loading');
        }, { timeout: 8000 })
        .catch(() => {});
      await page.waitForTimeout(120);
      clicks++;

      const verdict = await page.evaluate(() => {
        const m = window.__map;
        const card = document.querySelector('.building-card');
        const feats = m.getSource('sel-building')?._data?.features ?? [];
        if (!card) return { kind: 'nothing' };
        if (card.innerText.includes('Класс')) return { kind: 'road' };
        if (feats.length === 0) return { kind: 'nohighlight' };

        const tiles = m.querySourceFeatures('openmaptiles', { sourceLayer: 'building' });
        const tileHeightsAt = (x, y) => {
          const hs = [];
          for (const f of tiles) {
            const g = f.geometry;
            const polys =
              g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
            for (const poly of polys) {
              if (window.__inRing(poly[0], x, y)) hs.push(Number(f.properties.render_height) || 0);
            }
          }
          return hs;
        };

        const bad = [];
        for (const f of feats) {
          const ring = f.geometry.coordinates[0];
          const h = Number(f.properties.render_height);
          const hs = [];
          for (const [x, y] of window.__insidePoints(ring)) hs.push(...tileHeightsAt(x, y));
          // Fine if the tiles draw nothing inside the piece (an OSM-only building),
          // or if this height is one of the volumes they do draw there.
          if (hs.length > 0 && !hs.some((th) => Math.abs(th - h) <= 1.5)) {
            bad.push({ height: h, tiles: [...new Set(hs)].slice(0, 5) });
          }
        }
        return { kind: 'building', pieces: feats.length, bad };
      });

      const where = `${area} z${zoom} наклон ${pitch}°`;
      if (verdict.kind === 'nothing') {
        // A click that renders a building must select one. Anything else is the
        // "cannot click from an angle" bug coming back.
        nothing++;
        problems.push(`${where}: клик по зданию ничего не выбрал`);
      } else if (verdict.kind === 'road') roads++;
      else if (verdict.kind === 'nohighlight') problems.push(`${where}: карточка здания без подсветки`);
      else {
        buildings++;
        if (verdict.bad.length > 0) {
          problems.push(`${where}: подсветка выдумывает объём ${JSON.stringify(verdict.bad.slice(0, 2))}`);
        }
      }
    }
  }
}

errors.push(...(await page.evaluate(() => window.__errs ?? [])));
await browser.close();

console.log(`кликов: ${clicks} · зданий: ${buildings} · дорог: ${roads} · пусто (двор, газон): ${nothing}`);
console.log(`проблем: ${problems.length}`);
for (const p of problems.slice(0, 15)) console.log('  -', p);
console.log(`ошибок в консоли: ${errors.length}`);
for (const e of errors.slice(0, 5)) console.log('  -', e);

process.exit(problems.length === 0 && errors.length === 0 ? 0 : 1);
