/**
 * Build the offline bundle for a city into `public/<city>/`:
 *
 *   tiles/{z}/{x}/{y}.pbf          OpenFreeMap vector tiles (z0..14)
 *   fonts/{fontstack}/{range}.pbf  glyphs for the labels
 *   osm/{cx}_{cy}.json             OSM objects, cut into a grid of cells
 *   osm/index.json                 which cells exist + the grid's geometry
 *   search.json                    every named object, for the search box
 *   metadata.json                  bounds, zooms, versions, counts
 *
 * The OSM data is *chunked* on purpose. The city covers ~9x the area the old
 * single `osm.json` did, which as one file would be far too big to fetch and
 * parse in a browser — so the map loads only the cells it needs, when a click or
 * the camera needs them. Search stays instant because names live in their own
 * small index instead of inside the geometry.
 *
 * Usage (needs internet):
 *   node scripts/download-offline.mjs                 # everything, active city
 *   node scripts/download-offline.mjs --osm-only      # skip tiles + fonts
 *   node scripts/download-offline.mjs --city tashkent
 *
 * Overpass responses are cached under `.osm-cache/` so an interrupted run
 * resumes instead of re-downloading hundreds of MB.
 */
import { mkdir, writeFile, readFile, access, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const OSM_ONLY = args.includes('--osm-only');
const TILES_ONLY = args.includes('--tiles-only');
const cityArg = args.indexOf('--city');

const config = JSON.parse(await readFile(join(process.cwd(), 'cities.json'), 'utf8'));
const CITY_ID = cityArg >= 0 ? args[cityArg + 1] : config.active;
const CITY = config.cities[CITY_ID];
if (!CITY) {
  console.error(`Unknown city "${CITY_ID}". Known: ${Object.keys(config.cities).join(', ')}`);
  process.exit(1);
}
console.log(`City: ${CITY.name} (${CITY_ID})`);

const OUT = join(process.cwd(), 'public', CITY_ID);
const CACHE = join(process.cwd(), '.osm-cache', CITY_ID);
const TILE_BBOX = CITY.tileBbox; // [W,S,E,N] — the tiled map area
const OSM_BBOX = CITY.osmBbox; // [W,S,E,N] — where object attributes are wanted
const MIN_Z = 0;
const MAX_Z = 14;

/** Storage cell size in degrees (~0.9 x 1.1 km here). A click loads the cell it
 * lands in plus its neighbours, so this is also the unit of network traffic. */
const CELL = 0.01;
/** Overpass query box. Big enough to keep the number of requests sane, small
 * enough that a public instance will actually answer within its timeout. */
const QUERY_STEP = 0.06;

const FONTS = ['Noto Sans Regular', 'Noto Sans Bold'];
// Every glyph range the city's labels can hit. Not cosmetic: a label needing a
// range that isn't here makes MapLibre drop the *whole tile* — buildings
// included — so the offline map goes blank. Uzbek names need 512-767 (ʻ, ʼ) and
// 8192-8447 (typographic quotes).
const RANGES = ['0-255', '256-511', '512-767', '768-1023', '1024-1279', '1280-1535', '7680-7935', '8192-8447'];

const exists = async (p) => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

async function fetchBuf(url, opts) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(opts?.timeout ?? 30000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}
async function save(path, buf) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buf);
}
async function pool(items, size, worker) {
  let i = 0;
  let done = 0;
  const runners = Array.from({ length: size }, async () => {
    while (i < items.length) {
      await worker(items[i++]);
      if (++done % 40 === 0) process.stdout.write(`  ${done}/${items.length}\r`);
    }
  });
  await Promise.all(runners);
}

// --- 1. Tiles + fonts ---
let version = 'unknown';
if (!OSM_ONLY) {
  const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
  const template = tj.tiles[0];
  version = template.match(/planet\/([^/]+)\//)?.[1] ?? 'unknown';
  console.log('OpenFreeMap tile version:', version);

  const tileJobs = [];
  for (let z = MIN_Z; z <= MAX_Z; z++) {
    const x0 = lon2x(TILE_BBOX[0], z);
    const x1 = lon2x(TILE_BBOX[2], z);
    const y0 = lat2y(TILE_BBOX[3], z);
    const y1 = lat2y(TILE_BBOX[1], z);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tileJobs.push({ z, x, y });
  }
  console.log(`Tiles: ${tileJobs.length} (z${MIN_Z}-${MAX_Z})…`);
  await pool(tileJobs, 10, async ({ z, x, y }) => {
    const path = join(OUT, 'tiles', String(z), String(x), `${y}.pbf`);
    if (await exists(path)) return;
    try {
      const buf = await fetchBuf(template.replace('{z}', z).replace('{x}', x).replace('{y}', y));
      if (buf.byteLength > 0) await save(path, buf);
    } catch {
      /* missing tile — skip */
    }
  });

  console.log('\nFonts…');
  for (const font of FONTS) {
    for (const range of RANGES) {
      try {
        const buf = await fetchBuf(`https://tiles.openfreemap.org/fonts/${encodeURIComponent(font)}/${range}.pbf`);
        await save(join(OUT, 'fonts', font, `${range}.pbf`), buf);
      } catch (e) {
        console.log('  font miss', font, range, String(e.message));
      }
    }
  }
} else {
  try {
    version = JSON.parse(await readFile(join(OUT, 'metadata.json'), 'utf8')).tileVersion ?? 'unknown';
  } catch {
    /* first run */
  }
  console.log('--osm-only: skipping tiles and fonts.');
}
if (TILES_ONLY) {
  console.log('--tiles-only: done.');
  process.exit(0);
}

// --- 2. OSM objects, one Overpass query box at a time ---
// Tag whitelists: these are exactly the tags the info cards can render. Anything
// dropped here can never reach the screen. Mapper metadata (source, check_date)
// and rare language variants stay out so the bundle doesn't balloon.
const NAME_TAGS = ['name', 'name:ru', 'name:en', 'name:uz', 'old_name', 'old_name:ru', 'alt_name', 'brand'];
const CONTACT_TAGS = [
  'website', 'contact:website', 'phone', 'contact:phone', 'email', 'contact:email',
  'opening_hours', 'wikipedia', 'wikidata', 'wheelchair', 'internet_access', 'operator',
];
const B_TAGS = [
  ...NAME_TAGS, ...CONTACT_TAGS,
  'building', 'building:part', 'man_made', 'building:levels', 'building:levels:underground', 'height', 'min_height',
  'building:material', 'material', 'building:colour', 'roof:shape', 'roof:levels', 'roof:material',
  'roof:colour', 'start_date', 'construction_date',
  'addr:street', 'addr:housenumber', 'addr:place', 'addr:postcode', 'addr:city',
  'amenity', 'shop', 'office', 'tourism', 'leisure', 'historic', 'healthcare', 'government',
  'religion', 'denomination', 'cuisine', 'description', 'access',
];
const R_TAGS = [
  ...NAME_TAGS, ...CONTACT_TAGS,
  'highway', 'ref', 'surface', 'smoothness', 'oneway', 'lanes', 'turn:lanes', 'maxspeed',
  'maxweight', 'maxheight', 'width', 'bridge', 'tunnel', 'layer', 'lit', 'sidewalk',
  'cycleway', 'cycleway:both', 'bicycle', 'foot', 'service', 'living_street', 'incline',
  'access', 'hgv', 'toll', 'junction',
];
const P_TAGS = [
  ...NAME_TAGS, ...CONTACT_TAGS,
  'amenity', 'shop', 'tourism', 'office', 'leisure', 'healthcare', 'cuisine', 'public_transport',
  'atm', 'outdoor_seating', 'takeaway', 'delivery', 'smoking', 'fee', 'level',
];
const pick = (tags, keys) => {
  const o = {};
  for (const k of keys) if (tags[k] != null) o[k] = tags[k];
  return o;
};

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.osm.ch/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

/**
 * Two query sets per box.
 *
 * `main` is the bulk: building outlines, roads, POI nodes.
 *
 * `extra` picks up the structures OSM does *not* tag `building`: a tower is
 * usually `man_made=tower` with `building:part` slabs, and querying only
 * `way["building"]` left the TV tower (and every mast, chimney and water tower)
 * with no attributes at all — it rendered from the tiles but a click found
 * nothing behind it. It is a separate query so it can be added to an existing
 * cache without re-downloading the hundreds of MB the main set costs.
 */
const QUERY_SETS = {
  main: ([w, s, e, n]) => {
    const bb = `${s},${w},${n},${e}`;
    return (
      `[out:json][timeout:600];(` +
      `way["building"](${bb});` +
      `way["highway"](${bb});` +
      `node["amenity"](${bb});node["shop"](${bb});node["tourism"](${bb});` +
      `node["office"](${bb});node["leisure"](${bb});node["healthcare"](${bb});` +
      `node["public_transport"="station"](${bb});` +
      `);out tags geom;`
    );
  },
  extra: ([w, s, e, n]) => {
    const bb = `${s},${w},${n},${e}`;
    return (
      `[out:json][timeout:600];(` +
      `way["building:part"](${bb});` +
      `way["man_made"~"^(tower|mast|water_tower|chimney|storage_tank|silo)$"](${bb});` +
      `);out tags geom;`
    );
  },
  // Buildings mapped as multipolygon relations (a courtyard, a complex outline).
  // They are a minority, but they were ~20% of the buildings a click could not
  // resolve: the tile shows them, `way["building"]` never returns them.
  // `out body geom` and not `out tags geom`: in `tags` mode Overpass prints a
  // relation's tags but not its members, so the geometry never arrives and the
  // whole set silently comes back useless.
  rel: ([w, s, e, n]) => {
    const bb = `${s},${w},${n},${e}`;
    return `[out:json][timeout:600];relation["building"](${bb});out body geom;`;
  },
};

/** Fetch one query box, with retries and a disk cache so a rerun resumes. */
async function fetchBox(box, i, total, set = 'main') {
  const suffix = set === 'main' ? '' : `.${set}`;
  const cachePath = join(CACHE, `${box.map((v) => v.toFixed(3)).join('_')}${suffix}.json`);
  if (await exists(cachePath)) {
    process.stdout.write(`  [${i + 1}/${total}] ${set}: cached\n`);
    return JSON.parse(await readFile(cachePath, 'utf8'));
  }
  const body = 'data=' + encodeURIComponent(QUERY_SETS[set](box));
  for (let attempt = 0; attempt < 6; attempt++) {
    const ep = ENDPOINTS[attempt % ENDPOINTS.length];
    try {
      const buf = await fetchBuf(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'osm-3d-city/1.0' },
        body,
        timeout: 600000,
      });
      const json = JSON.parse(buf.toString());
      await save(cachePath, Buffer.from(JSON.stringify(json)));
      process.stdout.write(
        `  [${i + 1}/${total}] ${set}: ${json.elements?.length ?? 0} elements (${(buf.length / 1e6).toFixed(1)} MB)\n`,
      );
      return json;
    } catch (err) {
      const msg = String(err.message).slice(0, 40);
      process.stdout.write(`  [${i + 1}/${total}] ${ep.split('/')[2]} failed (${msg}), retrying…\n`);
      await sleep(8000);
    }
  }
  console.log(`  [${i + 1}/${total}] GIVING UP on this box — bundle will have a hole here.`);
  return { elements: [] };
}

const boxes = [];
for (let w = OSM_BBOX[0]; w < OSM_BBOX[2]; w += QUERY_STEP) {
  for (let s = OSM_BBOX[1]; s < OSM_BBOX[3]; s += QUERY_STEP) {
    boxes.push([
      +w.toFixed(4),
      +s.toFixed(4),
      +Math.min(w + QUERY_STEP, OSM_BBOX[2]).toFixed(4),
      +Math.min(s + QUERY_STEP, OSM_BBOX[3]).toFixed(4),
    ]);
  }
}
console.log(`OSM: ${boxes.length} Overpass query boxes over ${OSM_BBOX.join(', ')}`);

const cellKey = (lng, lat) => `${Math.floor(lng / CELL)}_${Math.floor(lat / CELL)}`;
/** Every cell an object's bounding box touches — so a lookup in the cell under
 * the cursor always sees objects that merely overlap it (long roads especially). */
function cellsOf(coords) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of coords) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const out = [];
  for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++) {
    for (let cy = Math.floor(minY / CELL); cy <= Math.floor(maxY / CELL); cy++) out.push(`${cx}_${cy}`);
  }
  return out;
}

const cells = new Map(); // key → { buildings, roads, pois }
const searchIndex = [];
const seenIds = new Set();
const round = (v) => Math.round(v * 1e6) / 1e6;
const cellFor = (key) => {
  let c = cells.get(key);
  if (!c) {
    c = { buildings: [], roads: [], pois: [] };
    cells.set(key, c);
  }
  return c;
};
const nameOf = (t) => t['name:ru'] || t.name || t['name:en'] || t['name:uz'];
const kindOf = (t) =>
  t.amenity ?? t.shop ?? t.tourism ?? t.office ?? t.leisure ?? t.healthcare ?? t.man_made ?? t.highway ?? t.building;

let nb = 0, nr = 0, np = 0;
// Roads are one object per OSM way, but a street is many ways — collapse them by
// name so the search box offers "Navoiy ko'chasi" once, not eleven times.
const streets = new Map();

const TOWER_TAGS = ['tower', 'mast', 'water_tower', 'chimney', 'storage_tank', 'silo'];
/** Anything that stands up and can be clicked: a building outline, one of its
 * parts, or a structure OSM files under `man_made` instead. */
const isStructure = (t) => !!t.building || !!t['building:part'] || TOWER_TAGS.includes(t.man_made);

const jobs = [];
for (const set of ['main', 'extra', 'rel']) {
  for (let i = 0; i < boxes.length; i++) jobs.push({ box: boxes[i], i, set });
}

/** Register one building footprint in every cell it touches, and index its name. */
function addBuilding(id, coords, t) {
  const b = { id, poly: coords, tags: pick(t, B_TAGS) };
  for (const key of cellsOf(coords)) cellFor(key).buildings.push(b);
  nb++;
  const name = nameOf(t);
  const addr = [t['addr:street'] ?? t['addr:place'], t['addr:housenumber']].filter(Boolean).join(' ');
  if (!name && !addr) return;
  const c = centroid(coords);
  searchIndex.push({
    n: name ? (addr ? `${name}, ${addr}` : name) : addr,
    v: nameVariants(t) + ' ' + addr,
    k: kindOf(t) ?? 'building',
    x: c[0],
    y: c[1],
  });
}

for (const job of jobs) {
  const json = await fetchBox(job.box, job.i, boxes.length, job.set);
  for (const el of json.elements ?? []) {
    if (seenIds.has(el.type + el.id)) continue; // boxes overlap on their edges
    seenIds.add(el.type + el.id);
    const t = el.tags ?? {};

    if (el.type === 'relation') {
      // Each outer ring of the multipolygon becomes a footprint. Negative ids keep
      // relations from colliding with ways that happen to share a number.
      for (const m of el.members ?? []) {
        if (m.role !== 'outer' || !m.geometry) continue;
        const coords = m.geometry.filter(Boolean).map((p) => [round(p.lon), round(p.lat)]);
        if (coords.length < 3) continue;
        addBuilding(-el.id, coords, t);
      }
      continue;
    }
    if (el.type === 'node') {
      const poi = { id: el.id, lng: round(el.lon), lat: round(el.lat), tags: pick(t, P_TAGS) };
      cellFor(cellKey(poi.lng, poi.lat)).pois.push(poi);
      np++;
      const name = nameOf(t);
      if (name) searchIndex.push({ n: name, v: nameVariants(t), k: kindOf(t) ?? 'poi', x: poi.lng, y: poi.lat });
      continue;
    }
    if (el.type !== 'way' || !el.geometry) continue;
    const coords = el.geometry.filter((p) => p).map((p) => [round(p.lon), round(p.lat)]);
    if (coords.length < 2) continue;

    if (isStructure(t)) {
      if (coords.length < 3) continue;
      addBuilding(el.id, coords, t);
    } else if (t.highway) {
      const r = { id: el.id, line: coords, tags: pick(t, R_TAGS) };
      for (const key of cellsOf(coords)) cellFor(key).roads.push(r);
      nr++;
      const name = nameOf(t);
      if (name) {
        const prev = streets.get(name);
        const len = coords.length;
        if (!prev || prev.len < len) {
          streets.set(name, { len, v: nameVariants(t), k: t.highway, c: coords[Math.floor(len / 2)] });
        }
      }
    }
  }
}
for (const [name, s] of streets) {
  searchIndex.push({ n: name, v: s.v, k: s.k, x: s.c[0], y: s.c[1] });
}

function nameVariants(t) {
  return [t.name, t['name:ru'], t['name:en'], t['name:uz'], t.brand, t.old_name, t.alt_name]
    .filter(Boolean)
    .join(' ');
}
function centroid(coords) {
  let x = 0, y = 0;
  for (const p of coords) {
    x += p[0];
    y += p[1];
  }
  return [round(x / coords.length), round(y / coords.length)];
}

// --- 3. Write the bundle ---
await rm(join(OUT, 'osm'), { recursive: true, force: true });
for (const [key, cell] of cells) {
  await save(join(OUT, 'osm', `${key}.json`), Buffer.from(JSON.stringify(cell)));
}
await save(
  join(OUT, 'osm', 'index.json'),
  Buffer.from(JSON.stringify({ cell: CELL, bounds: OSM_BBOX, cells: [...cells.keys()] })),
);
await save(join(OUT, 'search.json'), Buffer.from(JSON.stringify(searchIndex)));
await save(
  join(OUT, 'metadata.json'),
  Buffer.from(
    JSON.stringify(
      {
        city: CITY_ID,
        name: CITY.name,
        tileVersion: version,
        tileBounds: TILE_BBOX,
        osmBounds: OSM_BBOX,
        minzoom: MIN_Z,
        maxzoom: MAX_Z,
        cell: CELL,
        buildings: nb,
        roads: nr,
        pois: np,
        searchEntries: searchIndex.length,
      },
      null,
      2,
    ),
  ),
);
console.log(
  `\nDone. ${nb} buildings, ${nr} roads, ${np} POIs in ${cells.size} cells; ` +
    `${searchIndex.length} search entries. Bundle: public/${CITY_ID}/`,
);
