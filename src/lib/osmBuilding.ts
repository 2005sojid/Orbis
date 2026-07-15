/**
 * On-click OSM enrichment. The vector tile gives a building's geometry and
 * height but none of its attributes, so a click resolves the OSM way at that
 * point and reads its tags — locally from the city bundle, or from Overpass for
 * buildings outside it. Free, no key required.
 */
import { heightFromTags, levelsFromTags, type Tags } from './osmTags';
import type { PoiHit } from '../types';

/** One footprint of a structure, with the height it actually stands to. */
export interface BuildingShape {
  poly: [number, number][];
  /** Metres from `height`/levels, or undefined when OSM says nothing. */
  heightM?: number;
  /** Metres the part starts at (`min_height`) — a tower's upper slabs float. */
  baseM?: number;
}

export interface BuildingOsm {
  /** Every tag OSM has on the way — the card decides what to show. */
  tags: Tags;
  osmId?: string;
  /** Exact OSM footprint ring [lng, lat][] of the matched way. */
  polygon?: [number, number][];
  /** Every footprint of the structure, each with its *own* height and base. One
   * entry unless the building is mapped as several touching parts (a tower is a
   * stack of them). Heights are per part on purpose: extruding all of a tower's
   * parts to the tower's full height would draw a solid 300 m block instead of
   * the tower. */
  shapes?: BuildingShape[];
  /** How many OSM ways make up the structure. */
  parts?: number;
  /** Height in metres from tags (height, else levels × 3.2). */
  heightM?: number;
  /** Storeys, only from a real `building:levels` tag. */
  levels?: number;
  /** POIs inside the footprint (local data only; Overpass path returns none). */
  pois?: PoiHit[];
}

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

interface OverpassWay {
  type: 'way';
  id: number;
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
}

/** Ray-casting point-in-polygon test in lng/lat space. */
export function pointInRing(ring: { lat: number; lon: number }[], lng: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].lon;
    const yi = ring[i].lat;
    const xj = ring[j].lon;
    const yj = ring[j].lat;
    const hit = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function centroidDist(ring: { lat: number; lon: number }[], lng: number, lat: number): number {
  let cx = 0;
  let cy = 0;
  for (const p of ring) {
    cx += p.lon;
    cy += p.lat;
  }
  cx /= ring.length;
  cy /= ring.length;
  return Math.hypot(cx - lng, cy - lat);
}

/** Carry the tags through untouched and derive only the two numbers the map
 * itself needs (highlight height, storeys). Shared by the online (Overpass) and
 * offline (local osm.json) paths so both show exactly the same information. */
export function parseBuildingTags(tags: Tags): Omit<BuildingOsm, 'polygon' | 'osmId' | 'pois'> {
  return {
    tags,
    heightM: heightFromTags(tags),
    levels: levelsFromTags(tags),
  };
}

function toInfo(way: OverpassWay): BuildingOsm {
  const tags = way.tags ?? {};
  return {
    ...parseBuildingTags(tags),
    osmId: `way/${way.id}`,
    polygon: way.geometry?.map((p) => [p.lon, p.lat] as [number, number]),
  };
}

export async function fetchBuildingAt(
  lng: number,
  lat: number,
  signal?: AbortSignal,
): Promise<BuildingOsm | null> {
  const query = `[out:json][timeout:12];way(around:18,${lat},${lng})["building"];out tags geom;`;
  let lastError: unknown = null;

  for (const endpoint of ENDPOINTS) {
    if (signal?.aborted) return null;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        // Cancel as soon as the caller loses interest (a newer click), so stale
        // requests stop competing for the browser's per-host connections.
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000),
      });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as { elements?: OverpassWay[] };
      const ways = (json.elements ?? []).filter((e) => e.geometry && e.geometry.length >= 3);
      if (ways.length === 0) return null;

      const hit = ways.find((w) => pointInRing(w.geometry!, lng, lat));
      if (hit) return toInfo(hit);
      // Fall back to the nearest footprint centroid.
      ways.sort((a, b) => centroidDist(a.geometry!, lng, lat) - centroidDist(b.geometry!, lng, lat));
      return toInfo(ways[0]);
    } catch (err) {
      lastError = err;
    }
  }
  void lastError;
  return null;
}
