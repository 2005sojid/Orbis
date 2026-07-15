/**
 * Where a clicked object's attributes come from.
 *
 *   1. Inside the downloaded city, the local bundle is the source of truth:
 *      instant, offline-proof, and it carries the *complete* footprint (vector
 *      tiles only have clipped fragments of it). Used even in online mode.
 *   2. Outside it, and only when online, live Overpass — best effort. Public
 *      instances are slow and rate-limited, so this is never the primary path.
 *
 * A null answer means "there is no such object here", not "lookup failed": the
 * caller must not invent a building from a nearby one, which is what used to make
 * a click on a road pop up a building card.
 */
import { hasLocalData, offlineBuildingAt, offlineRoadAt } from './offlineOsm';
import { fetchBuildingAt, type BuildingOsm } from './osmBuilding';
import { fetchRoadAt, type RoadOsm } from './osmRoad';

export async function enrichBuildingAt(
  lng: number,
  lat: number,
  online: boolean,
  whole: boolean,
  signal?: AbortSignal,
): Promise<BuildingOsm | null> {
  if (await hasLocalData(lng, lat)) return offlineBuildingAt(lng, lat, whole);
  return online ? fetchBuildingAt(lng, lat, signal) : null;
}

export async function enrichRoadAt(
  lng: number,
  lat: number,
  online: boolean,
  signal?: AbortSignal,
  preferVehicular = false,
): Promise<RoadOsm | null> {
  if (await hasLocalData(lng, lat)) return offlineRoadAt(lng, lat, preferVehicular);
  return online ? fetchRoadAt(lng, lat, signal) : null;
}

/** Local-only building lookup: never touches the network. Used by hover, which
 * runs on every pointer move and must not queue Overpass requests. */
export async function localBuildingAt(lng: number, lat: number, whole: boolean): Promise<BuildingOsm | null> {
  if (!(await hasLocalData(lng, lat))) return null;
  return offlineBuildingAt(lng, lat, whole);
}

/** True when the point is covered by the downloaded bundle — the cards use it to
 * say "not in the offline data" instead of "no tags". */
export { hasLocalData };
