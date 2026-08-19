/**
 * Audit the offline bundle of a city:
 *  - structure: every cell parses, geometry is sane, nothing sits outside bounds
 *  - coverage: how much of the map area actually has object data, and which tags
 *    the info cards will be able to show
 *  - fidelity: re-fetch a sample of ways from live Overpass and compare tags
 *
 * Usage: node scripts/audit-data.mjs [--city tashkent]
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const args = process.argv.slice(2);
const cityArg = args.indexOf('--city');
const config = JSON.parse(await readFile('cities.json', 'utf8'));
const CITY_ID = cityArg >= 0 ? args[cityArg + 1] : config.active;
const DIR = join('public', CITY_ID);

const meta = JSON.parse(await readFile(join(DIR, 'metadata.json'), 'utf8'));
const index = JSON.parse(await readFile(join(DIR, 'osm', 'index.json'), 'utf8'));
const search = JSON.parse(await readFile(join(DIR, 'search.json'), 'utf8'));

console.log('=== BUNDLE ===');
console.log(`city: ${meta.name} (${meta.city})`);
console.log('map area   :', meta.tileBounds.join(', '));
console.log('data area  :', meta.osmBounds.join(', '));
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);
console.log(`data covers ${((100 * area(meta.osmBounds)) / area(meta.tileBounds)).toFixed(0)}% of the mapped area`);
console.log(`cells: ${index.cells.length} of ${meta.cell}°  ·  search entries: ${search.length}`);
if (meta.network) {
  const n = meta.network;
  console.log(
    `network: ${n.ways} ways (${n.rails} rail), ${n.control} controls, ${n.restrictions} turn restrictions, ` +
      `${n.routes} transport routes  →  npm run build-graph, npm run audit-graph`,
  );
}

const [W, S, E, N] = meta.osmBounds;
const M = 0.02; // tolerance for the bounds check
const inBounds = (lng, lat) => lng >= W - M && lng <= E + M && lat >= S - M && lat <= N + M;

// ---- structure + coverage, cell by cell (objects repeat across cells they span) ----
const files = (await readdir(join(DIR, 'osm'))).filter((f) => f !== 'index.json');
const buildings = new Map();
const roads = new Map();
const pois = new Map();
let badPoly = 0, badLine = 0, oob = 0, unreadable = 0;

for (const f of files) {
  let cell;
  try {
    cell = JSON.parse(await readFile(join(DIR, 'osm', f), 'utf8'));
  } catch {
    unreadable++;
    continue;
  }
  for (const b of cell.buildings) {
    if (!Array.isArray(b.poly) || b.poly.length < 3 || !b.poly.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) badPoly++;
    else if (!b.poly.every((p) => inBounds(p[0], p[1]))) oob++;
    buildings.set(b.id, b.tags);
  }
  for (const r of cell.roads) {
    if (!Array.isArray(r.line) || r.line.length < 2) badLine++;
    roads.set(r.id, r.tags);
  }
  for (const p of cell.pois) pois.set(p.id, p.tags);
}

const pct = (n, total) => `${((100 * n) / total).toFixed(1)}%`;
const has = (map, keys) => [...map.values()].filter((t) => keys.some((k) => t[k] != null)).length;
const top = (map, key, n = 8) => {
  const c = {};
  for (const t of map.values()) if (t[key]) c[t[key]] = (c[t[key]] ?? 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}:${v}`).join('  ');
};

console.log('\n=== STRUCTURE ===');
console.log('unreadable cells:', unreadable, ' invalid polygons:', badPoly, ' invalid lines:', badLine, ' out of bounds:', oob);

console.log(`\n=== BUILDINGS (${buildings.size}) ===`);
console.log('named:', pct(has(buildings, ['name', 'name:ru']), buildings.size),
  ' levels:', pct(has(buildings, ['building:levels']), buildings.size),
  ' height:', pct(has(buildings, ['height']), buildings.size),
  ' address:', pct(has(buildings, ['addr:street', 'addr:housenumber']), buildings.size));
console.log('contacts — hours:', has(buildings, ['opening_hours']),
  ' phone:', has(buildings, ['phone', 'contact:phone']),
  ' website:', has(buildings, ['website', 'contact:website']),
  ' wikipedia:', has(buildings, ['wikipedia']));
console.log('parts (building:part):', has(buildings, ['building:part']));
console.log('types:', top(buildings, 'building'));

console.log(`\n=== ROADS (${roads.size}) ===`);
console.log('named:', pct(has(roads, ['name', 'name:ru']), roads.size),
  ' surface:', has(roads, ['surface']), ' maxspeed:', has(roads, ['maxspeed']),
  ' lanes:', has(roads, ['lanes']), ' lit:', has(roads, ['lit']),
  ' old name:', has(roads, ['old_name', 'old_name:ru']));
console.log('classes:', top(roads, 'highway', 10));

console.log(`\n=== POIs (${pois.size}) ===`);
console.log('named:', pct(has(pois, ['name', 'name:ru']), pois.size));
console.log('kinds:', top(pois, 'amenity', 8));

// ---- do the landmarks have data? this is what the user actually clicks ----
const city = config.cities[CITY_ID];
console.log('\n=== LANDMARKS: is there object data there? ===');
const cellOf = (lng, lat) => `${Math.floor(lng / index.cell)}_${Math.floor(lat / index.cell)}`;
const cellSet = new Set(index.cells);
for (const lm of city.landmarks) {
  const [lng, lat] = lm.center;
  const ok = inBounds(lng, lat) && cellSet.has(cellOf(lng, lat));
  console.log(`${ok ? 'OK  ' : 'MISS'} ${lm.name}`);
}

// ---- fidelity vs live OSM ----
const sample = [...buildings.entries()].filter(([, t]) => t.name).slice(0, 6).map(([id]) => id);
console.log(`\n=== FIDELITY (${sample.length} named ways vs live Overpass) ===`);
const mirrors = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const q = `[out:json][timeout:25];way(id:${sample.join(',')});out tags;`;
let live = null;
for (const url of mirrors) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'osm-3d-city-audit/1.0' },
      body: 'data=' + encodeURIComponent(q),
      signal: AbortSignal.timeout(30000),
    });
    if (res.ok) {
      live = await res.json();
      break;
    }
  } catch {
    /* next mirror */
  }
}
if (!live) {
  console.log('(Overpass unreachable — skipped; the structural checks above still hold)');
} else {
  const byId = new Map(live.elements.map((e) => [e.id, e.tags ?? {}]));
  let match = 0;
  for (const id of sample) {
    const local = buildings.get(id);
    const remote = byId.get(id) ?? {};
    const keys = ['name', 'building', 'building:levels', 'height'];
    const ok = keys.every((k) => String(local[k] ?? '') === String(remote[k] ?? ''));
    if (ok) match++;
    console.log(`way/${id}: ${ok ? 'MATCH' : 'DIFF '}  "${local.name}"`);
  }
  console.log(`\nfidelity: ${match}/${sample.length} sampled ways match live OSM exactly`);
}
