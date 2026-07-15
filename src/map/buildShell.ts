/**
 * The highlight: the building's own OSM footprints, one feature per part.
 *
 * Geometry comes from OSM, never from the tiles. An earlier version clipped
 * the tile geometry to the OSM outline, reasoning that the tiles are what you
 * actually see. In practice the tiles are a *simplified, stair-stepped*
 * rendering of the same buildings, so the intersection of the two came out as
 * combs, half-buildings and centimetre-wide splinters — a hotel would light
 * up as a row of teeth. The OSM polygon is the real outline of the real
 * building; that is what a selection should show.
 *
 * Heights, on the other hand, come from whatever actually knows one: the
 * part's own OSM tag, else the height the tiles draw *at that part*. Never the
 * height of the part the click landed on — copying that onto its neighbours is
 * what once inflated a hotel's single-storey annexes into 72 m towers. A part
 * no source can vouch for is left out rather than invented.
 *
 * This function is pure: the caller queries the visible building tiles from the
 * map and passes them in, which is what makes it testable without a live map.
 */
import type { BuildingShape } from '../lib/osmBuilding';
import { subPolygonAt, pointInRing } from '../lib/pickGeometry';
import {
  inflate,
  offsetFor,
  ringArea,
  insidePoints,
  insideShare,
  MIN_PIECE_M2,
  TILE_INSIDE_SHARE,
} from '../lib/buildingGeometry';

/** The shape of a rendered building tile this builder reads — a structural
 * subset of MapLibre's MapGeoJSONFeature, so tests can pass plain objects. */
export interface TileFeature {
  geometry: GeoJSON.Geometry;
  properties: Record<string, unknown> | null;
}

export function buildShell(
  tiles: TileFeature[],
  shapes: BuildingShape[],
  picked: { h: number; base: number } | null,
  at: [number, number],
): GeoJSON.FeatureCollection {
  /** The volume the tiles draw at a point, if any. */
  const tileVolumeAt = (lng: number, lat: number): { h: number; base: number } | null => {
    for (const f of tiles) {
      if (!subPolygonAt(f.geometry, lng, lat)) continue;
      const h = Number(f.properties?.render_height);
      if (!Number.isFinite(h) || h <= 0) continue;
      const base = Number(f.properties?.render_min_height);
      return { h, base: Number.isFinite(base) ? base : 0 };
    }
    return null;
  };

  const features: GeoJSON.Feature[] = [];
  // Take the tile's polygons *whole* — never a cut-out of one. A tile polygon
  // that lies inside the building is exactly the volume the map is drawing
  // there, complete with its own height, which is how a complex whose OSM
  // outline is a single ring still lights up section by section.
  const covered: [number, number][][] = [];
  for (const f of tiles) {
    const h = Number(f.properties?.render_height);
    if (!Number.isFinite(h) || h <= 0) continue;
    const baseRaw = Number(f.properties?.render_min_height);
    const base = Number.isFinite(baseRaw) ? baseRaw : 0;
    const polys =
      f.geometry.type === 'Polygon'
        ? [f.geometry.coordinates]
        : f.geometry.type === 'MultiPolygon'
          ? f.geometry.coordinates
          : [];
    for (const poly of polys) {
      const ring = (poly[0] ?? []).map(([x, y]) => [x, y] as [number, number]);
      if (ring.length < 4) continue;
      // Mostly-inside, not merely touching: a tile that fuses this building
      // with its neighbours (a terrace of townhouses comes as one polygon)
      // is rejected here, and the OSM outline below takes over.
      if (insideShare(ring, shapes) < TILE_INSIDE_SHARE) continue;
      if (ringArea(ring) < MIN_PIECE_M2) continue;
      covered.push(ring);
      features.push({
        type: 'Feature',
        geometry: inflate({ type: 'Polygon', coordinates: [ring] }, offsetFor(ring)),
        properties: { render_height: h, render_min_height: base },
      });
    }
  }

  // Anything the tiles did not cover — a building they merged with its
  // neighbours, or one they simply do not draw — falls back to its own OSM
  // outline, at a height something can vouch for.
  for (const s of shapes) {
    if (s.poly.length < 4 || ringArea(s.poly) < MIN_PIECE_M2) continue;
    const probes = insidePoints(s.poly);
    if (probes.length === 0) continue;
    // Already drawn by an adopted tile polygon.
    if (probes.every((pr) => covered.some((r) => pointInRing(r, pr[0], pr[1])))) continue;
    // The tallest volume the tiles draw anywhere inside this footprint: the
    // shell has to reach the roof of the building you can see, and a footprint
    // is often only partly covered by tile geometry.
    let tile: { h: number; base: number } | null = null;
    for (const pr of probes) {
      const v = tileVolumeAt(pr[0], pr[1]);
      if (v && (!tile || v.h > tile.h)) tile = v;
    }
    const clicked = pointInRing(s.poly, at[0], at[1]);
    // The *tile* height wins over the OSM tag: the highlight has to sit on the
    // building you can see, and the tiles are what draws it. Where OSM says a
    // tower is 71.5 m and the tiles draw 60 m, taking OSM's word would leave
    // an 11-metre shell sticking out of the roof. The card still reports the
    // real OSM height — that is information, this is geometry.
    const height = tile?.h ?? s.heightM ?? (clicked ? picked?.h : undefined);
    if (height == null) continue; // nothing vouches for a volume here
    const base = tile?.base ?? s.baseM ?? (clicked ? picked?.base : 0) ?? 0;
    features.push({
      type: 'Feature',
      geometry: inflate({ type: 'Polygon', coordinates: [s.poly] }, offsetFor(s.poly)),
      properties: { render_height: height, render_min_height: base },
    });
  }
  return { type: 'FeatureCollection', features };
}
