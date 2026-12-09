/**
 * Place input following the ARIA 1.2 combobox pattern: an input with a
 * listbox popup, aria-activedescendant for the highlighted option, arrow
 * keys to move, Enter to choose, Escape to close. Until a name is typed the
 * list offers «Миний байршил» (the device's position).
 *
 * Nothing under the field moves while typing: «no match», «still loading» and
 * the hint are written in the open popup, under the list, not as a note below
 * the input. Only places (and «Миний байршил») are options; the written lines
 * sit outside the listbox and describe the input while they show.
 */

import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Place } from '../../contracts';
import { announce } from '../../app/announce';
import { nearLabel, placeSubtitle } from '../../lib/format';
import { isInsideMongolia } from '../../places/region';
import { usePanelEdge } from '../../ui/panelEdge';
import {
  GEO_ERROR,
  LOCATING,
  MY_POSITION,
  OUTSIDE_POINT,
  PLACES_ERROR,
  PLACES_FAILED,
  PLACES_LOADING,
  UNKNOWN_PLACE,
  matchesFound,
  noMatchHint,
  noMatches,
  type GeoErrorKind,
} from './copy';
import type { EndpointState, PlaceIndexLike } from './controller';
import { pointRef, type EndpointRef } from './url';

interface Props {
  id: string;
  label: string;
  state: EndpointState;
  index: PlaceIndexLike | null;
  placesStatus: 'loading' | 'ready' | 'error';
  onSelect: (ref: EndpointRef, ownPosition?: { nearby: string }) => void;
  /** A control on the label's line, at its right end (the swap button). */
  labelAction?: ComponentChildren;
  /** The place highlighted in the open list (arrow keys or pointer), null when none: the map shows it. */
  onPreview?: (place: Place | null) => void;
}

type Geo = { status: 'idle' } | { status: 'locating' } | { status: 'error'; kind: GeoErrorKind };

type Option = { kind: 'geo' } | { kind: 'place'; place: Place };

const MAX_RESULTS = 8;
/** The result count is announced once typing pauses this long. */
const COUNT_PAUSE_MS = 500;
/** «No match» is announced once typing pauses this long. */
const NO_MATCH_PAUSE_MS = 700;

function searchIndex(index: PlaceIndexLike | null, query: string): Place[] {
  const q = query.trim();
  if (!q || !index) return [];
  try {
    return index.search(q, MAX_RESULTS);
  } catch {
    return [];
  }
}

export function PlaceField({ id, label, state, index, placesStatus, onSelect, labelAction, onPreview }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [geo, setGeo] = useState<Geo>({ status: 'idle' });

  const selectedLabel = state.status === 'ok' ? state.endpoint.label : '';
  const results = useMemo<Place[]>(() => searchIndex(index, query), [query, index]);

  const q = query.trim();
  const typed = q !== '' && q !== selectedLabel;
  // «Миний байршил» leads the list until the person starts typing a name.
  const showGeo = !typed;
  const options: Option[] = useMemo(() => {
    const places = results.map((place) => ({ kind: 'place' as const, place }));
    return showGeo ? [{ kind: 'geo' as const }, ...places] : places;
  }, [results, showGeo]);
  const firstPlace = showGeo ? 1 : 0;

  // Written lines in the popup, under the list (never options).
  let info: string[] = [];
  if (typed && placesStatus === 'loading') info = [PLACES_LOADING];
  else if (typed && placesStatus === 'error') info = [PLACES_ERROR];
  else if (typed && results.length === 0) info = [noMatches(q), noMatchHint(q)];
  else if (!typed && results.length === 0) info = ['Эсвэл газрын нэрээ бичнэ үү.'];
  const noMatch = typed && placesStatus === 'ready' && results.length === 0;

  const expanded = open && editing;
  const listShown = expanded && options.length > 0;
  // The popup never ends halfway through a field below it (its layout; ui/panelEdge.ts).
  const panel = useRef<HTMLDivElement>(null);
  usePanelEdge(panel, expanded, '.field, .trip__dep, .trip__profile', [options, info.join('|')]);
  const subtitle = (place: Place) => index?.subtitle?.(place) ?? placeSubtitle(place);

  // The highlighted suggestion, for the map beside the list.
  const activeOption = listShown && active >= 0 ? options[active] : undefined;
  const previewPlace = activeOption?.kind === 'place' ? activeOption.place : null;
  const previewRef = useRef(onPreview);
  previewRef.current = onPreview;
  useEffect(() => previewRef.current?.(previewPlace), [previewPlace]);
  useEffect(() => () => previewRef.current?.(null), []);

  // Screen readers: how many places matched, or that none did, once typing pauses.
  useEffect(() => {
    if (!editing || !typed || placesStatus !== 'ready') return;
    const n = results.length;
    const t = setTimeout(() => announce(n > 0 ? matchesFound(n) : `${noMatches(q)} ${noMatchHint(q)}`), n > 0 ? COUNT_PAUSE_MS : NO_MATCH_PAUSE_MS);
    return () => clearTimeout(t);
  }, [editing, typed, placesStatus, results, q]);

  const listId = `${id}-list`;
  const noteId = `${id}-note`;
  const infoId = `${id}-info`;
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
        if (!isInsideMongolia(lat, lon)) {
          setGeo({ status: 'error', kind: 'outside' });
          announce(GEO_ERROR.outside);
          return;
        }
        setGeo({ status: 'idle' });
        // What the field can tell; the planner names the position itself when it can.
        const at = index?.pointNames?.({ lat, lon }, 30000)[0] ?? index?.locate?.({ lat, lon }, 30000);
        const nearby = at ? (at.inside ? at.place.name : nearLabel(at.place.name)) : '';
        setEditing(false);
        onSelect(pointRef(lat, lon), { nearby });
      },
      (err) => {
        const kind: GeoErrorKind = err.code === 1 ? 'denied' : err.code === 3 ? 'timeout' : 'unavailable';
        setGeo({ status: 'error', kind });
        announce(GEO_ERROR[kind]);
      },
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 5 * 60 * 1000 },
    );
  };

  const choosePlace = (place: Place) => {
    setGeo({ status: 'idle' });
    setQuery(place.name);
    finishEditing();
    onSelect({ kind: 'place', id: place.id });
  };

  const choose = (opt: Option | undefined) => {
    if (!opt) return;
    if (opt.kind === 'geo') chooseGeo();
    else choosePlace(opt.place);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const n = options.length;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setEditing(true);
        if (n === 0) {
          setOpen(true);
          break;
        }
        if (!open) {
          setOpen(true);
          setActive(results.length ? firstPlace : 0);
        } else setActive((a) => (a + 1) % n);
        break;
      case 'ArrowUp':
        e.preventDefault();
        setEditing(true);
        if (n === 0) {
          setOpen(true);
          break;
        }
        if (!open) {
          setOpen(true);
          setActive(n - 1);
        } else setActive((a) => (a <= 0 ? n - 1 : a - 1));
        break;
      case 'Enter': {
        if (expanded && active >= 0 && options[active]) {
          e.preventDefault();
          choose(options[active]);
          break;
        }
        // Search what is in the field now, not the last render's results (fast typing).
        // Enter takes a place only when the query names it without doubt («Мөрөн»,
        // «Баянзүрх»; PlaceIndex.bestMatch). Otherwise («Хөвсгөл», «Эрдэнэ», «Мөр»,
        // a near miss) the list opens with its first place highlighted: Enter again takes it.
        const value = (e.currentTarget as HTMLInputElement).value.trim();
        if (value && value !== selectedLabel) {
          e.preventDefault();
          const now = searchIndex(index, value);
          const best = index?.bestMatch ? index.bestMatch(value) : now.length === 1 ? now[0] : undefined;
          if (best) choosePlace(best);
          else {
            setQuery(value);
            setEditing(true);
            setOpen(true);
            setActive(now.length > 0 ? 0 : -1);
            if (placesStatus === 'ready') {
              announce(now.length > 0 ? matchesFound(now.length) : `${noMatches(value)} ${noMatchHint(value)}`);
            }
          }
        }
        break;
      }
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
  else if (!editing && state.status === 'pending') {
    note = placesStatus === 'error' ? { text: PLACES_FAILED, tone: 'error' } : { text: PLACES_LOADING, tone: 'meta' };
  }
  else if (!editing && state.status === 'unknown') note = { text: UNKNOWN_PLACE, tone: 'error' };
  else if (!editing && state.status === 'outside') note = { text: OUTSIDE_POINT, tone: 'error' };
  else if (!editing && state.status === 'ok' && state.endpoint.sublabel) {
    note = { text: state.endpoint.sublabel, tone: 'meta' };
  }

  return (
    <div class="field place">
      <div class="field__head">
        <label class="label" for={`${id}-input`}>
          {label}
        </label>
        {labelAction}
      </div>
      <div class="combo">
        <input
          ref={input}
          id={`${id}-input`}
          class="input combo__input"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={listShown}
          aria-controls={listId}
          aria-activedescendant={listShown && active >= 0 ? optionId(active) : undefined}
          aria-describedby={[expanded && info.length > 0 ? infoId : '', note ? noteId : ''].filter(Boolean).join(' ') || undefined}
          aria-invalid={note?.tone === 'error' ? true : undefined}
          autocomplete="off"
          autocapitalize="words"
          spellcheck={false}
          enterKeyHint="search"
          placeholder="Сум, хот, газрын нэр"
          value={editing ? query : state.status === 'pending' ? '' : selectedLabel}
          onFocus={(e) => {
            setEditing(true);
            setQuery(selectedLabel);
            // Select the chosen name so typing replaces it, unless typing has
            // already begun (a busy phone can run this frame late).
            const el = e.currentTarget;
            const at = selectedLabel;
            requestAnimationFrame(() => {
              if (el.value === at && document.activeElement === el) el.select();
            });
            setOpen(true);
          }}
          onBlur={finishEditing}
          onInput={(e) => {
            // Typing after a choice (focus stayed in the field) starts a new search.
            setEditing(true);
            setQuery(e.currentTarget.value);
            setOpen(true);
            setActive(-1);
            if (geo.status === 'error') setGeo({ status: 'idle' });
          }}
          onKeyDown={onKeyDown}
        />
        {/* The popup: the listbox, then the written lines. Pressing anywhere in it keeps focus in the input. */}
        <div class="combo__list" ref={panel} hidden={!expanded} onMouseDown={(e) => e.preventDefault()}>
          <ul id={listId} role="listbox" aria-label={`${label}: санал болгох газрууд`} hidden={options.length === 0}>
            {options.map((opt, i) => (
              <li
                key={opt.kind === 'geo' ? 'geo' : opt.place.id}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                class={`combo__opt${i === active ? ' is-active' : ''}${opt.kind === 'geo' ? ' combo__opt--geo' : ''}`}
                onMouseMove={() => {
                  if (active !== i) setActive(i);
                }}
                onClick={() => choose(opt)}
              >
                {opt.kind === 'geo' ? (
                  <>
                    <span class="combo__name">{MY_POSITION}</span>
                    <span class="combo__sub">Одоогийн байршлаа ашиглах</span>
                  </>
                ) : (
                  <>
                    <span class="combo__name">{opt.place.name}</span>
                    <span class="combo__sub">{subtitle(opt.place)}</span>
                  </>
                )}
              </li>
            ))}
          </ul>
          {info.length > 0 && (
            <p id={infoId} class={`combo__info${noMatch ? ' combo__info--none' : ''}`}>
              {info.map((line, i) => (
                <span key={i} class={i === 0 ? 'combo__info-main' : 'combo__info-sub'}>
                  {line}
                </span>
              ))}
            </p>
          )}
        </div>
      </div>
      <p id={noteId} class={`field__note${note?.tone === 'error' ? ' is-error' : ''}`} hidden={!note}>
        {note?.text ?? ''}
      </p>
    </div>
  );
}
