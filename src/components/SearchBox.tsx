/** Place search (local city data + OSM Nominatim) that flies to the result. */
import { useEffect, useRef, useState } from 'react';
import { search, type Place } from '../lib/geocode';
import { useStore } from '../state/store';
import { getActiveMap } from '../map/mapRef';
import { IconSearch } from './icons';

const LIST_ID = 'search-results';

export function SearchBox() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const abortRef = useRef<AbortController | null>(null);
  // Monotonic request id: only the newest query may write results, even if an
  // older request resolves later (local matches resolve without any network).
  const seqRef = useRef(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const mode = useStore((s) => s.mode);

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      setOpen(false);
      return;
    }
    const timer = setTimeout(async () => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const seq = ++seqRef.current;
      setLoading(true);
      try {
        const r = await search(query, mode === 'online', ac.signal);
        if (seq !== seqRef.current) return; // superseded by a newer query
        setResults(r);
        setCursor(-1);
        setOpen(true);
      } catch {
        /* aborted or network error */
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      // Unmounting (or a new keystroke) must also cancel the request in flight,
      // not just the pending timer — otherwise it lands on a dead component.
      abortRef.current?.abort();
    };
  }, [query, mode]);

  // Close the dropdown when the user clicks anywhere outside it; without this it
  // stays pinned over the map until the next query.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const pick = (p: Place) => {
    getActiveMap()?.flyTo({
      center: [p.lng, p.lat],
      zoom: 16.6,
      pitch: 60,
      bearing: -18,
      duration: 2200,
      essential: true,
    });
    setQuery(p.name.split(',')[0]);
    setOpen(false);
    setCursor(-1);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      e.currentTarget.blur();
      return;
    }
    if (!open || results.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => (c + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => (c <= 0 ? results.length - 1 : c - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(results[cursor >= 0 ? cursor : 0]);
    }
  };

  return (
    <div className="search" ref={rootRef}>
      <div className="search-field">
        <IconSearch size={16} />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => results.length > 0 && setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Поиск: улица, здание, адрес…"
          spellCheck={false}
          aria-label="Поиск места"
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls={LIST_ID}
          aria-autocomplete="list"
          aria-activedescendant={cursor >= 0 ? `sr-${cursor}` : undefined}
        />
        {loading && <span className="search-spin" aria-hidden="true" />}
      </div>
      {open && results.length > 0 && (
        <ul className="search-results" id={LIST_ID} role="listbox">
          {results.map((p, i) => (
            <li key={`${p.lng},${p.lat},${i}`} id={`sr-${i}`} role="option" aria-selected={i === cursor}>
              <button
                type="button"
                className={i === cursor ? 'is-cursor' : undefined}
                onClick={() => pick(p)}
                onMouseEnter={() => setCursor(i)}
                tabIndex={-1}
              >
                <span className="sr-name">{p.name}</span>
                {p.kind && <span className="sr-kind">{p.kind}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
