/**
 * Pure footprint geometry for the building highlight — the maths that used to
 * live inside MapView's effect, extracted so it can be unit-tested on its own.
 *
 * Nothing here touches MapLibre or the DOM: every function is a plain transform
 * over [lng, lat] rings, which is exactly why it is worth testing in isolation.
 */
import { pointInRing } from './pickGeometry';
import type { BuildingShape } from './osmBuilding';

/**
 * How far the highlight shell stands off the building's own walls, in metres.
 *
 * This used to be a *percentage* (1.2% outward). On a 20 m-wide building that is
 * a 12 cm gap — far too little: the shell's walls end up all but coplanar with
 * the building's, the depth buffer cannot decide which is in front, and the
 * highlight breaks into shimmering speckle as the camera moves. A fixed metric
 * offset gives every building, large or small, the same clean separation.
 */
export const OFFSET_M = 0.4;

export const M_PER_DEG_LAT = 111_320;

/** Below this a footprint is degenerate data, not a building. */
export const MIN_PIECE_M2 = 0.2;

/**
 * How much of a tile polygon has to lie inside the selected building before the
 * highlight adopts it, as a share of its outline.
 *
 * Two failures bound this number. Too high, and a building whose OSM outline and
 * tile geometry disagree slightly gets no tile adopted at all — it falls back to
 * one flat height for an outline the map actually draws as two volumes (84 m and
 * 88 m), so the shell sinks into its own roof. Too low, and a tile that fuses a
 * whole terrace of townhouses into one polygon gets adopted for a single house
 * and the highlight spills onto the neighbours (a terraced house is ~1/6 of such
 * a polygon, so anything above ~0.3 rejects it).
 */
export const TILE_INSIDE_SHARE = 0.6;

/**
 * Grow a footprint outward by a fixed distance, offsetting every edge along its
 * own outward normal (a miter offset).
 *
 * The previous version pushed each vertex away from the polygon's *centroid*.
 * That only works for convex shapes: on an L- or U-shaped building the vertices
 * of the inner corner point back toward the centroid, so they were dragged
 * *inward*, the shell folded over itself, and the highlight ended up covering
 * part of the building while its walls sat exactly on the building's own — which
 * is what produced both the half-lit footprint and the shimmering moiré on the
 * wall.
 */
export function inflate(geom: GeoJSON.Geometry, metres = OFFSET_M): GeoJSON.Geometry {
  const growRing = (ring: number[][]): number[][] => {
    if (ring.length < 4) return ring;
    // Work in a locally metric frame: longitude degrees shrink with latitude.
    const lat = ring[0][1];
    const kx = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
    const pts = ring.slice(0, -1); // drop the repeated closing vertex
    const n = pts.length;

    // Ring orientation decides which side of an edge is "out".
    let area = 0;
    for (let i = 0; i < n; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % n];
      area += x1 * y2 - x2 * y1;
    }
    const sign = area >= 0 ? 1 : -1;

    /** Outward unit normal of the edge a→b, in the metric frame. */
    const normal = (a: number[], b: number[]): [number, number] => {
      const dx = (b[0] - a[0]) * kx;
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      return [(sign * dy) / len, (-sign * dx) / len];
    };

    const dLat = metres / M_PER_DEG_LAT;
    const out: number[][] = [];
    for (let i = 0; i < n; i++) {
      const prev = pts[(i - 1 + n) % n];
      const cur = pts[i];
      const next = pts[(i + 1) % n];
      const n1 = normal(prev, cur);
      const n2 = normal(cur, next);
      let bx = n1[0] + n2[0];
      let by = n1[1] + n2[1];
      const blen = Math.hypot(bx, by);
      if (blen < 1e-9) {
        // A spike: the two edges double back. Use one normal as-is.
        bx = n1[0];
        by = n1[1];
      } else {
        bx /= blen;
        by /= blen;
      }
      // Miter length keeps the offset distance constant along both edges, but is
      // clamped so a needle-thin corner cannot shoot off into the distance.
      const cos = Math.max(0.25, bx * n1[0] + by * n1[1]);
      const step = dLat / cos;
      out.push([cur[0] + (bx * step) / kx, cur[1] + by * step]);
    }
    out.push(out[0]);
    return out;
  };
  if (geom.type === 'Polygon') return { type: 'Polygon', coordinates: geom.coordinates.map(growRing) };
  if (geom.type === 'MultiPolygon') {
    return { type: 'MultiPolygon', coordinates: geom.coordinates.map((poly) => poly.map(growRing)) };
  }
  return geom;
}

/** Wrap a single feature in a FeatureCollection. */
export function fc(feature: GeoJSON.Feature): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features: [feature] };
}

/** Ring area in square metres. */
export function ringArea(ring: number[][]): number {
  if (ring.length < 4) return 0;
  const kx = Math.max(0.1, Math.cos((ring[0][1] * Math.PI) / 180)) * M_PER_DEG_LAT;
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    a += x1 * kx * (y2 * M_PER_DEG_LAT) - x2 * kx * (y1 * M_PER_DEG_LAT);
  }
  return Math.abs(a) / 2;
}

/** Ring perimeter in metres. */
export function ringPerimeter(ring: number[][]): number {
  const kx = Math.max(0.1, Math.cos((ring[0][1] * Math.PI) / 180)) * M_PER_DEG_LAT;
  let len = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const dx = (ring[i + 1][0] - ring[i][0]) * kx;
    const dy = (ring[i + 1][1] - ring[i][1]) * M_PER_DEG_LAT;
    len += Math.hypot(dx, dy);
  }
  return len;
}

/**
 * Where a segment first enters a ring, as a fraction of its length (0 = at `a`),
 * or null if it never does.
 *
 * Used to intersect the camera ray with a building's footprint exactly, instead
 * of sampling points along it and hoping one lands inside.
 */
export function segmentEntry(
  ring: [number, number][],
  a: [number, number],
  b: [number, number],
): number | null {
  if (pointInRing(ring, a[0], a[1])) return 0;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let best: number | null = null;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x1, y1] = ring[j];
    const [x2, y2] = ring[i];
    const ex = x2 - x1;
    const ey = y2 - y1;
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-18) continue; // parallel
    const s = ((x1 - a[0]) * ey - (y1 - a[1]) * ex) / denom; // along the segment
    const u = ((x1 - a[0]) * dy - (y1 - a[1]) * dx) / denom; // along the edge
    if (s < 0 || s > 1 || u < 0 || u > 1) continue;
    if (best == null || s < best) best = s;
  }
  return best;
}

/**
 * How far to push *this* footprint out.
 *
 * A blanket 40 cm is right for a building and wrong for a sliver: OSM has plenty
 * of narrow parts (a canopy, a tower's mast), and pushing the two long sides of a
 * strip 40 cm apart turns it inside out — its own faces then fight in the depth
 * buffer and the highlight breaks into hatched moiré. So the offset is capped at
 * a fraction of the shape's own width (area / perimeter ≈ half-width).
 */
export function offsetFor(ring: number[][]): number {
  const halfWidth = ringArea(ring) / Math.max(ringPerimeter(ring), 0.01);
  return Math.min(OFFSET_M, Math.max(0.03, halfWidth * 0.4));
}

/**
 * Points spread across the inside of a ring.
 *
 * One sample is not enough: a concave building's centroid can sit in its own
 * courtyard, and the tiles often draw only part of a footprint — probing a
 * single spot that happens to land on the undrawn part made the highlight fall
 * back to the OSM height (84 m) for a building the map draws at 88 m, leaving
 * the shell sunk into its own roof.
 */
export function insidePoints(ring: [number, number][], limit = 8): [number, number][] {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of ring) {
    cx += x / ring.length;
    cy += y / ring.length;
  }
  const out: [number, number][] = [];
  if (pointInRing(ring, cx, cy)) out.push([cx, cy]);
  const step = Math.max(1, Math.floor(ring.length / limit));
  for (let i = 0; i < ring.length && out.length < limit; i += step) {
    const [vx, vy] = ring[i];
    for (const t of [0.5, 0.25, 0.75]) {
      const px = cx + (vx - cx) * t;
      const py = cy + (vy - cy) * t;
      if (pointInRing(ring, px, py)) {
        out.push([px, py]);
        break;
      }
    }
  }
  return out;
}

/**
 * How much of a tile polygon lies inside the selected building, judged from
 * points *inside* the polygon.
 *
 * Judging it from the polygon's vertices — the obvious thing — does not work:
 * where the tile matches the building exactly, every vertex sits on the shared
 * boundary, where a point-in-polygon test is a coin flip. The share came out
 * around one half for a perfect match, so tiles were adopted or rejected
 * essentially at random.
 */
export function insideShare(ring: [number, number][], shapes: BuildingShape[]): number {
  const probes = insidePoints(ring, 12);
  if (probes.length === 0) return 0;
  let inside = 0;
  for (const [x, y] of probes) {
    if (shapes.some((s) => pointInRing(s.poly, x, y))) inside++;
  }
  return inside / probes.length;
}
