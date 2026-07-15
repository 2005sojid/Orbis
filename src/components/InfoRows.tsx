/** Shared pieces of the building/road info cards. */
import type { Row } from '../lib/osmTags';
import { osmLink, type Tags } from '../lib/osmTags';

/** The curated rows: label on the left, value (sometimes a link) on the right. */
export function Rows({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return null;
  return (
    <dl className="bc-rows">
      {rows.map((r) => (
        <div key={r.label}>
          <dt>{r.label}</dt>
          <dd>
            {r.href ? (
              <a href={r.href} target="_blank" rel="noopener noreferrer">
                {r.value}
              </a>
            ) : (
              r.value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Everything OSM knows about the object, verbatim. The curated rows above cover
 * the tags worth a translated label; this makes sure the rest is still there
 * instead of being quietly dropped — including the object's id on osm.org.
 */
export function RawTags({ tags, osmId }: { tags: Tags; osmId?: string }) {
  const keys = Object.keys(tags).sort();
  if (keys.length === 0 && !osmId) return null;
  return (
    <details className="bc-raw">
      <summary>Все теги OSM · {keys.length}</summary>
      <div className="bc-raw-body">
        {keys.map((k) => (
          <div key={k}>
            <span className="mono bc-raw-k">{k}</span>
            <span className="mono bc-raw-v">{tags[k]}</span>
          </div>
        ))}
      </div>
      {osmId && (
        <a className="bc-osm-link" href={osmLink(osmId)} target="_blank" rel="noopener noreferrer">
          Открыть {osmId} на openstreetmap.org →
        </a>
      )}
    </details>
  );
}

/** Latitude/longitude of the click, always shown — it is the one fact that never
 * depends on how well the object happens to be mapped. */
export function Coords({ lngLat }: { lngLat: [number, number] }) {
  return (
    <div className="bc-coords mono">
      {lngLat[1].toFixed(5)}, {lngLat[0].toFixed(5)}
    </div>
  );
}
