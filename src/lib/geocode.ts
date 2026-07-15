/**
 * Place search via OpenStreetMap Nominatim (free, no key). Results are biased to
 * the Tashkent area. Respect the usage policy: debounce input, keep volume low.
 */
import { searchOffline } from './offlineOsm';

export interface Place {
  name: string;
  lng: number;
  lat: number;
  kind: string;
}

/**
 * Unified search used by the UI: the loaded city's own data first (precise,
 * works offline, finds your street/house), then Nominatim online for anything
 * beyond the bundle. Offline mode uses local results only.
 */
export async function search(query: string, online: boolean, signal?: AbortSignal): Promise<Place[]> {
  const local = await searchOffline(query, 7);
  if (!online) return local;
  let remote: Place[] = [];
  try {
    remote = await searchPlaces(query, signal);
  } catch (err) {
    // An abort means a newer query superseded this one — propagate it so the
    // caller drops the whole result instead of rendering stale local matches.
    if (signal?.aborted || (err as Error)?.name === 'AbortError') throw err;
    /* network error — local results still stand */
  }
  const seen = new Set(local.map((p) => p.name.toLowerCase()));
  const merged: Place[] = [...local];
  for (const r of remote) {
    const first = r.name.split(',')[0].trim().toLowerCase();
    if (!seen.has(r.name.toLowerCase()) && !seen.has(first)) merged.push(r);
  }
  return merged.slice(0, 9);
}

// viewbox = minLon, maxLat, maxLon, minLat (a box around Tashkent).
const TASHKENT_VIEWBOX = '68.95,41.45,69.62,41.15';

interface NominatimResult {
  display_name: string;
  lon: string;
  lat: string;
  type?: string;
  addresstype?: string;
}

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<Place[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const url =
    'https://nominatim.openstreetmap.org/search?format=jsonv2' +
    `&q=${encodeURIComponent(q)}` +
    '&countrycodes=uz&limit=6&accept-language=ru' +
    `&viewbox=${TASHKENT_VIEWBOX}&bounded=1`;

  const res = await fetch(url, { signal });
  if (!res.ok) return [];
  const data = (await res.json()) as NominatimResult[];
  return data.map((d) => ({
    name: d.display_name,
    lng: Number(d.lon),
    lat: Number(d.lat),
    kind: d.addresstype ?? d.type ?? '',
  }));
}
