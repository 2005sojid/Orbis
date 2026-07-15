/**
 * A uniform lng/lat grid over the city's OSM objects.
 *
 * Point lookups used to scan all ~43k buildings (and, on a miss, all of them a
 * second time) for every click, and every road for every road click. A city-scale
 * grid turns that into "look at the cell under the cursor and its neighbours":
 * with ~0.002° cells (roughly 170 × 220 m in Tashkent) a lookup touches a few
 * dozen candidates instead of tens of thousands, and the cost stops growing with
 * the size of the city.
 */

/** Cell size in degrees. ~170 m of longitude / ~220 m of latitude at 41°N —
 * comfortably larger than a city block, so a footprint spans few cells. */
const CELL = 0.002;

export interface Grid {
  cell: number;
  /** cell key → indices of the objects that touch it */
  buckets: Map<number, number[]>;
}

/** Pack cell coordinates into one number so the map key needs no string alloc. */
const key = (cx: number, cy: number): number => cx * 100000 + cy;

const cellOf = (v: number, cell: number): number => Math.floor(v / cell);

/**
 * Build the grid. `coordsOf(i)` returns the object's coordinates as [lng, lat]
 * pairs — a ring for a polygon, a line for a road, a single point for a POI. An
 * object is registered in every cell its bounding box covers, so any point that
 * can fall inside it is found by looking in that point's cell.
 */
export function buildGrid(count: number, coordsOf: (i: number) => [number, number][]): Grid {
  const buckets = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const coords = coordsOf(i);
    if (coords.length === 0) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of coords) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    for (let cx = cellOf(minX, CELL); cx <= cellOf(maxX, CELL); cx++) {
      for (let cy = cellOf(minY, CELL); cy <= cellOf(maxY, CELL); cy++) {
        const k = key(cx, cy);
        const bucket = buckets.get(k);
        if (bucket) bucket.push(i);
        else buckets.set(k, [i]);
      }
    }
  }
  return { cell: CELL, buckets };
}

/**
 * Indices of every object registered in the cell containing (lng, lat) and in
 * the `ring` cells around it. `ring = 1` covers the 3×3 block — enough for a
 * containment test plus a near-miss; `ring = 2` widens the net for a
 * nearest-object fallback. Each index is yielded at most once.
 */
export function* cellsAround(grid: Grid, lng: number, lat: number, ring = 1): Generator<number> {
  const cx = cellOf(lng, grid.cell);
  const cy = cellOf(lat, grid.cell);
  const seen = new Set<number>();
  for (let dx = -ring; dx <= ring; dx++) {
    for (let dy = -ring; dy <= ring; dy++) {
      const bucket = grid.buckets.get(key(cx + dx, cy + dy));
      if (!bucket) continue;
      for (const i of bucket) {
        if (seen.has(i)) continue;
        seen.add(i);
        yield i;
      }
    }
  }
}
