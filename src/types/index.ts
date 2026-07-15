/** Domain types for the Toshkent 3D viewer. */
import type { Tags } from '../lib/osmTags';

/** A POI (café, shop, museum…) found inside a clicked building's footprint. */
export interface PoiHit {
  osmId: string;
  name: string;
  kind?: string;
}

/**
 * A selected/clicked building. Height comes from the vector tile immediately;
 * the OSM tags arrive from the async lookup right after. The whole tag map is
 * kept — the card renders a curated subset and still exposes the rest, so no
 * data OSM has about the building is lost on the way to the screen.
 */
export interface BuildingInfo {
  /** Centre of the picked footprint. */
  lngLat: [number, number];
  /** Roof height in metres (render_height from the tile), if known. */
  height: number | null;
  /** Base height in metres (render_min_height), if known. */
  minHeight: number | null;
  /** Raw OSM tags of the matched way (empty until the lookup resolves). */
  tags: Tags;
  osmId?: string;
  /** POIs whose point falls inside this building. */
  pois: PoiHit[];
  /** How many OSM ways make up the structure (a tower is a stack of parts). */
  parts?: number;
  /** True while the OSM lookup is in flight. */
  enriching: boolean;
  /** The click is outside the downloaded city data (and offline, or Overpass had
   * nothing) — the card says so instead of pretending the building has no tags. */
  noData?: boolean;
}

/** A selected/clicked road. Class comes from the tile; everything else from OSM. */
export interface RoadInfo {
  lngLat: [number, number];
  /** `class` from the vector tile — the immediate answer before OSM resolves. */
  tileClass: string;
  /** True when the tile marks the segment as a bridge / tunnel. */
  bridge?: boolean;
  tunnel?: boolean;
  tags: Tags;
  osmId?: string;
  enriching: boolean;
  noData?: boolean;
}
