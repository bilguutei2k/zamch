/**
 * «Хэзээ гарвал дээр вэ?»: the best departures as a short numbered list with
 * a reason each, and an hour grid for the forecast days in three absolute
 * steps (DepartureOption.level). The grid is an ARIA grid with a roving tab
 * stop: arrows move by hour (left, right) and by row (up, down), Enter or
 * Space chooses. A skip link before it leads to the next section, so a
 * screen reader need not pass every hour.
 *
 * Wide: one row of 24 hours per day. Narrow (and on touch screens up to
 * 680 px, where 24 columns would be under 22 px): each day is two rows of 12
 * under one day label, so a cell stays a thumb's width.
 *
 * Choosing a time changes the summary above; the chosen element is kept
 * where it was on screen so nothing moves under the pointer. Nothing in this
 * section changes height when the choice changes.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DepartureOption } from '../../../contracts';
import { LONG_TRIP_S } from '../../../forecast';
import { formatDate, formatDuration } from '../../../lib/format';
import type { ForecastState, RankingState } from '../controller';
import {
  LEVEL_WORDS,
  UNCOVERED_WORD,
  arrivalShort,
  bestCaption,
  departureGrid,
  departureReason,
  describeOption,
  gridDayLabel,
  levelRule,
  optionLevel,
  ratingWord,
  type Level,
} from './logic';
import { whenText } from './when';

interface Props {
  ranking: RankingState;
  forecast: ForecastState;
  departure: number;
  durationS: number;
  now: number;
  onPick: (t: number) => void;
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));

/** Two rows of 12 per day: below 480 px, and on touch screens below 680 px. Mirrors results.css. */
export const SPLIT_QUERY = '(max-width: 479.98px), (pointer: coarse) and (max-width: 679.98px)';

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => {
    try {
      return matchMedia(query).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    let mq: MediaQueryList;
    try {
      mq = matchMedia(query);
    } catch {
      return;
    }
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** The element that scrolls `el` (the column on desktop, else the page). */
function scroller(el: Element): Element {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement ?? document.documentElement;
}

/**
 * Keeps a chosen element at the same place on screen while the plan above it
 * re-renders (the summary and strip change height with the departure).
 */
function useKeepInPlace(): (el: Element | null) => void {
  const anchor = useRef<{ el: Element; top: number; until: number } | null>(null);
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a) return;
    if (!a.el.isConnected || Date.now() > a.until) {
      anchor.current = null;
      return;
    }
    const dy = a.el.getBoundingClientRect().top - a.top;
    if (Math.abs(dy) >= 1) scroller(a.el).scrollBy(0, dy);
  });
  return (el) => {
    if (el) anchor.current = { el, top: el.getBoundingClientRect().top, until: Date.now() + 2000 };
  };
}

/** «Цагийн хүснэгтийг алгасах»: focus the next section's heading (a #hash link would be taken for a route). */
function skipGrid(e: MouseEvent): void {
  e.preventDefault();
  const section = (e.currentTarget as Element).closest('section');
  let next = section?.nextElementSibling ?? null;
  while (next && !next.querySelector('h2')) next = next.nextElementSibling;
  const h = next?.querySelector<HTMLElement>('h2');
  if (!h) return;
  if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
  h.focus();
}

export function Departures({ ranking, forecast, departure, durationS, now, onPick }: Props) {
  const keep = useKeepInPlace();
  const pick = (t: number, el: Element | null) => {
    keep(el);
    onPick(t);
  };
  let body;
  if (forecast.status === 'error') {
    body = <p class="meta">Урьдчилсан мэдээгүй тул гарах цагуудыг харьцуулах боломжгүй.</p>;
  } else if (ranking.status !== 'ok') {
    body = (
      <p class="meta dep__pending">Урьдчилсан мэдээ ирмэгц ойрын өдрүүдийн гарах цаг бүрийг харьцуулна.</p>
    );
  } else {
    body = (
      <DeparturesReady
        options={ranking.options}
        best={ranking.best}
        departure={departure}
        durationS={durationS}
        now={now}
        onPick={pick}
      />
    );
  }
  return (
    <section class="sec dep" aria-labelledby="dep-h">
      <h2 id="dep-h">Хэзээ гарвал дээр вэ?</h2>
      {body}
    </section>
  );
}

type PickFn = (t: number, el: Element | null) => void;

function DeparturesReady({
  options,
  best,
  departure,
  durationS,
  now,
  onPick,
}: {
  options: DepartureOption[];
  best: DepartureOption[];
  departure: number;
  durationS: number;
  now: number;
  onPick: PickFn;
}) {
  const ranks = useMemo(() => new Map(best.map((o, i) => [o.departure, i + 1])), [best]);
  return (
    <>
      {/* The ranking leaves darkness out from this length (forecast/departures.ts). */}
      {durationS > LONG_TRIP_S && (
        <p class="dep__note">
          Зогсолтгүй {formatDuration(durationS)} явах тул аль ч цагт гарсан ч харанхуйд явна. Иймээс харьцуулахдаа
          харанхуйг тооцоогүй. Замдаа хоноглохоор төлөвлөвөл энэ харьцуулалт хамаарахгүй.
        </p>
      )}
      {best.length > 0 ? (
        <>
          <p class="dep__cap" id="best-cap">
            {bestCaption(best)}
          </p>
          <ol class="best" aria-labelledby="best-cap">
            {best.map((o, i) => {
              const isCurrent = o.departure === departure;
              const level = optionLevel(o);
              return (
                <li key={o.departure}>
                  <button
                    type="button"
                    class={`best__btn${isCurrent ? ' is-current' : ''}`}
                    aria-pressed={isCurrent}
                    onClick={(e) => onPick(o.departure, e.currentTarget)}
                  >
                    <span class="best__n num" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span class="best__when">
                      {/* Spaces outside the no-wrap pieces, so a long line can break between them. */}
                      <span class="num">{whenText(o.departure, now)}</span>{' '}
                      <span class="best__arr">· {arrivalShort(o, now)}</span>
                      {level !== null && level > 0 && (
                        <>
                          {' '}
                          <span class="best__arr">· {LEVEL_WORDS[level]}</span>
                        </>
                      )}
                    </span>
                    {/* Always there, shown only when chosen: choosing never reflows the list. */}
                    <span class="best__mark" aria-hidden="true">
                      сонгосон
                    </span>
                    <span class="best__why">{departureReason(o)}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <p class="meta">
          Аялал урт тул аль ч цагт гарсан ч замын сүүлийн хэсгийг урьдчилсан мэдээ хамрахгүй. Иймээс гарах цагуудыг
          харьцуулах боломжгүй.
        </p>
      )}
      <HourGrid
        options={options}
        ranks={ranks}
        departure={departure}
        durationS={durationS}
        now={now}
        onPick={onPick}
      />
    </>
  );
}

type Dir = 'left' | 'right' | 'up' | 'down';

function HourGrid({
  options,
  ranks,
  departure,
  durationS,
  now,
  onPick,
}: {
  options: DepartureOption[];
  ranks: Map<number, number>;
  departure: number;
  durationS: number;
  now: number;
  onPick: PickFn;
}) {
  const days = useMemo(() => departureGrid(options), [options]);
  const split = useMedia(SPLIT_QUERY);

  const flat = useMemo(
    () => days.flatMap((d, r) => d.cells.map((o, c) => ({ o, r, c }))).filter((x) => x.o),
    [days],
  );
  const selected = flat.find((x) => x.o!.departure === departure);
  const [focus, setFocus] = useState<{ r: number; c: number } | null>(null);
  const [hover, setHover] = useState<DepartureOption | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  // A departure chosen anywhere else (the form, the list) replaces whatever the
  // grid was showing, so the line under it never describes an old choice.
  useEffect(() => {
    setHover(null);
    setFocus((f) => (gridRef.current?.contains(document.activeElement) ? f : null));
  }, [departure]);

  if (days.length === 0) return null;

  const firstCell = flat[0];
  const tab = focus ?? (selected ? { r: selected.r, c: selected.c } : firstCell ? { r: firstCell.r, c: firstCell.c } : null);
  const cellAt = (r: number, c: number) => days[r]?.cells[c] ?? null;

  const go = (r: number, c: number) => {
    setFocus({ r, c });
    gridRef.current?.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`)?.focus();
  };

  /**
   * Left and right move by hour, across rows and days. Up and down move to the
   * cell drawn above or below: the same hour of the next day, or, with two rows
   * per day, twelve hours on. Past hours with no option are skipped sideways.
   */
  const move = (r: number, c: number, dir: Dir) => {
    if (dir === 'left' || dir === 'right') {
      const step = dir === 'right' ? 1 : -1;
      for (let i = r * 24 + c + step; i >= 0 && i < days.length * 24; i += step) {
        if (cellAt(Math.floor(i / 24), i % 24)) return go(Math.floor(i / 24), i % 24);
      }
      return;
    }
    const step = dir === 'down' ? 1 : -1;
    if (!split) {
      if (cellAt(r + step, c)) go(r + step, c);
      return;
    }
    const v = r * 2 + (c >= 12 ? 1 : 0) + step;
    const nr = Math.floor(v / 2);
    const nc = (v % 2) * 12 + (c % 12);
    if (v >= 0 && cellAt(nr, nc)) go(nr, nc);
  };

  const onKeyDown = (e: KeyboardEvent, r: number, c: number, o: DepartureOption) => {
    const dir: Dir | null =
      e.key === 'ArrowRight' ? 'right' : e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowDown' ? 'down' : e.key === 'ArrowUp' ? 'up' : null;
    if (dir) {
      e.preventDefault();
      move(r, c, dir);
      return;
    }
    switch (e.key) {
      case 'Home': {
        e.preventDefault();
        const first = days[r].cells.findIndex(Boolean);
        if (first >= 0) go(r, first);
        break;
      }
      case 'End': {
        e.preventDefault();
        let last = -1;
        days[r].cells.forEach((x, i) => {
          if (x) last = i;
        });
        if (last >= 0) go(r, last);
        break;
      }
      case 'Enter':
      case ' ':
        e.preventDefault();
        onPick(o.departure, e.currentTarget as Element);
        break;
      default:
        break;
    }
  };

  const shown = hover ?? (focus ? cellAt(focus.r, focus.c) : null) ?? options.find((o) => o.departure === departure) ?? null;
  const hasUncovered = days.some((d) => d.cells.some((o) => o && !o.covered));

  const cell = (o: DepartureOption | null, r: number, c: number) => {
    if (!o) return <span role="gridcell" key={c} class="hours__cell is-empty" aria-disabled="true" />;
    const level = optionLevel(o);
    const isSel = o.departure === departure;
    const isTab = tab && tab.r === r && tab.c === c;
    const rank = ranks.get(o.departure);
    return (
      <span
        role="gridcell"
        key={c}
        data-cell={`${r}-${c}`}
        tabIndex={isTab ? 0 : -1}
        aria-selected={isSel}
        aria-label={describeOption(o, now, rank)}
        class={`hours__cell${level === null ? ' is-uncovered' : ` lv-${level}`}${isSel ? ' is-selected' : ''}`}
        onClick={(e) => onPick(o.departure, e.currentTarget)}
        onKeyDown={(e) => onKeyDown(e, r, c, o)}
        onFocus={() => setFocus({ r, c })}
        onMouseEnter={() => setHover(o)}
        onMouseLeave={() => setHover(null)}
      >
        {rank !== undefined && <span aria-hidden="true">{rank}</span>}
      </span>
    );
  };

  return (
    <div class="hours">
      <p id="hours-cap" class="hours__cap">
        Цаг бүрээр
      </p>
      <a class="hours__skip" href="#tl-h" onClick={skipGrid}>
        Цагийн хүснэгтийг алгасах
      </a>
      <div
        ref={gridRef}
        role="grid"
        aria-labelledby="hours-cap"
        aria-describedby="hours-legend"
        class="hours__grid"
        onFocusOut={(e) => {
          if (!gridRef.current?.contains(e.relatedTarget as Node | null)) setFocus(null);
        }}
      >
        <div role="row" class="hours__row hours__row--head">
          <span role="columnheader" class="hours__day">
            <span class="vh">Өдөр</span>
          </span>
          {[0, 12].map((from) => (
            <div class="hours__band" key={from}>
              {Array.from({ length: 12 }, (_, i) => {
                const h = from + i;
                return (
                  <span role="columnheader" key={h} class={`hours__h${h % 6 === 0 ? ' is-tick' : ''}`}>
                    {h % 6 === 0 && <span aria-hidden="true">{pad(h)}</span>}
                    <span class="vh">{pad(h)}:00</span>
                  </span>
                );
              })}
            </div>
          ))}
        </div>
        {days.map((d, r) => (
          <div role="row" class="hours__row" key={d.dayStart}>
            <span role="rowheader" class="hours__day">
              <span aria-hidden="true">{gridDayLabel(d.dayStart, now)}</span>
              <span class="vh">{formatDate(d.dayStart + 12 * 3600)}</span>
            </span>
            {[0, 12].map((from) => (
              <div class="hours__band" key={from}>
                <span class="hours__half" aria-hidden="true">
                  {pad(from)}
                </span>
                {d.cells.slice(from, from + 12).map((o, i) => cell(o, r, from + i))}
              </div>
            ))}
          </div>
        ))}
      </div>
      <p class="hours__detail" aria-hidden="true">
        {shown ? (
          <>
            <span class="hours__detail-when num">{whenText(shown.departure, now)}</span> · {ratingWord(shown)}.{' '}
            {arrivalShort(shown, now, true)}. {departureReason(shown)}
          </>
        ) : (
          <>
            Сонгосон цаг: <span class="hours__detail-when num">{whenText(departure, now)}</span>. Хүснэгтэд зөвхөн бүтэн
            цагуудыг харьцуулсан.
          </>
        )}
      </p>
      <div id="hours-legend" class="hours__legend">
        <ul class="hours__keys">
          {([0, 1, 2] as Level[]).map((l) => (
            <li key={l}>
              <span class={`hours__swatch lv-${l}`} aria-hidden="true" />
              {LEVEL_WORDS[l]}
            </li>
          ))}
          {ranks.size > 0 && (
            <li>
              <span class="hours__swatch is-rank" aria-hidden="true">
                1
              </span>
              дээрх жагсаалтын дугаар
            </li>
          )}
          <li>
            <span class="hours__swatch is-selected" aria-hidden="true" />
            сонгосон цаг
          </li>
          {hasUncovered && (
            <li>
              <span class="hours__swatch is-uncovered" aria-hidden="true" />
              {UNCOVERED_WORD}
            </li>
          )}
        </ul>
        <p>{levelRule(durationS)}</p>
      </div>
    </div>
  );
}
