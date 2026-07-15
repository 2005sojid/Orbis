/**
 * The active city.
 *
 * Everything city-specific lives in `cities.json` at the repo root — the same
 * file the offline downloader reads — so adding a city is a data change, not a
 * code change: describe it there, run `npm run download-offline --city <id>`,
 * and point `active` (or `VITE_CITY`) at it. Nothing below this file knows the
 * word "Tashkent".
 */
import citiesConfig from '../../cities.json';

export interface Landmark {
  id: string;
  name: string;
  subtitle: string;
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
}

interface CityConfig {
  name: string;
  subtitle: string;
  center: [number, number];
  initialView: { zoom: number; pitch: number; bearing: number };
  tileBbox: [number, number, number, number];
  osmBbox: [number, number, number, number];
  landmarks: Landmark[];
}

const cities = citiesConfig.cities as unknown as Record<string, CityConfig>;

export const CITY_ID: string = import.meta.env.VITE_CITY || citiesConfig.active;

const city = cities[CITY_ID];
if (!city) {
  throw new Error(`Unknown city "${CITY_ID}". Known: ${Object.keys(cities).join(', ')}`);
}

export const CITY = city;
export const CITY_NAME = city.name;
export const CITY_SUBTITLE = city.subtitle;
export const CITY_CENTER = city.center;
export const LANDMARKS = city.landmarks;

export const INITIAL_VIEW = {
  center: city.center,
  zoom: city.initialView.zoom,
  pitch: city.initialView.pitch,
  bearing: city.initialView.bearing,
};

/**
 * Zoom limits. Camera *bounds* are mode-dependent: online is the whole world (no
 * bounds), offline is locked to the downloaded city — and those bounds come from
 * the bundle's own metadata, not from here, so a different bundle just works.
 */
export const WORLD_MIN_ZOOM = 1.5;
export const OFFLINE_MIN_ZOOM = 10.5;
export const MAX_ZOOM = 18.5;
