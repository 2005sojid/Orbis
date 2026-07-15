/**
 * The city's own OSM data, served from the downloaded bundle in `public/<city>/`.
 *
 * The bundle covers the whole tiled area, which is far too much geometry to hold
 * in one file, so it is cut into a grid of cells (`osm/{cx}_{cy}.json`). A click
 * loads the cell it lands in plus its neighbours and nothing else; cells are
 * cached and indexed once. Names live in their own small `search.json`, so the
 * search box never waits for geometry.
 *
 * Everything a click needs is answered from this module: which building/road is
 * under the point, the building's *complete* footprint (tiles only carry clipped
 * fragments), the other footprints that make up the same structure, and the POIs
 * inside it.
 */
import { parseBuildingTags, type BuildingOsm, type BuildingShape } from './osmBuilding';
import { parseRoadTags, type RoadOsm } from './osmRoad';
import { pointInRing } from './pickGeometry';
import { describeKind, heightFromTags, pickName, type Tags } from './osmTags';
import { buildGrid, cellsAround, type Grid } from './spatialIndex';
import { clusterBuildings, principalPart } from './buildingCluster';
import { CITY_ID } from '../config/city';
import type { PoiHit } from '../types';

interface OfflineBuilding {
  id: number;
  poly: [number, number][];
  tags: Tags;
}
interface OfflineRoad {
  id: number;
  line: [number, number][];
  tags: Tags;
}
interface OfflinePoiNode {
  id: number;
  lng: number;
  lat: number;
  tags: Tags;
}
interface CellData {
  buildings: OfflineBuilding[];
  roads: OfflineRoad[];
  pois: OfflinePoiNode[];
}
/** A loaded cell plus the spatial indexes over its contents. */
interface Cell extends CellData {
  buildingGrid: Grid;
  roadGrid: Grid;
  poiGrid: Grid;
}

interface OfflineMeta {
  city?: string;
  tileBounds?: [number, number, number, number];
  osmBounds?: [number, number, number, number];
  cell?: number;
}

interface OsmIndex {
  cell: number;
  bounds: [number, number, number, number];
  cells: string[];
}

/** A search hit: what it is called, where it is, what kind of thing it is. */
export interface OfflinePlace {
  name: string;
  lng: number;
  lat: number;
  kind: string;
}

const BASE = `/${CITY_ID}`;

// ---------------------------------------------------------------- metadata

let metaPromise: Promise<OfflineMeta | null> | null = null;
function meta(): Promise<OfflineMeta | null> {
  if (!metaPromise) {
    metaPromise = fetch(`${BASE}/metadata.json`, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<OfflineMeta>) : null))
      .catch(() => null);
  }
  return metaPromise;
}

let indexPromise: Promise<OsmIndex | null> | null = null;
function osmIndex(): Promise<OsmIndex | null> {
  if (!indexPromise) {
    indexPromise = fetch(`${BASE}/osm/index.json`)
      .then((r) => (r.ok ? (r.json() as Promise<OsmIndex>) : null))
      .catch(() => null);
  }
  return indexPromise;
}

/** True when a downloaded offline bundle is present. */
export async function offlineAvailable(): Promise<boolean> {
  return !!(await meta());
}

/** Camera limit for offline mode as MapLibre bounds [[W,S],[E,N]], from the
 * bundle metadata — so any downloaded city works with no code change. */
export async function offlineCameraBounds(): Promise<[[number, number], [number, number]] | null> {
  const b = (await meta())?.tileBounds;
  return b ? [[b[0], b[1]], [b[2], b[3]]] : null;
}

/** [W,S,E,N] region the object data covers, or null. */
export async function offlineOsmBounds(): Promise<[number, number, number, number] | null> {
  return (await meta())?.osmBounds ?? null;
}

// ---------------------------------------------------------------- cells

const CELL_FALLBACK = 0.01;
const cellCache = new Map<string, Promise<Cell | null>>();
let cellSize = CELL_FALLBACK;
let knownCells: Set<string> | null = null;

async function ready(): Promise<number> {
  const ix = await osmIndex();
  if (ix) {
    cellSize = ix.cell;
    knownCells ??= new Set(ix.cells);
  }
  return cellSize;
}

function loadCell(key: string): Promise<Cell | null> {
  let p = cellCache.get(key);
  if (!p) {
    p = fetch(`${BASE}/osm/${key}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<CellData>) : null))
      .then((d) =>
        d
          ? {
              ...d,
              buildingGrid: buildGrid(d.buildings.length, (i) => d.buildings[i].poly),
              roadGrid: buildGrid(d.roads.length, (i) => d.roads[i].line),
              poiGrid: buildGrid(d.pois.length, (i) => [[d.pois[i].lng, d.pois[i].lat]]),
            }
          : null,
      )
      .catch(() => null);
    cellCache.set(key, p);
  }
  return p;
}

/** The cell containing the point plus its 8 neighbours: an object near a cell
 * border is registered in every cell its bounds touch, but a lookup close to the
 * edge still has to look next door. */
async function cellsNear(lng: number, lat: number): Promise<Cell[]> {
  const cell = await ready();
  const keys: string[] = [];
  const cx = Math.floor(lng / cell);
  const cy = Math.floor(lat / cell);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const key = `${cx + dx}_${cy + dy}`;
      if (!knownCells || knownCells.has(key)) keys.push(key);
    }
  }
  const loaded = await Promise.all(keys.map(loadCell));
  return loaded.filter((c): c is Cell => c !== null);
}

/** Load the data around a point ahead of time (e.g. where the camera is heading),
 * so the click that follows is instant. */
export function preloadAround(lng: number, lat: number): void {
  void cellsNear(lng, lat);
}

/** Warm up the index + search list without pulling any geometry. */
export function preloadOfflineData(): void {
  void osmIndex();
  void searchList();
}

/**
 * Everything offline mode needs before it can answer anything: the bundle
 * metadata, the cell index, the search index, and the data around the given
 * point. Resolves false if any of it is missing — the UI says so instead of
 * dropping the user into a map that silently knows nothing.
 */
export async function prepareOffline(lng: number, lat: number): Promise<boolean> {
  const [m, ix, list, cells] = await Promise.all([
    meta(),
    osmIndex(),
    searchList(),
    cellsNear(lng, lat),
  ]);
  return !!m && !!ix && !!list && cells.length > 0;
}

// ---------------------------------------------------------------- geometry helpers

function distToLine(line: [number, number][], lng: number, lat: number): number {
  let min = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const [bx, by] = line[i];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((lng - ax) * dx + (lat - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    min = Math.min(min, Math.hypot(lng - (ax + t * dx), lat - (ay + t * dy)));
  }
  return min;
}

// ---------------------------------------------------------------- buildings

const POI_KINDS = ['amenity', 'shop', 'tourism', 'office', 'leisure', 'healthcare'];
const isPoi = (tags: Tags): boolean => POI_KINDS.some((k) => k in tags);

function poisInside(cells: Cell[], polys: [number, number][][]): PoiHit[] {
  const hits: PoiHit[] = [];
  const seen = new Set<number>();
  for (const cell of cells) {
    for (const p of cell.pois) {
      if (seen.has(p.id)) continue;
      if (!polys.some((poly) => pointInRing(poly, p.lng, p.lat))) continue;
      seen.add(p.id);
      const name = pickName(p.tags);
      if (!name || !isPoi(p.tags)) continue;
      hits.push({ osmId: `node/${p.id}`, name, kind: describeKind(p.tags) });
      if (hits.length >= 16) return hits;
    }
  }
  return hits;
}

/** Every distinct building in the loaded cells (cells overlap on their edges). */
function allBuildings(cells: Cell[]): OfflineBuilding[] {
  const byId = new Map<number, OfflineBuilding>();
  for (const cell of cells) for (const b of cell.buildings) byId.set(b.id, b);
  return [...byId.values()];
}

/**
 * The building at a point.
 *
 * Strictly containment-based: if the point is not inside a footprint, there is no
 * building here and we say so. The old "nearest footprint within 60 m" fallback
 * is what produced buildings out of thin air when you clicked a road.
 *
 * With `whole`, the answer describes the entire structure (all touching parts),
 * not the single OSM way that happens to contain the point.
 */
export async function offlineBuildingAt(lng: number, lat: number, whole = true): Promise<BuildingOsm | null> {
  const cells = await cellsNear(lng, lat);
  let hit: OfflineBuilding | null = null;
  for (const cell of cells) {
    for (const i of cellsAround(cell.buildingGrid, lng, lat, 1)) {
      const b = cell.buildings[i];
      if (b.poly.length >= 3 && pointInRing(b.poly, lng, lat)) {
        // A `building:part` sits inside its parent building; the part is the more
        // specific answer, so prefer it over a plain outline.
        if (!hit || (b.tags['building:part'] && !hit.tags['building:part'])) hit = b;
      }
    }
  }
  if (!hit) return null;

  const cluster = whole ? clusterBuildings(allBuildings(cells), hit) : [hit];
  const main = whole ? principalPart(cluster) : hit;
  const parsed = parseBuildingTags(main.tags);

  // Each part keeps its own height and base — that is what makes a highlighted
  // tower look like a tower rather than a solid block of its total height.
  const shapes: BuildingShape[] = cluster.map((b) => {
    const base = parseFloat(b.tags.min_height ?? '');
    return {
      poly: b.poly,
      heightM: heightFromTags(b.tags),
      baseM: Number.isFinite(base) && base > 0 ? base : undefined,
    };
  });
  // The structure's height is its tallest part, not the height of whichever slab
  // the click happened to land on.
  const heightM = Math.max(parsed.heightM ?? 0, ...shapes.map((s) => s.heightM ?? 0)) || undefined;

  return {
    ...parsed,
    heightM,
    // The bundle stores multipolygon relations under a negated id, so that a
    // relation and a way sharing a number stay distinct objects.
    osmId: main.id < 0 ? `relation/${-main.id}` : `way/${main.id}`,
    polygon: main.poly,
    shapes,
    parts: cluster.length,
    pois: poisInside(cells, shapes.map((s) => s.poly)),
  };
}

// Pedestrian ways that share the road bundle but are never rendered as clickable
// road lines. A click always lands on a *rendered* (vehicular) road, so when the
// caller says so, one of these must not win the lookup just by being a metre
// closer — that is what made clicking a street pop up the sidewalk beside it.
const PED_HIGHWAY = new Set([
  'footway', 'path', 'steps', 'pedestrian', 'cycleway', 'bridleway', 'corridor', 'platform',
]);

/**
 * The road nearest a point, within ~30 m. With `preferVehicular` (set when the
 * click resolved a rendered road), a sidewalk/footpath can only win if there is
 * no drivable road nearby — otherwise the drivable one is kept even when a
 * footway lies a little closer.
 */
export async function offlineRoadAt(
  lng: number,
  lat: number,
  preferVehicular = false,
): Promise<RoadOsm | null> {
  const cells = await cellsNear(lng, lat);
  let best: OfflineRoad | null = null;
  let bestD = 0.0003; // ~30 m
  let veh: OfflineRoad | null = null;
  let vehD = 0.0003;
  for (const cell of cells) {
    for (const i of cellsAround(cell.roadGrid, lng, lat, 1)) {
      const r = cell.roads[i];
      const d = distToLine(r.line, lng, lat);
      if (d < bestD) {
        bestD = d;
        best = r;
      }
      if (d < vehD && !PED_HIGHWAY.has(r.tags.highway ?? '')) {
        vehD = d;
        veh = r;
      }
    }
  }
  const chosen = preferVehicular && veh ? veh : best;
  if (!chosen) return null;
  return { ...parseRoadTags(chosen.tags), osmId: `way/${chosen.id}`, line: chosen.line };
}

/** Is there local building data at this point at all? Used to tell "no building
 * here" apart from "this area isn't in the downloaded bundle". */
export async function hasLocalData(lng: number, lat: number): Promise<boolean> {
  const b = await offlineOsmBounds();
  return !!b && lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3];
}

// ---------------------------------------------------------------- search

interface SearchEntry {
  n: string; // display name
  v: string; // all name variants + address, for matching
  k: string; // kind
  x: number;
  y: number;
}

let searchPromise: Promise<SearchEntry[] | null> | null = null;
let haystack: string[] | null = null;

function searchList(): Promise<SearchEntry[] | null> {
  if (!searchPromise) {
    searchPromise = fetch(`${BASE}/search.json`)
      .then((r) => (r.ok ? (r.json() as Promise<SearchEntry[]>) : null))
      .then((list) => {
        if (list) haystack = list.map((e) => `${e.n} ${e.v}`.toLowerCase());
        return list;
      })
      .catch(() => null);
  }
  return searchPromise;
}

// Tashkent's OSM names are mostly Uzbek Latin, so a Cyrillic query is also tried
// transliterated ("Навои" → "navoi" matches "Navoiy").
const CYR2LAT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', ғ: "g'", д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z',
  и: 'i', й: 'y', к: 'k', қ: 'q', л: 'l', м: 'm', н: 'n', о: 'o', ў: "o'", п: 'p',
  р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ҳ: 'h', ц: 'ts', ч: 'ch', ш: 'sh',
  щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
function translit(s: string): string {
  let out = '';
  for (const ch of s) out += ch in CYR2LAT ? CYR2LAT[ch] : ch;
  return out;
}

/** Score a haystack against one query token. Lower is better; -1 = no match. */
function scoreToken(hay: string, token: string): number {
  const at = hay.indexOf(token);
  if (at < 0) return -1;
  if (at === 0) return 0; // starts with it
  if (hay[at - 1] === ' ' || hay[at - 1] === ',') return 1; // starts a word
  return 3; // matches mid-word
}

/**
 * Search the loaded city. Every query token has to match somewhere, so "навои
 * театр" finds the theatre on Navoi street regardless of word order, and hits
 * that start a name outrank hits buried inside one.
 */
export async function searchOffline(query: string, limit = 8): Promise<OfflinePlace[]> {
  const list = await searchList();
  const q = query.trim().toLowerCase();
  if (!list || !haystack || q.length < 2) return [];

  const tokens = q.split(/\s+/).filter(Boolean);
  const variants = tokens.map((t) => (translit(t) !== t ? [t, translit(t)] : [t]));

  const scored: Array<{ e: SearchEntry; score: number }> = [];
  for (let i = 0; i < list.length; i++) {
    const hay = haystack[i];
    let score = 0;
    let ok = true;
    for (const forms of variants) {
      let best = -1;
      for (const form of forms) {
        const s = scoreToken(hay, form);
        if (s >= 0 && (best < 0 || s < best)) best = s;
      }
      if (best < 0) {
        ok = false;
        break;
      }
      score += best;
    }
    if (!ok) continue;
    // Shorter names are the more likely target ("Navoiy ko'chasi" over
    // "Navoiy ko'chasi 13, kv. 4"), and streets outrank individual houses.
    scored.push({ e: list[i], score: score * 10 + Math.min(list[i].n.length, 60) / 10 });
    if (scored.length > 4000) break;
  }
  scored.sort((a, b) => a.score - b.score);

  const seen = new Set<string>();
  const out: OfflinePlace[] = [];
  for (const { e } of scored) {
    const key = `${e.n.toLowerCase()}|${e.k}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: e.n, lng: e.x, lat: e.y, kind: kindLabel(e.k) });
    if (out.length >= limit) break;
  }
  return out;
}

const ROAD_KINDS = new Set([
  'residential', 'primary', 'secondary', 'tertiary', 'service', 'footway', 'living_street',
  'path', 'steps', 'pedestrian', 'trunk', 'motorway', 'track', 'cycleway', 'unclassified',
]);

/** The search index stores a bare kind value ("cafe", "residential", "yes"); put
 * it back under a plausible tag key so the shared describeKind() can translate
 * it. `yes` is the untyped `building=yes` — call it what it is. */
function kindLabel(kind: string): string {
  if (kind === 'yes' || kind === 'building') return 'здание';
  const key = ROAD_KINDS.has(kind) ? 'highway' : 'amenity';
  return describeKind({ [key]: kind }) ?? kind;
}
