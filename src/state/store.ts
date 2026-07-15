/** App store for the Tashkent 3D viewer (Zustand). */
import { create } from 'zustand';
import type { BuildingInfo, RoadInfo } from '../types';
import type { MapMode, MapTheme } from '../map/mapStyle';

/** A landmark request. `seq` increments on every pick, so choosing the same
 * landmark twice is still two distinct requests — otherwise re-selecting the
 * landmark you already flew to would leave the camera wherever you panned it. */
export interface LandmarkRequest {
  id: string;
  seq: number;
}

interface AppState {
  selected: BuildingInfo | null;
  selectedRoad: RoadInfo | null;
  activeLandmark: LandmarkRequest | null;
  labels: boolean;
  mode: MapMode;
  theme: MapTheme;
  offlineAvailable: boolean;
  /** What the offline bundle is doing right now. `loading` blocks the map behind
   * an overlay: the point of offline mode is that everything is there, so the
   * user should see it ready or see why it isn't — never a half-loaded map. */
  offlineStatus: 'idle' | 'loading' | 'ready' | 'error';
  /** Select the whole structure (every touching OSM part) rather than the single
   * way under the cursor. A tower is mapped as a stack of parts, so without this
   * a click grabs one slab of it. */
  wholeBuilding: boolean;

  selectBuilding: (info: BuildingInfo) => void;
  enrichSelected: (patch: Partial<BuildingInfo>) => void;
  selectRoad: (info: RoadInfo) => void;
  enrichRoad: (patch: Partial<RoadInfo>) => void;
  clearSelected: () => void;
  setActiveLandmark: (id: string | null) => void;
  toggleLabels: () => void;
  setMode: (mode: MapMode) => void;
  toggleTheme: () => void;
  setOfflineAvailable: (v: boolean) => void;
  setOfflineStatus: (status: AppState['offlineStatus']) => void;
  toggleWholeBuilding: () => void;
}

export const useStore = create<AppState>((set) => ({
  selected: null,
  selectedRoad: null,
  activeLandmark: null,
  labels: true,
  // Offline-first: the app boots on the local city bundle and never needs the
  // network. App.tsx falls back to 'online' only if no bundle is present, so a
  // build without `npm run download-offline` still shows something.
  mode: 'offline',
  theme: 'dark',
  offlineAvailable: false,
  offlineStatus: 'idle',
  wholeBuilding: true,

  selectBuilding: (info) => set({ selected: info, selectedRoad: null }),
  enrichSelected: (patch) =>
    set((s) => (s.selected ? { selected: { ...s.selected, ...patch } } : s)),
  selectRoad: (info) => set({ selectedRoad: info, selected: null }),
  enrichRoad: (patch) =>
    set((s) => (s.selectedRoad ? { selectedRoad: { ...s.selectedRoad, ...patch } } : s)),
  clearSelected: () => set({ selected: null, selectedRoad: null }),
  setActiveLandmark: (id) =>
    set((s) => ({
      activeLandmark: id === null ? null : { id, seq: (s.activeLandmark?.seq ?? 0) + 1 },
    })),
  toggleLabels: () => set((s) => ({ labels: !s.labels })),
  // Re-picking the mode you are already in must be a no-op: it used to clear the
  // open building/road card, which read as the app losing your selection.
  setMode: (mode) => set((s) => (s.mode === mode ? s : { mode, selected: null, selectedRoad: null })),
  toggleTheme: () => set((s) => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
  setOfflineAvailable: (offlineAvailable) => set({ offlineAvailable }),
  setOfflineStatus: (offlineStatus) => set({ offlineStatus }),
  toggleWholeBuilding: () => set((s) => ({ wholeBuilding: !s.wholeBuilding })),
}));
