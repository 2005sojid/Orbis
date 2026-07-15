/**
 * Which building footprint a click resolves to, via true 3D ray-casting: cast
 * the camera ray through the click and find the frontmost building prism
 * (footprint × height) it enters. Correct for tall roofs and merged tiles at any
 * screen position, unlike a flat ground unprojection.
 *
 * `at` is the ground point *inside* the building where the ray hit it. The OSM
 * lookup has to use that, not the fragment's centroid: tiles cut a building into
 * pieces, and a piece's centroid can land outside the real footprint — which
 * came back as "this building has no tags".
 */
import maplibregl from 'maplibre-gl';
import type { Map as MlMap, MapGeoJSONFeature } from 'maplibre-gl';
import { subPolygonAt, polygonCentroid } from '../lib/pickGeometry';
import { segmentEntry } from '../lib/buildingGeometry';

export type Pick = { polygon: GeoJSON.Polygon; feature: MapGeoJSONFeature; at: [number, number] };

export function pickBuildingFootprint(
  map: MlMap,
  features: MapGeoJSONFeature[],
  pt: maplibregl.Point,
): Pick | null {
  const gLL = map.unproject(pt);
  const ground = maplibregl.MercatorCoordinate.fromLngLat([gLL.lng, gLL.lat], 0);
  const tr = (
    map as unknown as {
      transform?: { getCameraPosition?: () => { lngLat: { lng: number; lat: number }; altitude: number } };
    }
  ).transform;
  const camInfo = tr?.getCameraPosition?.();
  const camPos = camInfo
    ? maplibregl.MercatorCoordinate.fromLngLat([camInfo.lngLat.lng, camInfo.lngLat.lat], camInfo.altitude)
    : null;

  // Exact ground containment across every feature — the fallback when there
  // is no camera transform or the ray finds nothing (very low buildings).
  const groundPick = (): Pick | null => {
    for (const feature of features) {
      const polygon = subPolygonAt(feature.geometry, gLL.lng, gLL.lat);
      if (polygon) return { polygon, feature, at: [gLL.lng, gLL.lat] };
    }
    return null;
  };
  if (!camPos || camPos.z === ground.z) return groundPick();

  const dx = ground.x - camPos.x;
  const dy = ground.y - camPos.y;
  const dz = ground.z - camPos.z;
  const mPerUnit = ground.meterInMercatorCoordinateUnits();

  // Walk the camera ray through every candidate prism and keep the frontmost
  // (smallest t) surface it enters. Scanning across all features matters
  // because queryRenderedFeatures[0] is not depth-sorted — the building the
  // user sees at the pixel can live in a later feature.
  let best: Pick | null = null;
  let bestT = Infinity;
  for (const feature of features) {
    const H = Math.max(Number(feature.properties?.render_height) || 6, 3);
    const baseM = Math.max(Number(feature.properties?.render_min_height) || 0, 0);
    // The slice of the ray that runs through this building's height band. The
    // ray descends (dz < 0), so the roof is reached first.
    const tTop = (H * mPerUnit - camPos.z) / dz;
    const tBottom = (baseM * mPerUnit - camPos.z) / dz;
    if (tBottom <= 0) continue; // the whole band is behind the camera
    const t0 = Math.max(0, Math.min(tTop, tBottom));
    const t1 = Math.max(tTop, tBottom);
    const a: [number, number] = [camPos.x + t0 * dx, camPos.y + t0 * dy];
    const b: [number, number] = [camPos.x + t1 * dx, camPos.y + t1 * dy];

    const polys =
      feature.geometry.type === 'Polygon'
        ? [feature.geometry.coordinates]
        : feature.geometry.type === 'MultiPolygon'
          ? feature.geometry.coordinates
          : [];
    for (const poly of polys) {
      const ring = poly[0].map(([lng, lat]) => {
        const m = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], 0);
        return [m.x, m.y] as [number, number];
      });
      // Where the ray *first* enters this prism, solved exactly rather than
      // sampled. The old code stepped down the ray in ~1.2 m slices, and at a
      // steep pitch those slices could straddle a low building completely —
      // clicking the wall of a two-storey house from a low angle then selected
      // nothing at all.
      const s = segmentEntry(ring, a, b);
      if (s == null) continue;
      const t = t0 + s * (t1 - t0);
      if (t >= bestT) continue;
      bestT = t;
      // Drop the entry point straight to the ground: it is guaranteed to lie
      // inside this footprint, which is what the OSM lookup needs.
      const hit = new maplibregl.MercatorCoordinate(camPos.x + t * dx, camPos.y + t * dy, 0).toLngLat();
      best = { polygon: { type: 'Polygon', coordinates: poly }, feature, at: [hit.lng, hit.lat] };
    }
  }
  if (best) return best;

  const ground0 = groundPick();
  if (ground0) return ground0;

  /**
   * Silhouette test — the authority when the ray finds nothing.
   *
   * A building is drawn as a prism: a roof polygon and one quad per wall. This
   * projects exactly that and asks whether the pixel is inside it, which is
   * the same question the GPU answers when it decides what to paint there.
   *
   * It matters because MapLibre's own `queryRenderedFeatures` is unreliable
   * for fill-extrusion at a pitch: it happily returns tile-merged features
   * whose footprints are half a kilometre away from the click. Trusting it
   * meant that at a 58° pitch roughly half the clicks on a building wall
   * selected nothing at all — you could not click a building from an angle.
   *
   * A vertex at height h projects to the same pixel as the point where the
   * camera ray through it meets the ground, so the whole prism can be
   * projected with the public `map.project` and no matrix maths.
   */
  const shadow = (lng: number, lat: number, height: number): [number, number] => {
    if (height <= 0) return [lng, lat];
    const m = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], height);
    const k = camPos.z / (camPos.z - m.z); // where camera→point crosses z = 0
    const g = new maplibregl.MercatorCoordinate(
      camPos.x + k * (m.x - camPos.x),
      camPos.y + k * (m.y - camPos.y),
      0,
    ).toLngLat();
    return [g.lng, g.lat];
  };
  const inScreenRing = (ring: [number, number][]): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  let hitPick: Pick | null = null;
  let hitDepth = Infinity;
  for (const feature of features) {
    const H = Math.max(Number(feature.properties?.render_height) || 6, 3);
    const baseM = Math.max(Number(feature.properties?.render_min_height) || 0, 0);
    const polys =
      feature.geometry.type === 'Polygon'
        ? [feature.geometry.coordinates]
        : feature.geometry.type === 'MultiPolygon'
          ? feature.geometry.coordinates
          : [];
    for (const poly of polys) {
      const ring = poly[0] as [number, number][];
      const roof: [number, number][] = [];
      const floor: [number, number][] = [];
      for (const [lng, lat] of ring) {
        const r = map.project(shadow(lng, lat, H));
        const f = map.project(shadow(lng, lat, baseM));
        roof.push([r.x, r.y]);
        floor.push([f.x, f.y]);
      }
      let hit = inScreenRing(roof);
      for (let i = 0; i < ring.length - 1 && !hit; i++) {
        hit = inScreenRing([floor[i], floor[i + 1], roof[i + 1], roof[i]]);
      }
      if (!hit) continue;
      // Frontmost prism wins.
      const c = polygonCentroid({ type: 'Polygon', coordinates: poly });
      const cm = maplibregl.MercatorCoordinate.fromLngLat(c, 0);
      const depth = Math.hypot(cm.x - camPos.x, cm.y - camPos.y);
      if (depth < hitDepth) {
        hitDepth = depth;
        hitPick = { polygon: { type: 'Polygon', coordinates: poly }, feature, at: c };
      }
    }
  }
  // Still nothing: there is genuinely no building under this pixel, and saying
  // so is the point — the old "nearest footprint within 55 px" fallback is what
  // made a click on a road pop up a building that isn't there.
  return hitPick;
}
