/** Tiny bridge so overlay controls outside the map tree (search box, top bar)
 * can reach the live map to fly the camera without threading a ref through. */
import type { Map as MlMap } from 'maplibre-gl';

let current: MlMap | null = null;

export function setActiveMap(map: MlMap | null): void {
  current = map;
}

export function getActiveMap(): MlMap | null {
  return current;
}
