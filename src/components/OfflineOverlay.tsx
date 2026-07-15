/**
 * What offline mode is doing.
 *
 * Offline is the mode where everything is supposed to already be there, so the
 * user is never dropped into a half-loaded map: while the bundle is being read
 * the map is covered, and if it cannot be read the overlay says so instead of
 * leaving a map that quietly knows nothing.
 */
import { useStore } from '../state/store';

export function OfflineOverlay() {
  const status = useStore((s) => s.offlineStatus);
  const setMode = useStore((s) => s.setMode);
  const setStatus = useStore((s) => s.setOfflineStatus);

  if (status !== 'loading' && status !== 'error') return null;

  if (status === 'error') {
    return (
      <div className="offline-overlay" role="alert">
        <div className="oo-box">
          <div className="oo-title">Офлайн-данные не загрузились</div>
          <p className="oo-text">
            Пакет города не найден или повреждён. Соберите его командой{' '}
            <code>npm run download-offline</code> и перезагрузите страницу.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setStatus('idle');
              setMode('online');
            }}
          >
            Вернуться в онлайн
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="offline-overlay" aria-live="polite">
      <div className="oo-box">
        <span className="oo-spinner" aria-hidden="true" />
        <div className="oo-title">Загрузка офлайн-данных…</div>
        <p className="oo-text">Тайлы, шрифты и объекты города — всё локально, без сети.</p>
      </div>
    </div>
  );
}
