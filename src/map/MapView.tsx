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
 *
 * The pure maths lives in its own modules so it can be unit-tested without a
 * live map: footprint geometry in `lib/buildingGeometry`, 3D click resolution in
 * `map/pickBuilding`, the highlight builder in `map/buildShell`, and the WASD
 * camera in `map/mapKeyboardNav`. What remains here is the wiring: the map
 * instance, its sources and layers, and the event handlers between them.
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
import { subLineAt, nearestOnLine } from '../lib/pickGeometry';
import { inflate, fc } from '../lib/buildingGeometry';
import { pickBuildingFootprint, type Pick } from './pickBuilding';
import { buildShell } from './buildShell';
import { installKeyboardNav } from './mapKeyboardNav';
import { mapStyle, BUILDING_LAYER_ID, BUILDING_SOURCE, BUILDING_SOURCE_LAYER, LABEL_LAYER_IDS } from './mapStyle';
import { setActiveMap } from './mapRef';
import { INITIAL_VIEW, LANDMARKS, WORLD_MIN_ZOOM, OFFLINE_MIN_ZOOM, MAX_ZOOM } from '../config/city';

const ROAD_LAYERS = ['road-major', 'road-secondary', 'road-minor'];
// Footpaths are drawn only from z16 (mapStyle `road-path`), so they must only be
// pickable from z16 too — below it they are invisible and would otherwise swallow
// clicks meant for the streets beneath them.
const PATH_LAYER_ID = 'road-path';
const PATH_MIN_ZOOM = 16;
const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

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
    // Read the URL hash *before* creating the map: with `hash: true` MapLibre
    // starts writing the camera into it immediately, so this is the only moment
    // that can tell a fresh visit from a shared deep link.
    const hadInitialHash = window.location.hash.length > 1;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: mapStyle(useStore.getState().mode, useStore.getState().theme),
      center: INITIAL_VIEW.center,
      zoom: INITIAL_VIEW.zoom - 1.6,
      pitch: 24,
      bearing: INITIAL_VIEW.bearing,
      maxPitch: 78,
      // Camera reach is set from the active mode below; offline locks it to the
      // city, online opens the whole world (the fallback when no bundle exists).
      minZoom: WORLD_MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      antialias: true,
      attributionControl: false,
      // Sync the camera to the URL hash (#zoom/lat/lng/bearing/pitch) so a view
      // can be shared or bookmarked and restored exactly.
      hash: true,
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

    /**
     * The highlight shell for the current selection.
     *
     * `buildShell` is pure — it reads the building tiles it is handed — so the
     * tiles are queried here, from whatever is loaded at this moment. That is
     * also why the selection is rebuilt on `idle` and at new zooms below: the
     * tiles it depends on change, and the shell has to follow them.
     */
    const shell = (shapes: BuildingShape[], picked: { h: number; base: number } | null, at: [number, number]) =>
      buildShell(
        map.querySourceFeatures(BUILDING_SOURCE, { sourceLayer: BUILDING_SOURCE_LAYER }),
        shapes,
        picked,
        at,
      );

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

    // The async half of selecting a building: resolve its OSM footprint(s) at the
    // clicked point, build the highlight, and fill in the card. Shared by a fresh
    // click and by the "whole structure / single part" toggle, which re-runs it in
    // place on the open selection so the change shows without needing another click.
    const enrichBuildingSelection = (center: [number, number], tileHeight: number | null, tileBase: number) => {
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
      enrichBuildingSelection(center, tileHeight, tileBase);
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
      // Look the OSM way up from a point *on the clicked road line*, not the raw
      // click. The box-picker accepts a click a few pixels off the line, and from
      // there the nearest OSM road can be the sidewalk running beside the street;
      // snapping onto the line (plus preferVehicular) keeps the card and the
      // highlight on the road that was actually hit. When the click landed on a
      // footpath itself (a selectable layer from z16), footpaths stay eligible so
      // it resolves to that path rather than jumping to a nearby street.
      const clickedPath = String(f.properties?.class ?? '') === 'path';
      const snap = nearestOnLine(f.geometry, lngLat.lng, lngLat.lat) ?? [lngLat.lng, lngLat.lat];
      enrichRoadAt(snap[0], snap[1], online, ac.signal, !clickedPath)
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

    // Thin road lines are hard to hit with a single-pixel query — worst at a
    // steep pitch, where roads compress on screen to a sliver and a click that
    // looks dead-on lands a pixel to the side. So the pick samples a small box
    // around the cursor and keeps the road nearest to it, which makes roads
    // selectable from any angle instead of only when aimed exactly at the line.
    const ROAD_HIT_TOL = 6;
    const roadsAround = (pt: maplibregl.Point): MapGeoJSONFeature[] =>
      map.queryRenderedFeatures(
        [
          [pt.x - ROAD_HIT_TOL, pt.y - ROAD_HIT_TOL],
          [pt.x + ROAD_HIT_TOL, pt.y + ROAD_HIT_TOL],
        ],
        { layers: map.getZoom() >= PATH_MIN_ZOOM ? [...ROAD_LAYERS, PATH_LAYER_ID] : ROAD_LAYERS },
      );
    const pickRoad = (pt: maplibregl.Point, lngLat: maplibregl.LngLat): MapGeoJSONFeature | null => {
      const rf = roadsAround(pt);
      if (rf.length <= 1) return rf[0] ?? null;
      // Several segments fall in the box; keep the one whose rendered line passes
      // closest to the click pixel — measured to the nearest point *on* the line,
      // not its nearest vertex, so a long straight segment is not misjudged by
      // where its corners happen to fall.
      let best = rf[0];
      let bestD = Infinity;
      for (const f of rf) {
        const near = nearestOnLine(f.geometry, lngLat.lng, lngLat.lat);
        if (!near) continue;
        const p = map.project(near);
        const d = Math.hypot(p.x - pt.x, p.y - pt.y);
        if (d < bestD) {
          bestD = d;
          best = f;
        }
      }
      return best;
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
      const pick = bf.length > 0 ? pickBuildingFootprint(map, bf, pt) : null;
      if (!pick) {
        clearHover();
        const overRoad = roadsAround(pt).length > 0;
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
      const pick = bf.length > 0 ? pickBuildingFootprint(map, bf, e.point) : null;
      if (pick) return selectBuilding(pick, e.point);
      const road = pickRoad(e.point, e.lngLat);
      if (road) return selectRoad(road, e.lngLat);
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
      // A shared deep link (#zoom/lat/lng/…) already positions the camera; only
      // play the cinematic reveal on a fresh visit with no location in the URL.
      if (!hadInitialHash) {
        map.easeTo({
          center: INITIAL_VIEW.center,
          zoom: INITIAL_VIEW.zoom,
          pitch: INITIAL_VIEW.pitch,
          bearing: INITIAL_VIEW.bearing,
          duration: 2600,
        });
      }
    });

    // React to selection dismissal + online/offline mode + light/dark switches.
    let currentMode = useStore.getState().mode;
    let currentTheme = useStore.getState().theme;
    let currentWhole = useStore.getState().wholeBuilding;
    const unsub = useStore.subscribe((s) => {
      if (!s.selected && !s.selectedRoad) clearHighlights();
      // Flipping "whole structure / single part" re-runs the open building
      // selection in place, so the card and highlight update immediately instead
      // of only on the next click.
      if (s.wholeBuilding !== currentWhole) {
        currentWhole = s.wholeBuilding;
        if (s.selected) {
          useStore.getState().enrichSelected({ enriching: true });
          enrichBuildingSelection(s.selected.lngLat, s.selected.height, s.selected.minHeight ?? 0);
        }
      }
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

    const removeKeyboardNav = installKeyboardNav(map);

    const resizeObserver = new ResizeObserver(() => map.resize());
    resizeObserver.observe(containerRef.current);

    return () => {
      unsub();
      for (const t of kickTimers) clearTimeout(t);
      enrichAbort.current?.abort();
      removeKeyboardNav();
      cancelAnimationFrame(hoverRaf);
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
