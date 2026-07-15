/** Floating info card for the currently selected building. */
import { useStore } from '../state/store';
import { IconButton } from './ui';
import { IconClose, IconBuilding } from './icons';
import { Rows, RawTags, Coords } from './InfoRows';
import { buildingRows, pickName, pickSecondaryName, describeKind } from '../lib/osmTags';

export function BuildingCard() {
  const b = useStore((s) => s.selected);
  const close = useStore((s) => s.clearSelected);
  if (!b) return null;

  const title = pickName(b.tags) ?? 'Здание';
  const secondary = pickSecondaryName(b.tags);
  const kind = describeKind(b.tags);
  // Only real OSM data — a missing value stays a dash rather than a guess.
  const heightText = b.height != null ? `${b.height.toFixed(0)} м` : '—';
  const levels = b.tags['building:levels'];
  const levelsText = levels ? levels : '—';
  const rows = buildingRows(b.tags);

  return (
    <aside className="building-card" aria-label="Сведения о здании">
      <header className="bc-head">
        <span className="bc-title">
          <IconBuilding size={18} />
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
          <span className="bc-val mono">{heightText}</span>
          <span className="bc-lbl">Высота</span>
        </div>
        <div className="bc-metric">
          <span className="bc-val mono">{levelsText}</span>
          <span className="bc-lbl">Этажей</span>
        </div>
      </div>

      {/* `Тип` is already the first curated row; drop it from the header when it
          would just repeat the title of an unnamed building. */}
      {title === 'Здание' && kind && kind !== 'здание' && <div className="bc-kind">{kind}</div>}

      <Rows rows={rows} />

      {b.pois.length > 0 && (
        <div className="bc-pois">
          <div className="bc-pois-title">Внутри · {b.pois.length}</div>
          <ul>
            {b.pois.map((p) => (
              <li key={p.osmId}>
                <span className="bc-poi-name">{p.name}</span>
                {p.kind && <span className="bc-poi-kind">{p.kind}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <Coords lngLat={b.lngLat} />
      <RawTags tags={b.tags} osmId={b.osmId} />

      {b.parts != null && b.parts > 1 && (
        <div className="bc-note">Постройка из {b.parts} частей OSM — выделены все.</div>
      )}

      {b.enriching && <div className="bc-loading">Загрузка сведений из OpenStreetMap…</div>}
      {!b.enriching && b.noData && (
        <div className="bc-empty">Эта точка вне загруженных данных OSM — доступна только высота из тайла.</div>
      )}
      {!b.enriching && !b.noData && rows.length === 0 && (
        <div className="bc-empty">В OpenStreetMap у этого здания нет тегов, кроме контура.</div>
      )}
    </aside>
  );
}
