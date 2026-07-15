/** Floating info card for the currently selected road. */
import { useStore } from '../state/store';
import { IconButton } from './ui';
import { IconClose, IconRoad } from './icons';
import { Rows, RawTags, Coords } from './InfoRows';
import { roadRows, pickName, pickSecondaryName, describeKind, isOneway } from '../lib/osmTags';

/** Fallback labels for the tile's own `class` — used until OSM's `highway` tag
 * arrives (and for roads outside the loaded city, where it never does). */
const TILE_CLASS_LABELS: Record<string, string> = {
  motorway: 'Автомагистраль',
  trunk: 'Магистраль',
  primary: 'Главная дорога',
  secondary: 'Второстепенная',
  tertiary: 'Третьестепенная',
  minor: 'Местная',
  service: 'Проезд',
  street: 'Улица',
  path: 'Тропа',
  track: 'Грунтовая',
};

export function RoadCard() {
  const r = useStore((s) => s.selectedRoad);
  const close = useStore((s) => s.clearSelected);
  if (!r) return null;

  const title = pickName(r.tags) ?? 'Дорога';
  const secondary = pickSecondaryName(r.tags);
  const cls = describeKind(r.tags) ?? TILE_CLASS_LABELS[r.tileClass] ?? r.tileClass;
  const oneway = isOneway(r.tags);
  const rows = roadRows(r.tags);
  if (r.bridge || r.tunnel) rows.push({ label: 'Сооружение', value: r.bridge ? 'Мост' : 'Тоннель' });

  return (
    <aside className="building-card" aria-label="Сведения о дороге">
      <header className="bc-head">
        <span className="bc-title">
          <IconRoad size={18} />
          <span className="bc-title-txt">
            {title}
            {secondary && <span className="bc-subtitle">{secondary}</span>}
          </span>
        </span>
        <IconButton title="Закрыть" onClick={close}>
          <IconClose size={16} />
        </IconButton>
      </header>

      <div className="bc-metrics">
        <div className="bc-metric">
          <span className="bc-val bc-val--sm">{cls}</span>
          <span className="bc-lbl">Класс</span>
        </div>
        <div className="bc-metric">
          <span className="bc-val">{oneway ? 'Да' : 'Нет'}</span>
          <span className="bc-lbl">Одностороннее</span>
        </div>
      </div>

      <Rows rows={rows} />
      <Coords lngLat={r.lngLat} />
      <RawTags tags={r.tags} osmId={r.osmId} />

      {r.enriching && <div className="bc-loading">Загрузка сведений из OpenStreetMap…</div>}
      {!r.enriching && r.noData && (
        <div className="bc-empty">Эта точка вне загруженных данных OSM — показан только класс из тайла.</div>
      )}
    </aside>
  );
}
