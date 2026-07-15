/**
 * The map surface: MapLibre over the OpenFreeMap style, plus everything that
 * turns a click into an answer.
 *
 * Selection is drawn from GeoJSON sources rather than feature-state, because the
 * OpenMapTiles building ids are not unique — feature-state would bleed a
 * highlight across a whole cluster. The shell is slightly inflated so its faces
 * never sit coplanar with the building underneath (no z-fighting), and it is
 * built from the *OSM* footprints, one feature per part at its own height, so a
 * tower highlights as a tower and not as a solid block.
 */
import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import type { Map as MlMap, MapGeoJSONFeature } from 'maplibre-gl';
import type { BuildingInfo, RoadInfo } from '../types';
import { useStore } from '../state/store';
import { fetchBuildingAt, type BuildingShape } from '../lib/osmBuilding';
import { fetchRoadAt } from '../lib/osmRoad';
import { enrichBuildingAt, enrichRoadAt, localBuildingAt, hasLocalData } from '../lib/enrich';
import { offlineCameraBounds, preloadAround, prepareOffline } from '../lib/offlineOsm';
import { pointInRing, polygonCentroid, subPolygonAt, subLineAt } from '../lib/pickGeometry';
import { mapStyle, BUILDING_LAYER_ID, BUILDING_SOURCE, BUILDING_SOURCE_LAYER, LABEL_LAYER_IDS } from './mapStyle';
import { setActiveMap } from './mapRef';
import { INITIAL_VIEW, LANDMARKS, WORLD_MIN_ZOOM, OFFLINE_MIN_ZOOM, MAX_ZOOM } from '../config/city';

const ROAD_LAYERS = ['road-major', 'road-secondary', 'road-minor'];
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
/**
 * How far the highlight shell stands off the building's own walls, in metres.
 *
 * This used to be a *percentage* (1.2% outward). On a 20 m-wide building that is
 * a 12 cm gap — far too little: the shell's walls end up all but coplanar with
 * the building's, the depth buffer cannot decide which is in front, and the
 * highlight breaks into shimmering speckle as the camera moves. A fixed metric
 * offset gives every building, large or small, the same clean separation.
 */
const OFFSET_M = 0.4;

const M_PER_DEG_LAT = 111_320;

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
function inflate(geom: GeoJSON.Geometry, metres = OFFSET_M): GeoJSON.Geometry {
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

function fc(feature: GeoJSON.Feature): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features: [feature] };
}

/** Ring area in square metres. */
function ringArea(ring: number[][]): number {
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
function ringPerimeter(ring: number[][]): number {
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
function segmentEntry(ring: [number, number][], a: [number, number], b: [number, number]): number | null {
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

/** Below this a footprint is degenerate data, not a building. */
const MIN_PIECE_M2 = 0.2;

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
const TILE_INSIDE_SHARE = 0.6;

/**
 * How far to push *this* footprint out.
 *
 * A blanket 40 cm is right for a building and wrong for a sliver: OSM has plenty
 * of narrow parts (a canopy, a tower's mast), and pushing the two long sides of a
 * strip 40 cm apart turns it inside out — its own faces then fight in the depth
 * buffer and the highlight breaks into hatched moiré. So the offset is capped at
 * a fraction of the shape's own width (area / perimeter ≈ half-width).
 */
function offsetFor(ring: number[][]): number {
  const halfWidth = ringArea(ring) / Math.max(ringPerimeter(ring), 0.01);
  return Math.min(OFFSET_M, Math.max(0.03, halfWidth * 0.4));
}

export function MapView() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MlMap | null>(null);
  const clickSeq = useRef(0);
  // Cancels the enrichment request of the previous click: its result is dropped
  // anyway, so letting it finish only burns Overpass quota and connections.
  const enrichAbort = useRef<AbortController | null>(null);

  const activeLandmark = useStore((s) => s.activeLandmark);
  const labels = useStore((s) => s.labels);

  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: mapStyle(useStore.getState().mode, useStore.getState().theme),
      center: INITIAL_VIEW.center,
      zoom: INITIAL_VIEW.zoom - 1.6,
      pitch: 24,
      bearing: INITIAL_VIEW.bearing,
      maxPitch: 78,
      // Default mode is online → the whole world is navigable. Offline mode
      // applies the city bounds dynamically (see the mode subscription below).
      minZoom: WORLD_MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      antialias: true,
      attributionControl: false,
    });
    mapRef.current = map;
    setActiveMap(map);
    // Swallow two benign tile warnings, surface everything else:
    //  - AbortError: in-flight requests cancelled when switching online/offline.
    //  - "Unimplemented type": an unknown-geometry feature in OpenFreeMap's own
    //    tiles (verified byte-identical online); MapLibre skips it, render is fine.
    map.on('error', (e) => {
      const err = (e as { error?: { message?: string; name?: string } }).error;
      const msg = String(err?.message ?? err ?? '');
      if (err?.name === 'AbortError' || /abort|signal is aborted|unimplemented type/i.test(msg)) return;
      // Log a message, never the event: a MapLibre error event carries the whole
      // tile that failed, and dumping it floods the console with megabytes.
      console.error('[map]', msg || 'unknown map error');
    });
    if (import.meta.env.DEV) {
      const w = window as unknown as { __map?: MlMap; __osm?: unknown; __enrich?: unknown };
      w.__map = map;
      w.__osm = { fetchBuildingAt, fetchRoadAt };
      w.__enrich = { enrichBuildingAt, enrichRoadAt };
    }
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    // Geolocation — "find me". Meaningful when the user is actually in Tashkent;
    // outside the data area MapLibre clamps the recenter to maxBounds.
    map.addControl(
      new maplibregl.GeolocateControl({
        positionOptions: { enableHighAccuracy: true },
        trackUserLocation: true,
      }),
      'bottom-right',
    );
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

    const setSrc = (id: string, data: GeoJSON.FeatureCollection) => {
      (map.getSource(id) as maplibregl.GeoJSONSource | undefined)?.setData(data);
    };
    // Remember the active selection geometry so it can be re-drawn after a
    // setStyle() (theme/mode switch wipes all sources) without re-clicking.
    let selBuildingFC: GeoJSON.FeatureCollection = EMPTY_FC;
    let selRoadFC: GeoJSON.FeatureCollection = EMPTY_FC;
    const setSel = (id: 'sel-building' | 'sel-road', data: GeoJSON.FeatureCollection) => {
      if (id === 'sel-building') selBuildingFC = data;
      else selRoadFC = data;
      setSrc(id, data);
    };
    const clearHighlights = () => {
      setSel('sel-building', EMPTY_FC);
      setSel('sel-road', EMPTY_FC);
      selection = null;
    };

    // In a tilted view a tall roof projects to a ground point behind the real
    // footprint. Shift the screen click down by the building's on-screen height,
    // Which building footprint a click resolves to, via true 3D ray-casting:
    // cast the camera ray through the click and find the frontmost building
    // prism (footprint × height) it enters. Correct for tall roofs and merged
    // tiles at any screen position, unlike a flat ground unprojection.
    // `at` is the ground point *inside* the building where the ray hit it. The
    // OSM lookup has to use that, not the fragment's centroid: tiles cut a
    // building into pieces, and a piece's centroid can land outside the real
    // footprint — which came back as "this building has no tags".
    type Pick = { polygon: GeoJSON.Polygon; feature: MapGeoJSONFeature; at: [number, number] };
    const pickBuildingFootprint = (features: MapGeoJSONFeature[], pt: maplibregl.Point): Pick | null => {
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
          const hit = new maplibregl.MercatorCoordinate(
            camPos.x + t * dx,
            camPos.y + t * dy,
            0,
          ).toLngLat();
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
    };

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
     */
    const shellCache = new Map<string, GeoJSON.FeatureCollection>();
    const cachedShell = (
      key: string | undefined,
      shapes: BuildingShape[],
      picked: { h: number; base: number } | null,
      at: [number, number],
    ): GeoJSON.FeatureCollection => {
      const cacheKey = key ? `${key}@${Math.round(map.getZoom())}` : undefined;
      if (cacheKey) {
        const hit = shellCache.get(cacheKey);
        if (hit) return hit;
      }
      const built = shell(shapes, picked, at);
      if (cacheKey) {
        if (shellCache.size > 40) shellCache.clear();
        shellCache.set(cacheKey, built);
      }
      return built;
    };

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
    const insideShare = (ring: [number, number][], shapes: BuildingShape[]): number => {
      const probes = insidePoints(ring, 12);
      if (probes.length === 0) return 0;
      let inside = 0;
      for (const [x, y] of probes) {
        if (shapes.some((s) => pointInRing(s.poly, x, y))) inside++;
      }
      return inside / probes.length;
    };

    /**
     * Points spread across the inside of a ring.
     *
     * One sample is not enough: a concave building's centroid can sit in its own
     * courtyard, and the tiles often draw only part of a footprint — probing a
     * single spot that happens to land on the undrawn part made the highlight fall
     * back to the OSM height (84 m) for a building the map draws at 88 m, leaving
     * the shell sunk into its own roof.
     */
    const insidePoints = (ring: [number, number][], limit = 8): [number, number][] => {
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
    };

    const shell = (shapes: BuildingShape[], picked: { h: number; base: number } | null, at: [number, number]) => {
      const tiles = map.querySourceFeatures(BUILDING_SOURCE, { sourceLayer: BUILDING_SOURCE_LAYER });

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
      return { type: 'FeatureCollection', features } as GeoJSON.FeatureCollection;
    };

    /**
     * What is selected, kept so the highlight can be rebuilt.
     *
     * The shell depends on the tiles that are loaded *at that moment*: click
     * before a tile arrives and the volume is read from OSM instead, and click at
     * one zoom and the tiles carry different geometry at the next. Both make the
     * shell drift from the building under it, so the selection is rebuilt whenever
     * the map settles with new tiles or at a new zoom.
     */
    let selection: { shapes: BuildingShape[]; picked: { h: number; base: number } | null; at: [number, number]; osmId?: string; zoom: number } | null = null;
    const rebuildSelection = () => {
      if (!selection) return;
      const zoom = Math.round(map.getZoom());
      const fresh = shell(selection.shapes, selection.picked, selection.at);
      if (fresh.features.length === 0) return;
      selection.zoom = zoom;
      if (selection.osmId) shellCache.set(`${selection.osmId}@${zoom}`, fresh);
      setSel('sel-building', fresh);
    };
    // `idle` = every tile in view is loaded and drawn. That is exactly the moment
    // the shell can be trusted to match what is on screen.
    map.on('idle', rebuildSelection);

    const selectBuilding = (pick: Pick, pt: maplibregl.Point) => {
      setSel('sel-road', EMPTY_FC);
      // Drop the hover preview: leaving its translucent shell on top of the
      // selection washes out the selection colour and, because the two shells
      // sit on the same walls, makes them shimmer against each other.
      selectedKey = `tile:${pick.polygon.coordinates[0][0]}`;
      // Forget the previous selection *now*. It used to be replaced only once the
      // new building's OSM lookup came back with something, so clicking a building
      // OSM knows nothing about left the old one stored — and the next rebuild
      // (any tile load, any zoom) redrew the highlight on the *previous* building
      // while the card described the new one.
      selection = null;
      clearHover();
      const props = pick.feature.properties ?? {};
      const h = Number(props.render_height);
      const mh = Number(props.render_min_height);
      const tileHeight = Number.isFinite(h) && h > 0 ? h : null;
      const tileBase = Number.isFinite(mh) ? mh : 0;

      // Show the tile fragment immediately, then replace it with the real OSM
      // footprint(s) as soon as the lookup lands (instantly, from local data).
      setSel('sel-building', fc({ type: 'Feature', geometry: inflate(pick.polygon), properties: props }));
      const center = pick.at;

      const info: BuildingInfo = {
        lngLat: center,
        height: tileHeight,
        minHeight: tileBase,
        tags: {},
        pois: [],
        enriching: true,
      };
      useStore.getState().selectBuilding(info);
      void pt;

      const seq = ++clickSeq.current;
      enrichAbort.current?.abort();
      const ac = new AbortController();
      enrichAbort.current = ac;
      const { mode, wholeBuilding } = useStore.getState();
      const online = mode === 'online';

      enrichBuildingAt(center[0], center[1], online, wholeBuilding, ac.signal)
        .then(async (osm) => {
          if (seq !== clickSeq.current) return;
          const shapes = osm?.shapes ?? (osm?.polygon ? [{ poly: osm.polygon, heightM: osm.heightM }] : []);
          if (shapes.length > 0) {
            const picked = tileHeight != null ? { h: tileHeight, base: tileBase } : null;
            selection = { shapes, picked, at: center, osmId: osm?.osmId, zoom: Math.round(map.getZoom()) };
            const highlight = cachedShell(osm?.osmId, shapes, picked, center);
            if (highlight.features.length > 0) setSel('sel-building', highlight);
          }
          // The pointer is still on the building it just selected, and the hover
          // preview may have re-drawn itself in the meantime (it resolves faster
          // than this lookup). Take it back down — two shells on one building is
          // what turned the selection a muddy colour and made it shimmer.
          selectedKey = osm?.osmId ?? selectedKey;
          clearHover();
          useStore.getState().enrichSelected({
            tags: osm?.tags ?? {},
            osmId: osm?.osmId,
            pois: osm?.pois ?? [],
            parts: osm?.parts,
            // The tile's render_height is a rendering value; OSM's own height is
            // the truth where it exists, so that is what the card reports.
            height: osm?.heightM ?? tileHeight,
            enriching: false,
            noData: !osm && !(await hasLocalData(center[0], center[1])),
          });
        })
        .catch(() => seq === clickSeq.current && useStore.getState().enrichSelected({ enriching: false }));
    };

    const selectRoad = (f: MapGeoJSONFeature, lngLat: maplibregl.LngLat) => {
      setSel('sel-building', EMPTY_FC);
      selection = null;
      clearHover();
      const line = subLineAt(f.geometry, lngLat.lng, lngLat.lat);
      setSel(
        'sel-road',
        line ? fc({ type: 'Feature', geometry: line, properties: f.properties }) : EMPTY_FC,
      );
      const props = f.properties ?? {};
      const info: RoadInfo = {
        lngLat: [lngLat.lng, lngLat.lat],
        tileClass: String(props.class ?? 'road'),
        bridge: props.brunnel === 'bridge',
        tunnel: props.brunnel === 'tunnel',
        tags: {},
        enriching: true,
      };
      useStore.getState().selectRoad(info);
      const seq = ++clickSeq.current;
      enrichAbort.current?.abort();
      const ac = new AbortController();
      enrichAbort.current = ac;
      const online = useStore.getState().mode === 'online';
      enrichRoadAt(lngLat.lng, lngLat.lat, online, ac.signal)
        .then(async (osm) => {
          if (seq !== clickSeq.current) return;
          // The tile carries a clipped piece of the street; the OSM way is the
          // whole segment, so highlight that when we have it.
          if (osm?.line && osm.line.length >= 2) {
            setSel(
              'sel-road',
              fc({ type: 'Feature', geometry: { type: 'LineString', coordinates: osm.line }, properties: {} }),
            );
          }
          useStore.getState().enrichRoad({
            tags: osm?.tags ?? {},
            osmId: osm?.osmId,
            enriching: false,
            noData: !osm && !(await hasLocalData(lngLat.lng, lngLat.lat)),
          });
        })
        .catch(() => seq === clickSeq.current && useStore.getState().enrichRoad({ enriching: false }));
    };

    // Hover previews exactly what a click will select (same ray-cast, same OSM
    // footprint), so you can aim before clicking.
    //
    // The preview is keyed on the *identity of the resolved building*, not on the
    // tile fragment under the cursor: tiles cut one building into several pieces,
    // so keying on the fragment made the highlight flicker between slivers as the
    // pointer crossed an invisible tile seam. Resolving the OSM footprint first
    // means moving within one building redraws nothing at all.
    let hoverKey = '';
    // What is selected right now, in the same key space the hover preview uses,
    // so the preview can tell "you are hovering what you already selected" even
    // for a building OSM has no object for (there is no id to compare then).
    let selectedKey = '';
    let hoverPt: maplibregl.Point | null = null;
    let hoverRaf = 0;
    let hoverSeq = 0;
    const clearHover = () => {
      if (hoverKey) {
        hoverKey = '';
        hoverSeq++;
        setSrc('hover-building', EMPTY_FC);
      }
    };
    // Coalesce to one run per animation frame (mousemove fires far more often),
    // and skip it while the camera moves — that is where picking cost showed up
    // as stutter.
    const runHover = () => {
      hoverRaf = 0;
      const pt = hoverPt;
      if (!pt) return;
      if (map.isMoving() || map.isZooming() || map.isRotating()) {
        clearHover();
        return;
      }
      const bf = map.queryRenderedFeatures(pt, { layers: [BUILDING_LAYER_ID] });
      const pick = bf.length > 0 ? pickBuildingFootprint(bf, pt) : null;
      if (!pick) {
        clearHover();
        const overRoad = map.queryRenderedFeatures(pt, { layers: ROAD_LAYERS }).length > 0;
        map.getCanvas().style.cursor = overRoad ? 'pointer' : '';
        return;
      }
      map.getCanvas().style.cursor = 'pointer';

      const center = pick.at;
      const props = pick.feature.properties ?? {};
      const h = Number(props.render_height);
      const mh = Number(props.render_min_height);
      const picked =
        Number.isFinite(h) && h > 0 ? { h, base: Number.isFinite(mh) ? mh : 0 } : null;
      const seq = ++hoverSeq;
      // Local data only — hovering must never fire a network request.
      localBuildingAt(center[0], center[1], useStore.getState().wholeBuilding)
        .then((osm) => {
          if (seq !== hoverSeq) return;
          const shapes = osm?.shapes ?? (osm?.polygon ? [{ poly: osm.polygon, heightM: osm.heightM }] : []);
          const key = osm?.osmId ?? `tile:${pick.polygon.coordinates[0][0]}`;
          // Already selected: a second, differently-coloured shell on top of the
          // selection only muddies its colour and shimmers against it.
          if (key === selectedKey) {
            clearHover();
            return;
          }
          if (key === hoverKey) return; // same building — nothing to redraw
          hoverKey = key;
          const highlight = shapes.length > 0 ? cachedShell(osm?.osmId, shapes, picked, center) : null;
          setSrc(
            'hover-building',
            highlight && highlight.features.length > 0
              ? highlight
              : fc({ type: 'Feature', geometry: inflate(pick.polygon), properties: props }),
          );
        })
        .catch(() => undefined);
    };
    map.on('mousemove', (e) => {
      hoverPt = e.point;
      if (!hoverRaf) hoverRaf = requestAnimationFrame(runHover);
    });
    map.on('mouseout', () => {
      hoverPt = null;
      clearHover();
    });

    map.on('click', (e) => {
      // A building only wins the click if the camera ray actually enters it. If
      // it does not, whatever is under the cursor is not a building — so a road
      // there is the honest answer, and nothing there means nothing.
      const bf = map.queryRenderedFeatures(e.point, { layers: [BUILDING_LAYER_ID] });
      const pick = bf.length > 0 ? pickBuildingFootprint(bf, e.point) : null;
      if (pick) return selectBuilding(pick, e.point);
      const rf = map.queryRenderedFeatures(e.point, { layers: ROAD_LAYERS });
      if (rf.length > 0) return selectRoad(rf[0], e.lngLat);
      selectedKey = '';
      useStore.getState().clearSelected();
    });

    // Keep the data under the camera warm, so the next click resolves instantly
    // even in a part of the city that has not been visited yet.
    map.on('moveend', () => {
      const c = map.getCenter();
      preloadAround(c.lng, c.lat);
    });

    // (Re)install the light + selection sources/layers. Idempotent, so it runs
    // both on first load and after setStyle() (which wipes custom layers).
    const installOverlays = () => {
      // setStyle wiped the hover source; forget the last-hovered key so the next
      // mousemove over the same building re-draws instead of being deduped away.
      hoverKey = '';
      // Higher intensity = more *directional* shading and less flat ambient, so
      // buildings read as dark 3D volumes instead of washing out to pale blue.
      const light = useStore.getState().theme === 'light';
      map.setLight({
        anchor: 'map',
        color: light ? '#ffffff' : '#9fb0d0',
        intensity: light ? 0.5 : 0.55,
        position: [1.5, 210, 58],
      });
      for (const id of ['sel-building', 'sel-road', 'hover-building']) {
        if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY_FC });
      }
      // Restore the active selection after a style swap (theme/mode) so the
      // highlight never orphans from its still-open info card.
      setSrc('sel-building', selBuildingFC);
      setSrc('sel-road', selRoadFC);
      if (!map.getLayer('sel-road-line')) {
        map.addLayer(
          {
            id: 'sel-road-line',
            type: 'line',
            source: 'sel-road',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': '#3fd6c9',
              'line-opacity': 0.95,
              'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 18, 11],
            },
          },
          BUILDING_LAYER_ID,
        );
      }
      if (!map.getLayer('hover-ext')) {
        map.addLayer({
          id: 'hover-ext',
          type: 'fill-extrusion',
          source: 'hover-building',
          paint: {
            'fill-extrusion-color': '#8ea3c8',
            'fill-extrusion-height': ['+', ['to-number', ['get', 'render_height'], 0], 0.6],
            'fill-extrusion-base': ['to-number', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.35,
          },
        });
      }
      if (!map.getLayer('sel-ext')) {
        map.addLayer({
          id: 'sel-ext',
          type: 'fill-extrusion',
          source: 'sel-building',
          paint: {
            'fill-extrusion-color': '#3fd6c9',
            'fill-extrusion-height': ['+', ['to-number', ['get', 'render_height'], 0], 0.8],
            'fill-extrusion-base': ['to-number', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.95,
          },
        });
      }
      const vis = useStore.getState().labels ? 'visible' : 'none';
      for (const id of LABEL_LAYER_IDS) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
      }
    };

    /**
     * After a full `setStyle`, MapLibre does not reliably recompute the new
     * source's visible tile set: if the source finishes initialising after the
     * camera's last update, nothing ever asks it for tiles and the map comes up
     * **blank** — and stays blank until the user happens to pan. It bites hardest
     * at high zoom, where few tiles cover the view.
     *
     * A 1px round-trip pan forces the recompute and leaves the camera exactly
     * where it was. One nudge is not enough: fired too early (the source is not
     * ready yet) it does nothing, and there is no event that reliably marks
     * "ready". So nudge a few times over the first couple of seconds and stop as
     * soon as the source actually renders something.
     */
    let kickTimers: number[] = [];
    const kickSource = () => {
      for (const t of kickTimers) clearTimeout(t);
      const nudge = () => {
        if (map.queryRenderedFeatures({ layers: [BUILDING_LAYER_ID] }).length > 0) return;
        map.panBy([1, 0], { duration: 0 });
        map.panBy([-1, 0], { duration: 0 });
      };
      kickTimers = [300, 900, 1800, 3000].map((ms) => window.setTimeout(nudge, ms));
    };

    // Camera reach depends on mode: online = whole world, offline = locked to the
    // loaded city (bounds from the bundle metadata, so any downloaded city works).
    const applyCameraLimits = (mode: string) => {
      if (mode === 'offline') {
        offlineCameraBounds().then((b) => {
          if (b && useStore.getState().mode === 'offline') {
            map.setMinZoom(OFFLINE_MIN_ZOOM);
            map.setMaxBounds(b);
          }
        });
      } else {
        map.setMaxBounds(null);
        map.setMinZoom(WORLD_MIN_ZOOM);
      }
    };

    map.on('load', () => {
      installOverlays();
      applyCameraLimits(useStore.getState().mode);
      map.easeTo({
        center: INITIAL_VIEW.center,
        zoom: INITIAL_VIEW.zoom,
        pitch: INITIAL_VIEW.pitch,
        bearing: INITIAL_VIEW.bearing,
        duration: 2600,
      });
    });

    // React to selection dismissal + online/offline mode + light/dark switches.
    let currentMode = useStore.getState().mode;
    let currentTheme = useStore.getState().theme;
    const unsub = useStore.subscribe((s) => {
      if (!s.selected && !s.selectedRoad) clearHighlights();
      if (s.mode !== currentMode || s.theme !== currentTheme) {
        const modeChanged = s.mode !== currentMode;
        currentMode = s.mode;
        currentTheme = s.theme;
        // diff:false forces a full reload so the swapped source/palette applies.
        map.setStyle(mapStyle(s.mode, s.theme), { diff: false });
        map.once('style.load', () => {
          installOverlays();
          kickSource();
        });
        if (modeChanged) applyCameraLimits(s.mode);
        if (modeChanged && s.mode === 'offline') goOffline();
      }
    });

    /**
     * Switching to offline: read the bundle, wait for the map to actually finish
     * drawing from it, and only then reveal it. Offline is the mode where all the
     * data is supposed to be present, so the user should see it ready — or see
     * exactly why it isn't — rather than a map that half-renders and quietly
     * knows nothing.
     */
    const goOffline = () => {
      const store = useStore.getState();
      store.setOfflineStatus('loading');
      const c = map.getCenter();
      prepareOffline(c.lng, c.lat)
        .then((ok) => {
          if (useStore.getState().mode !== 'offline') return;
          if (!ok) {
            useStore.getState().setOfflineStatus('error');
            return;
          }
          const done = () => {
            if (useStore.getState().mode === 'offline') useStore.getState().setOfflineStatus('ready');
          };
          // `idle` fires when every tile in view is loaded and drawn.
          if (map.areTilesLoaded() && map.loaded()) done();
          else map.once('idle', done);
          // Never leave the user staring at the overlay if `idle` never comes.
          window.setTimeout(done, 8000);
        })
        .catch(() => useStore.getState().setOfflineStatus('error'));
    };

    // WASD move · Q/E rotate · R/F tilt — game-style, smooth while held. Keyed on
    // ev.code (physical key), not ev.key, so it works under any keyboard layout
    // (a Cyrillic ЙЦУКЕН layout would otherwise make W/A/S/D report ц/ф/ы/в).
    const NAV_CODES = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF'];
    const pressed = new Set<string>();
    // The nav loop only runs while a key is actually held. Keeping a permanent
    // rAF alive would wake the main thread ~60×/s for the whole session and stop
    // an idle tab from ever throttling down.
    let navRaf = 0;
    const navStep = () => {
      if (pressed.size === 0) {
        navRaf = 0;
        return;
      }
      let dx = 0;
      let dy = 0;
      if (pressed.has('KeyW')) dy -= 12;
      if (pressed.has('KeyS')) dy += 12;
      if (pressed.has('KeyA')) dx -= 12;
      if (pressed.has('KeyD')) dx += 12;
      if (dx || dy) map.panBy([dx, dy], { duration: 0 });
      if (pressed.has('KeyQ')) map.setBearing(map.getBearing() - 2);
      if (pressed.has('KeyE')) map.setBearing(map.getBearing() + 2);
      if (pressed.has('KeyR')) map.setPitch(Math.min(78, map.getPitch() + 1.5));
      if (pressed.has('KeyF')) map.setPitch(Math.max(0, map.getPitch() - 1.5));
      navRaf = requestAnimationFrame(navStep);
    };
    const startNav = () => {
      if (!navRaf) navRaf = requestAnimationFrame(navStep);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      if (ev.key === 'Escape') {
        useStore.getState().clearSelected();
        return;
      }
      if (NAV_CODES.includes(ev.code)) {
        pressed.add(ev.code);
        startNav();
        ev.preventDefault();
      }
    };
    const onKeyUp = (ev: KeyboardEvent) => pressed.delete(ev.code);
    // Losing focus (alt-tab) means the matching keyup never arrives — clear held
    // keys so the camera doesn't keep drifting after the user comes back.
    const onBlur = () => pressed.clear();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    const resizeObserver = new ResizeObserver(() => map.resize());
    resizeObserver.observe(containerRef.current);

    return () => {
      unsub();
      for (const t of kickTimers) clearTimeout(t);
      enrichAbort.current?.abort();
      if (navRaf) cancelAnimationFrame(navRaf);
      cancelAnimationFrame(hoverRaf);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      resizeObserver.disconnect();
      setActiveMap(null);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Keyed on the request's `seq`, not just its id: picking the landmark you are
  // already on has to fly you back to it after you have panned away.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activeLandmark) return;
    const lm = LANDMARKS.find((l) => l.id === activeLandmark.id);
    if (lm) {
      map.flyTo({ center: lm.center, zoom: lm.zoom, pitch: lm.pitch, bearing: lm.bearing, duration: 2200, essential: true });
    }
  }, [activeLandmark]);

  // Show/hide every label layer.
  //
  // Deliberately *not* gated on `isStyleLoaded()`: that returns false whenever a
  // source still has tiles in flight — i.e. most of the time on a map that is
  // always streaming — so gating on it silently swallowed the toggle. `getLayer()`
  // is the honest check: the layer is either in the style or it isn't.
  //
  // And deliberately no `styledata` listener: `setLayoutProperty` itself emits
  // `styledata`, so re-applying from that event feeds itself and the map never
  // settles (buildings stop rendering entirely). A style swap re-applies the
  // current choice through `installOverlays` instead.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const vis = labels ? 'visible' : 'none';
    for (const id of LABEL_LAYER_IDS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
    }
  }, [labels]);

  return <div ref={containerRef} className="map-view" />;
}
