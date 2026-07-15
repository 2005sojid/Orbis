import { useEffect } from 'react';
import { MapView } from './map/MapView';
import { TopBar } from './components/TopBar';
import { LandmarksPanel } from './components/LandmarksPanel';
import { BuildingCard } from './components/BuildingCard';
import { RoadCard } from './components/RoadCard';
import { ControlsHint } from './components/ControlsHint';
import { OfflineOverlay } from './components/OfflineOverlay';
import { useStore } from './state/store';
import { offlineAvailable, preloadOfflineData, preloadAround } from './lib/offlineOsm';
import { CITY_NAME, CITY_CENTER } from './config/city';
import './app.css';

export function App() {
  const setOfflineAvailable = useStore((s) => s.setOfflineAvailable);
  const theme = useStore((s) => s.theme);
  useEffect(() => {
    document.title = `${CITY_NAME} 3D — интерактивная карта`;
    offlineAvailable().then((has) => {
      setOfflineAvailable(has);
      // Offline is the default mode. If the local bundle is missing (e.g. a build
      // where `npm run download-offline` was never run), fall back to online so
      // the map still works instead of requesting tiles that 404.
      if (!has) {
        useStore.getState().setMode('online');
        return;
      }
      // Warm the search index and the data under the opening view while the user
      // is still watching the intro fly-in, so the first click or query doesn't
      // pay for it. Deferred to idle so it never competes with the first paint.
      const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1200));
      idle(() => {
        preloadOfflineData();
        preloadAround(CITY_CENTER[0], CITY_CENTER[1]);
      });
    });
  }, [setOfflineAvailable]);
  // Sync the theme to the document root so the CSS light/dark tokens apply.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div className="app">
      <MapView />
      <div className="overlay">
        <TopBar />
        <LandmarksPanel />
        <BuildingCard />
        <RoadCard />
        <ControlsHint />
      </div>
      <OfflineOverlay />
    </div>
  );
}
