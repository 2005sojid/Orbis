/**
 * A hand-authored MapLibre style over OpenFreeMap's free, key-less OpenMapTiles
 * vector source. Curated to a small, intentional set of layers (water, greenery,
 * a road hierarchy, subtle boundaries, place labels) so the 3D buildings read as
 * the hero. Two palettes — a dark "control-room" and a clean light theme —
 * share the same layer structure. Offline mode swaps the source/glyphs to the
 * locally-downloaded Tashkent bundle under `public/tashkent/`.
 */
import type { StyleSpecification, ExpressionSpecification } from 'maplibre-gl';

const OFM = 'https://tiles.openfreemap.org';

export const BUILDING_SOURCE = 'openmaptiles';
export const BUILDING_SOURCE_LAYER = 'building';
export const BUILDING_LAYER_ID = 'building-3d';

/** Every text layer, in one place — the "Подписи" switch hides all of them. */
export const LABEL_LAYER_IDS = [
  'housenumber',
  'road-label',
  'poi-dot',
  'poi-label',
  'place-suburb',
  'place-city',
] as const;

export type MapMode = 'online' | 'offline';
export type MapTheme = 'dark' | 'light';

interface Palette {
  bg: string;
  water: string;
  waterway: string;
  greenery: string;
  park: string;
  roadMinor: string;
  roadSecondary: string;
  roadMajor: string;
  boundaryRegion: string;
  boundaryCountry: string;
  building: Array<[number, string]>;
  suburbText: string;
  cityText: string;
  roadText: string;
  poiText: string;
  poiDot: string;
  houseText: string;
  labelHalo: string;
}

const DARK: Palette = {
  bg: '#0a0d13',
  water: '#0c1a2b',
  waterway: '#12283f',
  greenery: '#0e1912',
  park: '#0f1a14',
  roadMinor: '#171f2d',
  roadSecondary: '#1f2a3c',
  roadMajor: '#2b3852',
  boundaryRegion: '#2a3648',
  boundaryCountry: '#3c4c63',
  building: [
    [0, '#0b1018'],
    [14, '#0f1622'],
    [45, '#151f32'],
    [110, '#1c2840'],
    [220, '#243453'],
  ],
  suburbText: '#8aa0bd',
  cityText: '#d5e0f0',
  roadText: '#93a7c4',
  poiText: '#7fd8ce',
  poiDot: '#3fd6c9',
  houseText: '#5d6d85',
  labelHalo: '#080b10',
};

const LIGHT: Palette = {
  bg: '#eef1f5',
  water: '#bcd7ee',
  waterway: '#9dc0dc',
  greenery: '#dce8d6',
  park: '#dfead9',
  roadMinor: '#dde3ec',
  roadSecondary: '#ccd5e1',
  roadMajor: '#b7c3d5',
  boundaryRegion: '#c4cedb',
  boundaryCountry: '#a6b4c8',
  building: [
    [0, '#e4e8ef'],
    [14, '#d7dde8'],
    [45, '#c6cfdd'],
    [110, '#b3bfd2'],
    [220, '#a1afc7'],
  ],
  suburbText: '#5b6b82',
  cityText: '#28344c',
  roadText: '#54637a',
  poiText: '#17756c',
  poiDot: '#1f9a8e',
  houseText: '#8b98aa',
  labelHalo: '#f4f6f9',
};

/** Height-graded building fill color for the current theme. */
function buildingColorExpr(theme: MapTheme): ExpressionSpecification {
  const p = theme === 'light' ? LIGHT : DARK;
  return [
    'interpolate',
    ['linear'],
    ['to-number', ['get', 'render_height'], 0],
    ...p.building.flatMap(([stop, color]) => [stop, color]),
  ] as unknown as ExpressionSpecification;
}

export function mapStyle(mode: MapMode = 'online', theme: MapTheme = 'dark'): StyleSpecification {
  const online = mode === 'online';
  const p = theme === 'light' ? LIGHT : DARK;
  // Absolute origin — MapLibre only requests tiles from a fully-qualified URL.
  const base = typeof window !== 'undefined' ? window.location.origin : '';
  const buildingColor = buildingColorExpr(theme);

  return {
    version: 8,
    glyphs: online ? `${OFM}/fonts/{fontstack}/{range}.pbf` : `${base}/tashkent/fonts/{fontstack}/{range}.pbf`,
    sources: {
      openmaptiles: online
        ? { type: 'vector', url: `${OFM}/planet` }
        : { type: 'vector', tiles: [`${base}/tashkent/tiles/{z}/{x}/{y}.pbf`], minzoom: 0, maxzoom: 14 },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': p.bg } },

      {
        id: 'water',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'water',
        paint: { 'fill-color': p.water, 'fill-antialias': true },
      },
      {
        id: 'waterway',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'waterway',
        paint: { 'line-color': p.waterway, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 16, 2.5] },
      },

      {
        id: 'greenery',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'landcover',
        filter: ['in', 'class', 'wood', 'grass', 'scrub', 'meadow'],
        paint: { 'fill-color': p.greenery, 'fill-opacity': 0.7 },
      },
      {
        id: 'park',
        type: 'fill',
        source: 'openmaptiles',
        'source-layer': 'park',
        paint: { 'fill-color': p.park, 'fill-opacity': 0.8 },
      },

      // Footways, paths, steps and cycleways — OpenMapTiles folds them all into
      // the `path` class. Faint and dashed so they read as pedestrian ways, not
      // roads, and only from z16: at a city overview 15k+ of them would bury the
      // streets. The zoom gate is on opacity, NOT the layer's minzoom: the
      // offline source stops at z14, so a layer whose minzoom is above 14 never
      // builds a render bucket for the (overzoomed) z14 tiles and stays blank at
      // every zoom. minzoom 14 keeps it drawable; opacity hides it below z16.
      // Click/hover gating to z16 is done in MapView (see roadLayersAt).
      {
        id: 'road-path',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['==', 'class', 'path'],
        minzoom: 14,
        paint: {
          'line-color': p.roadSecondary,
          'line-dasharray': [1.5, 1.75],
          'line-width': ['interpolate', ['linear'], ['zoom'], 16, 0.6, 18.5, 2.2],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 15.6, 0, 16, 0.75],
        },
      },
      {
        id: 'road-minor',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['in', 'class', 'minor', 'service', 'street'],
        minzoom: 13,
        paint: {
          'line-color': p.roadMinor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.6, 18, 7],
        },
      },
      {
        id: 'road-secondary',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['in', 'class', 'secondary', 'tertiary'],
        paint: {
          'line-color': p.roadSecondary,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.6, 18, 9],
        },
      },
      {
        id: 'road-major',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['in', 'class', 'motorway', 'trunk', 'primary'],
        paint: {
          'line-color': p.roadMajor,
          'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.8, 18, 14],
        },
      },

      {
        id: 'boundary-region',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        filter: ['all', ['>=', 'admin_level', 3], ['<=', 'admin_level', 6]],
        paint: { 'line-color': p.boundaryRegion, 'line-dasharray': [3, 2], 'line-width': 0.8 },
      },
      {
        id: 'boundary-country',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        filter: ['<=', 'admin_level', 2],
        paint: { 'line-color': p.boundaryCountry, 'line-width': 1.2 },
      },

      {
        id: BUILDING_LAYER_ID,
        type: 'fill-extrusion',
        source: BUILDING_SOURCE,
        'source-layer': BUILDING_SOURCE_LAYER,
        // z14 is the first zoom where OpenMapTiles carries render_height; showing
        // buildings below it renders them flat (no height in the data). Gate here
        // so every visible building is a real 3D volume, never squashed.
        minzoom: 14,
        paint: {
          'fill-extrusion-color': buildingColor,
          // Real height directly — no zoom-fade, so buildings never flatten to
          // the ground when you zoom out (the online whole-world view does that).
          'fill-extrusion-height': ['to-number', ['get', 'render_height'], 0],
          'fill-extrusion-base': ['to-number', ['get', 'render_min_height'], 0],
          'fill-extrusion-opacity': theme === 'light' ? 0.96 : 0.95,
          'fill-extrusion-vertical-gradient': true,
        },
      },

      // House numbers, only once you are close enough for them to mean something.
      {
        id: 'housenumber',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'housenumber',
        minzoom: 17.2,
        layout: {
          'text-field': ['get', 'housenumber'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 10,
        },
        paint: {
          'text-color': p.houseText,
          'text-halo-color': p.labelHalo,
          'text-halo-width': 1.2,
        },
      },
      // Street names along the line — the single biggest thing the map was
      // missing: without them you had to click a road to learn what it is.
      {
        id: 'road-label',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'transportation_name',
        minzoom: 13,
        layout: {
          'symbol-placement': 'line',
          'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name'], ['get', 'ref']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 13, 9.5, 18, 13],
          'text-max-angle': 32,
          'text-padding': 2,
          'symbol-spacing': 260,
        },
        paint: {
          'text-color': p.roadText,
          'text-halo-color': p.labelHalo,
          'text-halo-width': 1.5,
        },
      },
      // Points of interest (shops, cafés, museums, transport…) as a dot + name.
      // Text-only on purpose: the style carries no sprite sheet, so no icons.
      {
        id: 'poi-dot',
        type: 'circle',
        source: 'openmaptiles',
        'source-layer': 'poi',
        minzoom: 16,
        // `rank` is OpenMapTiles' own importance score within the tile — keeping
        // only the top ranks is what stops the city centre turning into a wall of
        // overlapping dots and repeated park/entrance labels.
        filter: ['<=', ['to-number', ['get', 'rank'], 99], 12],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 1.5, 18.5, 2.8],
          'circle-color': p.poiDot,
          'circle-opacity': 0.7,
        },
      },
      {
        id: 'poi-label',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'poi',
        minzoom: 16.5,
        filter: ['<=', ['to-number', ['get', 'rank'], 99], 8],
        layout: {
          'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 16.5, 9.5, 18.5, 11.5],
          'text-anchor': 'top',
          'text-offset': [0, 0.6],
          'text-max-width': 7,
          'text-padding': 6,
          'text-optional': true,
          'symbol-sort-key': ['to-number', ['get', 'rank'], 99],
        },
        paint: {
          'text-color': p.poiText,
          'text-halo-color': p.labelHalo,
          'text-halo-width': 1.4,
        },
      },

      {
        id: 'place-suburb',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        filter: ['in', 'class', 'suburb', 'neighbourhood', 'quarter'],
        minzoom: 13,
        layout: {
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 13, 10, 16, 13],
          'text-letter-spacing': 0.08,
          'text-transform': 'uppercase',
        },
        paint: {
          'text-color': p.suburbText,
          'text-halo-color': p.labelHalo,
          'text-halo-width': 1.4,
        },
      },
      {
        id: 'place-city',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        filter: ['in', 'class', 'city', 'town'],
        layout: {
          'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']],
          'text-font': ['Noto Sans Bold'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 8, 13, 14, 20],
        },
        paint: {
          'text-color': p.cityText,
          'text-halo-color': p.labelHalo,
          'text-halo-width': 1.6,
        },
      },
    ],
  };
}
