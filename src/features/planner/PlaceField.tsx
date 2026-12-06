/**
 * Place input following the ARIA 1.2 combobox pattern: an input with a
 * listbox popup, aria-activedescendant for the highlighted option, arrow
 * keys to move, Enter to choose, Escape to close. The first option is
 * always «Миний байршил» (the phone's position).
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Place } from '../../contracts';
import { announce } from '../../app/announce';
import { inMongoliaBBox } from '../../lib/geo';
import { nearLabel, placeSubtitle } from '../../lib/format';
import { GEO_ERROR, LOCATING, PLACES_ERROR, UNKNOWN_PLACE, noMatches, type GeoErrorKind } from './copy';
import type { EndpointState, PlaceIndexLike } from './controller';
import { pointRef, type EndpointRef } from './url';

interface Props {
  id: string;
  label: string;
  state: EndpointState;
  index: PlaceIndexLike | null;
  placesStatus: 'loading' | 'ready' | 'error';
  onSelect: (ref: EndpointRef, ownPosition?: { nearby: string }) => void;
  onInteract: () => void;
}

type Geo = { status: 'idle' } | { status: 'locating' } | { status: 'error'; kind: GeoErrorKind };

type Option = { kind: 'geo' } | { kind: 'place'; place: Place };

const MAX_RESULTS = 8;

export function PlaceField({ id, label, state, index, placesStatus, onSelect, onInteract }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [geo, setGeo] = useState<Geo>({ status: 'idle' });

  const selectedLabel = state.status === 'ok' ? state.endpoint.label : '';
  const results = useMemo<Place[]>(() => {
    const q = query.trim();
    if (!q || !index) return [];
    try {
      return index.search(q, MAX_RESULTS);
    } catch {
      return [];
    }
  }, [query, index]);

  const q = query.trim();
  // «Миний байршил» leads the list until the person starts typing a name.
  const showGeo = q === '' || q === selectedLabel;
  const firstPlace = showGeo ? 1 : 0;
  const options: Option[] = useMemo(() => {
    const places = results.map((place) => ({ kind: 'place' as const, place }));
    return showGeo ? [{ kind: 'geo' as const }, ...places] : places;
  }, [results, showGeo]);
  const expanded = open && editing && options.length > 0;

  const noMatch = editing && q !== '' && q !== selectedLabel && placesStatus === 'ready' && results.length === 0;

  // Tell screen reader users when nothing matches, after typing pauses.
  useEffect(() => {
    if (!noMatch) return;
    const t = setTimeout(() => announce(noMatches(q)), 700);
    return () => clearTimeout(t);
  }, [noMatch, q]);

  const listId = `${id}-list`;
  const noteId = `${id}-note`;
  const optionId = (i: number) => `${id}-opt-${i}`;

  const close = () => {
    setOpen(false);
    setActive(-1);
  };

  const finishEditing = () => {
    setEditing(false);
    close();
  };

  const chooseGeo = () => {
    close();
    if (!('geolocation' in navigator)) {
      setGeo({ status: 'error', kind: 'unsupported' });
      announce(GEO_ERROR.unsupported);
      return;
    }
    setGeo({ status: 'locating' });
    announce(LOCATING);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude: lat, longitude: lon } = pos.coords;
        if (!inMongoliaBBox({ lat, lon })) {
          setGeo({ status: 'error', kind: 'outside' });
          announce(GEO_ERROR.outside);
          return;
        }
        setGeo({ status: 'idle' });
        const near = index?.nearest({ lat, lon }, 30000);
        setEditing(false);
        onSelect(pointRef(lat, lon), { nearby: near ? nearLabel(near.name) : '' });
      },
      (err) => {
        const kind: GeoErrorKind = err.code === 1 ? 'denied' : err.code === 3 ? 'timeout' : 'unavailable';
        setGeo({ status: 'error', kind });
        announce(GEO_ERROR[kind]);
      },
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 5 * 60 * 1000 },
    );
  };

  const choose = (i: number) => {
    const opt = options[i];
    if (!opt) return;
    if (opt.kind === 'geo') {
      chooseGeo();
      return;
    }
    setGeo({ status: 'idle' });
    setQuery(opt.place.name);
    finishEditing();
    onSelect({ kind: 'place', id: opt.place.id });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const n = options.length;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (n === 0) break;
        if (!open) {
          setOpen(true);
          setActive(results.length ? firstPlace : 0);
        } else setActive((a) => (a + 1) % n);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (n === 0) break;
        if (!open) {
          setOpen(true);
          setActive(n - 1);
        } else setActive((a) => (a <= 0 ? n - 1 : a - 1));
        break;
      case 'Enter':
        if (expanded && active >= 0) {
          e.preventDefault();
          choose(active);
        } else if (results.length > 0 && q !== selectedLabel) {
          e.preventDefault();
          choose(firstPlace);
        }
        break;
      case 'Escape':
        if (open) {
          e.preventDefault();
          close();
        } else if (editing) {
          setQuery(selectedLabel);
        }
        break;
      case 'Tab':
        close();
        break;
      default:
        break;
    }
  };

  // Keep the highlighted option in view inside the scrolling list.
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  let note: { text: string; tone: 'meta' | 'error' } | null = null;
  if (geo.status === 'locating') note = { text: LOCATING, tone: 'meta' };
  else if (geo.status === 'error') note = { text: GEO_ERROR[geo.kind], tone: 'error' };
  else if (noMatch) note = { text: noMatches(q), tone: 'error' };
  else if (editing && placesStatus === 'loading' && q) note = { text: 'Газрын нэрсийг ачаалж байна.', tone: 'meta' };
  else if (placesStatus === 'error' && (editing || state.status === 'pending')) note = { text: PLACES_ERROR, tone: 'error' };
  else if (!editing && state.status === 'unknown') note = { text: UNKNOWN_PLACE, tone: 'error' };
  else if (!editing && state.status === 'ok' && state.endpoint.sublabel) note = { text: state.endpoint.sublabel, tone: 'meta' };


  return (
    <div class="field place">
      <label class="label" for={`${id}-input`}>
        {label}
      </label>
      <div class="combo">
        <input
          ref={input}
          id={`${id}-input`}
          class="input combo__input"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
          aria-describedby={note ? noteId : undefined}
          aria-invalid={note?.tone === 'error' ? true : undefined}
          autocomplete="off"
          autocapitalize="words"
          spellcheck={false}
          enterKeyHint="search"
          placeholder="Сум, хот, газрын нэр"
          value={editing ? query : state.status === 'pending' ? '' : selectedLabel}
          onFocus={(e) => {
            onInteract();
            setEditing(true);
            setQuery(selectedLabel);
            const el = e.currentTarget;
            requestAnimationFrame(() => el.select());
            setOpen(true);
          }}
          onBlur={finishEditing}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            setOpen(true);
            setActive(-1);
            if (geo.status === 'error') setGeo({ status: 'idle' });
          }}
          onKeyDown={onKeyDown}
        />
        <ul
          id={listId}
          role="listbox"
          aria-label={`${label}: санал болгох газрууд`}
          class="combo__list"
          hidden={!expanded}
        >
          {options.map((opt, i) => (
            <li
              key={opt.kind === 'geo' ? 'geo' : opt.place.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              class={`combo__opt${i === active ? ' is-active' : ''}${opt.kind === 'geo' ? ' combo__opt--geo' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
            >
              {opt.kind === 'geo' ? (
                <>
                  <span class="combo__name">Миний байршил</span>
                  <span class="combo__sub">Утасны байршлыг ашиглах</span>
                </>
              ) : (
                <>
                  <span class="combo__name">{opt.place.name}</span>
                  <span class="combo__sub">{placeSubtitle(opt.place)}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      <p id={noteId} class={`field__note${note?.tone === 'error' ? ' is-error' : ''}`}>
        {note?.text ?? ''}
      </p>
    </div>
  );
}
