/** Tiny bridge so non-map panels (import, floor plan) can read the live map. */
import type { Map as MlMap } from 'maplibre-gl';

let current: MlMap | null = null;

export function setActiveMap(map: MlMap | null): void {
  current = map;
}

export function getActiveMap(): MlMap | null {
  return current;
}
