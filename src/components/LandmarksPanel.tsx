/** Quick fly-to list of the active city's landmarks (from cities.json). */
import { useStore } from '../state/store';
import { LANDMARKS } from '../config/city';
import { cx } from './ui';

export function LandmarksPanel() {
  const active = useStore((s) => s.activeLandmark);
  const setActive = useStore((s) => s.setActiveLandmark);

  return (
    <nav className="landmarks" aria-label="Точки города">
      <div className="landmarks-title">Точки города</div>
      <div className="landmarks-list">
        {LANDMARKS.map((l) => (
          <button
            key={l.id}
            type="button"
            className={cx('landmark', active?.id === l.id && 'is-active')}
            onClick={() => setActive(l.id)}
          >
            <span className="lm-name">{l.name}</span>
            <span className="lm-sub">{l.subtitle}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}
