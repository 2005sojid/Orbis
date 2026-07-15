/**
 * On-click OSM enrichment for roads. The tile only knows the road's class, so a
 * click resolves the OSM way at that point and reads its tags — name, surface,
 * lanes, speed limit, lighting, sidewalks and everything else OSM carries.
 * Free, no key required.
 */
import type { Tags } from './osmTags';

export interface RoadOsm {
  /** Every tag OSM has on the way — the card decides what to show. */
  tags: Tags;
  osmId?: string;
  /** The way's real geometry [lng, lat][], used to highlight the whole segment
   * instead of the tile's clipped piece (local data only). */
  line?: [number, number][];
}

/** The road path keeps the tags whole; the card is what interprets them. */
export function parseRoadTags(tags: Tags): Omit<RoadOsm, 'osmId'> {
  return { tags };
}

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

interface OverpassWay {
  id: number;
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function distToWay(way: OverpassWay, lng: number, lat: number): number {
  const g = way.geometry!;
  let min = Infinity;
  for (let i = 1; i < g.length; i++) {
    min = Math.min(min, distToSegment(lng, lat, g[i - 1].lon, g[i - 1].lat, g[i].lon, g[i].lat));
  }
  return min;
}

export async function fetchRoadAt(
  lng: number,
  lat: number,
  signal?: AbortSignal,
): Promise<RoadOsm | null> {
  const query = `[out:json][timeout:12];way(around:14,${lat},${lng})["highway"];out tags geom;`;

  for (const endpoint of ENDPOINTS) {
    if (signal?.aborted) return null;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000),
      });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as { elements?: OverpassWay[] };
      const ways = (json.elements ?? []).filter((w) => w.geometry && w.geometry.length >= 2);
      if (ways.length === 0) return null;
      ways.sort((a, b) => distToWay(a, lng, lat) - distToWay(b, lng, lat));
      return { ...parseRoadTags(ways[0].tags ?? {}), osmId: `way/${ways[0].id}` };
    } catch {
      // try next endpoint
    }
  }
  return null;
}
