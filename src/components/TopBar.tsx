/** Top overlay bar — brand, search, online/offline switch, labels, reset view. */
import { useStore } from '../state/store';
import { getActiveMap } from '../map/mapRef';
import { INITIAL_VIEW, CITY_NAME, CITY_SUBTITLE } from '../config/city';
import { Button, Toggle } from './ui';
import { SearchBox } from './SearchBox';

export function TopBar() {
  const labels = useStore((s) => s.labels);
  const toggleLabels = useStore((s) => s.toggleLabels);
  const theme = useStore((s) => s.theme);
  const wholeBuilding = useStore((s) => s.wholeBuilding);
  const toggleWholeBuilding = useStore((s) => s.toggleWholeBuilding);
  const toggleTheme = useStore((s) => s.toggleTheme);

  const flyHome = () => {
    getActiveMap()?.flyTo({
      center: INITIAL_VIEW.center,
      zoom: INITIAL_VIEW.zoom,
      pitch: INITIAL_VIEW.pitch,
      bearing: INITIAL_VIEW.bearing,
      duration: 1800,
      essential: true,
    });
    useStore.getState().setActiveLandmark(null);
    useStore.getState().clearSelected();
  };

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true" />
        <span className="brand-txt">
          <span className="brand-name">{CITY_NAME}</span>
          <span className="brand-sub">{CITY_SUBTITLE}</span>
        </span>
      </div>
      <SearchBox />
      <div className="topbar-actions">
        <div className="mode-badge" title="Данные Ташкента загружены локально — карта работает без интернета">
          <span className="mode-dot" aria-hidden="true" />
          Офлайн
        </div>
        <Toggle label="Подписи" checked={labels} onChange={toggleLabels} />
        <Toggle
          label="Здание целиком"
          checked={wholeBuilding}
          onChange={toggleWholeBuilding}
          title={
            wholeBuilding
              ? 'Клик выделяет всю постройку со всеми её частями'
              : 'Клик выделяет только ту часть здания, куда вы попали'
          }
        />
        <button
          type="button"
          className="icon-btn"
          onClick={toggleTheme}
          title={theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          aria-label="Переключить тему"
        >
          {theme === 'dark' ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
            </svg>
          )}
        </button>
        <Button variant="ghost" onClick={flyHome} title="Вернуться к общему виду">
          Общий вид
        </Button>
      </div>
    </header>
  );
}
