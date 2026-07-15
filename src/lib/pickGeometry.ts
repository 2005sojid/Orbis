/**
 * Extract the single sub-feature under a point from a tile feature.
 *
 * OpenFreeMap batches many buildings (and road segments) into one MultiPolygon /
 * MultiLineString feature, so clicking returns a merged blob. These helpers pull
 * out just the polygon that contains the click (or the nearest line component),
 * giving a true single-feature selection with no network round-trip.
 */

/** Ray-casting point-in-polygon on a [lng, lat][] ring. */
export function pointInRing(ring: number[][], lng: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const hit = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

/** The polygon (with its holes) containing the point, or null. */
export function subPolygonAt(geom: GeoJSON.Geometry, lng: number, lat: number): GeoJSON.Polygon | null {
  if (geom.type === 'Polygon') {
    return pointInRing(geom.coordinates[0], lng, lat) ? geom : null;
  }
  if (geom.type === 'MultiPolygon') {
    for (const poly of geom.coordinates) {
      if (pointInRing(poly[0], lng, lat)) return { type: 'Polygon', coordinates: poly };
    }
  }
  return null;
}

function distToSegment(px: number, py: number, a: number[], b: number[]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - a[0]) * dx + (py - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

function distToLine(coords: number[][], lng: number, lat: number): number {
  let min = Infinity;
  for (let i = 1; i < coords.length; i++) min = Math.min(min, distToSegment(lng, lat, coords[i - 1], coords[i]));
  return min;
}

function distToRing(ring: number[][], lng: number, lat: number): number {
  let min = Infinity;
  for (let i = 1; i < ring.length; i++) min = Math.min(min, distToSegment(lng, lat, ring[i - 1], ring[i]));
  return min;
}

/**
 * The best single polygon for a click: the one containing the point, else the
 * nearest polygon within the same tile feature. The fallback matters for tilted
 * 3D — clicking a tall roof unprojects to a ground point behind the footprint,
 * so containment misses, but the returned feature's nearest (often only)
 * polygon is still the right building.
 */
export function pickPolygon(geom: GeoJSON.Geometry, lng: number, lat: number): GeoJSON.Polygon | null {
  const inside = subPolygonAt(geom, lng, lat);
  if (inside) return inside;
  const polys =
    geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  let best: number[][][] | null = null;
  let bestDist = Infinity;
  for (const poly of polys) {
    const d = distToRing(poly[0], lng, lat);
    if (d < bestDist) {
      bestDist = d;
      best = poly;
    }
  }
  return best ? { type: 'Polygon', coordinates: best } : null;
}

/** Simple vertex-average centroid of a polygon's outer ring. */
export function polygonCentroid(poly: GeoJSON.Polygon): [number, number] {
  const ring = poly.coordinates[0];
  let x = 0;
  let y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return [x / ring.length, y / ring.length];
}

/** Closest point on segment a-b to (px,py), as [x,y]. */
function closestOnSegment(px: number, py: number, a: number[], b: number[]): [number, number] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - a[0]) * dx + (py - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return [a[0] + t * dx, a[1] + t * dy];
}

/**
 * The closest point on a line / multi-line geometry to (lng, lat), in lng/lat.
 * Used to snap a click onto the road it actually hit, so the follow-up OSM
 * lookup resolves *that* road instead of a sidewalk a few metres to the side.
 * Null for non-line geometry.
 */
export function nearestOnLine(geom: GeoJSON.Geometry, lng: number, lat: number): [number, number] | null {
  const lines =
    geom.type === 'LineString'
      ? [geom.coordinates]
      : geom.type === 'MultiLineString'
        ? geom.coordinates
        : [];
  let best: [number, number] | null = null;
  let bestDist = Infinity;
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const p = closestOnSegment(lng, lat, line[i - 1], line[i]);
      const d = Math.hypot(lng - p[0], lat - p[1]);
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
  }
  return best;
}

/** The nearest line component of the feature to the point, or null. */
export function subLineAt(geom: GeoJSON.Geometry, lng: number, lat: number): GeoJSON.LineString | null {
  if (geom.type === 'LineString') return geom;
  if (geom.type === 'MultiLineString') {
    let best: number[][] | null = null;
    let bestDist = Infinity;
    for (const line of geom.coordinates) {
      const d = distToLine(line, lng, lat);
      if (d < bestDist) {
        bestDist = d;
        best = line;
      }
    }
    return best ? { type: 'LineString', coordinates: best } : null;
  }
  return null;
}
