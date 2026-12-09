/**
 * «Хэзээ гарвал дээр вэ?»: the best departures as a short numbered list with
 * a reason each (hours equal on every step of the ranking are one entry,
 * naming the hours they span and sharing its number), and an hour grid for the
 * forecast days in three absolute steps (DepartureOption.level). The grid is
 * an ARIA grid with a roving tab stop: arrows move by hour (left, right) and
 * by row (up, down), Enter or Space chooses. A skip link before it leads to
 * the next section, so a screen reader need not pass every hour.
 *
 * Wide: one row of 24 hours per day under an hour scale. Narrow (and on
 * touch screens up to 680 px, where 24 columns would be under 22 px): each
 * day is two rows of 12, each with its own scale (00 03 06 09, 12 15 18 21),
 * so a cell stays a thumb's width and any hour is on a label or next to one.
 * Hours already past are not drawn; hours the forecast does not reach are
 * dashed; a half day that is wholly one or the other is left out, and on
 * phones so is one with fewer than MIN_HALF_HOURS hours to come (a lone
 * block under blank paper reads as a fault; the line under the grid still
 * names the chosen departure). On phones the grid shows the first two days,
 * and the chosen departure's day; «Бусад өдрүүд» opens the rest. The keys
 * come first, under the caption, so the colours are known before the days.
 *
 * Choosing a time changes the summary above; the chosen element is kept
 * where it was on screen so nothing moves under the pointer. Nothing in this
 * section changes height when the choice changes, except on phones, where a
 * departure chosen on a folded day draws that day's row (below the list, so
 * nothing above the choice moves).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DepartureOption } from '../../../contracts';
import { LONG_TRIP_S, departureEntries } from '../../../forecast';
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
  entryWindows,
  gridDayLabel,
  levelRule,
  optionLevel,
  ratingWord,
  sharedArrival,
  tieReason,
  type GridDay,
  type Level,
} from './logic';
import { keepRanges, whenText } from './when';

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

/** Most hours of one list entry that carry its number in the grid. */
const RANK_MARKS = 3;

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
  // One entry per score: options equal on every step are one choice, never ordered (forecast/departures.ts).
  const entries = useMemo(() => departureEntries(best), [best]);
  // An entry's number marks its hours in the grid while that helps find them: up to RANK_MARKS of them.
  // A longer entry is named by its hours in the list and the grid's colour shows them.
  const ranks = useMemo(
    () =>
      new Map(entries.flatMap((e, i) => (e.length <= RANK_MARKS ? e.map((o) => [o.departure, i + 1] as const) : []))),
    [entries],
  );
  return (
    <>
      {/* The ranking leaves darkness out from this length (forecast/departures.ts). */}
      {durationS > LONG_TRIP_S && (
        <p class="dep__note">
          Зогсолтгүй {formatDuration(durationS)} явах тул аль цагт гарсан ч харанхуйд явна. Иймээс харьцуулахдаа
          харанхуйг тооцоогүй. Замдаа хоноглохоор төлөвлөвөл энэ харьцуулалт хамаарахгүй.
        </p>
      )}
      {entries.length > 0 ? (
        <>
          <p class="dep__cap" id="best-cap">
            {bestCaption(entries.map((e) => e[0]))}
          </p>
          <ol class="best" aria-labelledby="best-cap">
            {entries.map((e, i) => (
              <li key={e[0].departure}>
                <Entry entry={e} n={i + 1} departure={departure} now={now} onPick={onPick} />
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p class="meta">
          Аялал урт тул аль цагт гарсан ч замын сүүлийн хэсгийг урьдчилсан мэдээ хамрахгүй. Иймээс гарах цагуудыг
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

/**
 * One entry of the list. A single departure: its time, arrival and reason.
 * Several equal ones: the hours they span (summed up when they would be a
 * schedule, entryWindows), their arrival when it is the same for all, and
 * what all of them would meet; choosing it takes the earliest, and it shows
 * as chosen while the departure is any of them. The time line wraps at
 * spaces only (keepRanges holds «07:00–10:00» together), so large text never
 * runs under «сонгосон» or past the screen.
 */
function Entry({
  entry,
  n,
  departure,
  now,
  onPick,
}: {
  entry: DepartureOption[];
  n: number;
  departure: number;
  now: number;
  onPick: PickFn;
}) {
  const o = entry[0];
  const isCurrent = entry.some((x) => x.departure === departure);
  const level = optionLevel(o);
  const arrival = sharedArrival(entry, now);
  return (
    <button
      type="button"
      class={`best__btn${isCurrent ? ' is-current' : ''}`}
      aria-pressed={isCurrent}
      onClick={(e) => onPick(o.departure, e.currentTarget)}
    >
      <span class="best__n num" aria-hidden="true">
        {n}
      </span>
      <span class="best__when">
        <span class="best__win">{entry.length === 1 ? whenText(o.departure, now) : keepRanges(entryWindows(entry, now))}</span>
        {arrival && (
          <>
            {' '}
            <span class="best__arr">{arrival}</span>
          </>
        )}
        {level !== null && level > 0 && (
          <>
            {' '}
            <span class="best__arr">{LEVEL_WORDS[level]}</span>
          </>
        )}
      </span>
      {/* Always there, shown only when chosen: choosing never reflows the list. */}
      <span class="best__mark" aria-hidden="true">
        сонгосон
      </span>
      <span class="best__why">{entry.length === 1 ? departureReason(o) : tieReason(entry)}</span>
    </button>
  );
}

type Dir = 'left' | 'right' | 'up' | 'down';

/** What a grid position shows: an option, an hour already past, or an hour past the forecast's reach. */
type Slot = DepartureOption | 'past' | 'beyond';

/** Hours an hour apart, laid out by day; nulls before the first option are past, after the last beyond the forecast. */
function slotsOf(days: GridDay[], options: readonly DepartureOption[]): Slot[][] {
  const first = options[0]?.departure ?? 0;
  return days.map((d) => d.cells.map((o, h) => o ?? (d.dayStart + h * 3600 < first ? 'past' : 'beyond')));
}

/** With two rows per day, a half day with fewer hours still to come than this is left out. */
const MIN_HALF_HOURS = 3;

/** With two rows per day, the days drawn before «Бусад өдрүүд» (the chosen departure's day is drawn too). */
const OPEN_DAYS = 2;

/**
 * A half day drawn only when it holds a covered option or the chosen
 * departure; with two rows per day (`split`), also only when at least
 * MIN_HALF_HOURS of its hours are still to come.
 */
function halfShown(slots: Slot[], half: number, departure: number, split: boolean): boolean {
  const part = slots.slice(half * 12, half * 12 + 12);
  if (split && part.filter((x) => x !== 'past').length < MIN_HALF_HOURS) return false;
  return part.some((x) => typeof x !== 'string' && (x.covered || x.departure === departure));
}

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
  const slots = useMemo(() => slotsOf(days, options), [days, options]);
  const split = useMedia(SPLIT_QUERY);
  const halves = useMemo(
    () => slots.map((row) => [halfShown(row, 0, departure, split), halfShown(row, 1, departure, split)]),
    [slots, departure, split],
  );
  const [allDays, setAllDays] = useState(false);
  const keep = useKeepInPlace();

  // With two rows per day, the days after the first OPEN_DAYS drawn wait behind «Бусад өдрүүд», except the chosen one's.
  const folded = useMemo(() => {
    if (!split) return [];
    const chosenRow = slots.findIndex((row) => row.some((x) => typeof x !== 'string' && x.departure === departure));
    const drawn = halves.flatMap((h, r) => (h[0] || h[1] ? [r] : []));
    return drawn.slice(OPEN_DAYS).filter((r) => r !== chosenRow);
  }, [split, slots, halves, departure]);
  /** The halves drawn now: halves, less the days folded away. */
  const vis = useMemo(
    () => (allDays || folded.length === 0 ? halves : halves.map((h, r) => (folded.includes(r) ? [false, false] : h))),
    [halves, folded, allDays],
  );

  /** The option drawn at a position, or null (past, beyond the forecast, or in a half day left out). */
  const cellAt = (r: number, c: number): DepartureOption | null => {
    const x = slots[r]?.[c];
    if (x === undefined || typeof x === 'string') return null;
    return vis[r][c < 12 ? 0 : 1] ? x : null;
  };

  const flat = useMemo(
    () =>
      slots.flatMap((row, r) =>
        row.flatMap((x, c) => (typeof x !== 'string' && vis[r][c < 12 ? 0 : 1] ? [{ o: x, r, c }] : [])),
      ),
    [slots, vis],
  );
  const selected = flat.find((x) => x.o.departure === departure);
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

  const go = (r: number, c: number) => {
    setFocus({ r, c });
    gridRef.current?.querySelector<HTMLElement>(`[data-cell="${r}-${c}"]`)?.focus();
  };

  /**
   * Left and right move by hour, across rows and days, past the hours that
   * are not drawn. Up and down move to the cell drawn above or below: the
   * same hour of the next day, or, with two rows per day, twelve hours on
   * (over a half day left out).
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
    // The rows as drawn: days, or with two rows per day the half days shown.
    const rows = split
      ? vis.flatMap((h, rr) => [0, 1].filter((k) => h[k]).map((k) => ({ r: rr, half: k })))
      : days.flatMap((_, rr) => (vis[rr][0] || vis[rr][1] ? [{ r: rr, half: -1 }] : []));
    const at = rows.findIndex((x) => x.r === r && (x.half < 0 || x.half === (c < 12 ? 0 : 1)));
    const next = rows[at + step];
    if (at < 0 || !next) return;
    const nc = next.half < 0 ? c : next.half * 12 + (c % 12);
    if (cellAt(next.r, nc)) go(next.r, nc);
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
        const first = flat.find((x) => x.r === r);
        if (first) go(r, first.c);
        break;
      }
      case 'End': {
        e.preventDefault();
        const inRow = flat.filter((x) => x.r === r);
        if (inRow.length > 0) go(r, inRow[inRow.length - 1].c);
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
  // Over every day the grid can show, so the keys stay put when «Бусад өдрүүд» opens.
  const hasUncovered = slots.some((row, r) =>
    row.some((x, c) => halves[r][c < 12 ? 0 : 1] && (x === 'beyond' || (typeof x !== 'string' && !x.covered))),
  );

  const cell = (x: Slot, r: number, c: number) => {
    // Past hours take their place but draw nothing; hours the forecast does not reach are dashed. Neither is a choice.
    if (typeof x === 'string') return <span key={c} class={`hours__cell is-${x}`} aria-hidden="true" />;
    const o = x;
    const level = optionLevel(o);
    const isSel = o.departure === departure;
    const isTab = tab && tab.r === r && tab.c === c;
    const rank = ranks.get(o.departure);
    return (
      <span
        role="gridcell"
        key={c}
        data-cell={`${r}-${c}`}
        aria-colindex={c + 2}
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

  const keys = (
    <ul id="hours-keys" class="hours__keys">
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
  );

  return (
    <div class="hours">
      <p id="hours-cap" class="hours__cap">
        Цаг бүрээр
      </p>
      <a class="hours__skip" href="#tl-h" onClick={skipGrid}>
        Цагийн хүснэгтийг алгасах
      </a>
      {keys}
      <div
        ref={gridRef}
        id="hours-grid"
        role="grid"
        aria-labelledby="hours-cap"
        aria-describedby="hours-rule"
        aria-colcount={25}
        class="hours__grid"
        onFocusOut={(e) => {
          if (!gridRef.current?.contains(e.relatedTarget as Node | null)) setFocus(null);
        }}
      >
        {/* The scale of the wide grid, every 3 hours; with two rows per day each row has its own (below). */}
        <div role="row" class="hours__row hours__row--head">
          <span role="columnheader" aria-colindex={1} class="hours__day">
            <span class="vh">Өдөр</span>
          </span>
          {[0, 12].map((from) => (
            <div class="hours__band" key={from}>
              {Array.from({ length: 12 }, (_, i) => {
                const h = from + i;
                return (
                  <span role="columnheader" aria-colindex={h + 2} key={h} class={`hours__h${h % 3 === 0 ? ' is-tick' : ''}`}>
                    {h % 3 === 0 && <span aria-hidden="true">{pad(h)}</span>}
                    <span class="vh">{pad(h)}:00</span>
                  </span>
                );
              })}
            </div>
          ))}
        </div>
        {days.map(
          (d, r) =>
            (vis[r][0] || vis[r][1]) && (
              <div role="row" class="hours__row" key={d.dayStart}>
                <span role="rowheader" aria-colindex={1} class="hours__day">
                  <span aria-hidden="true">{gridDayLabel(d.dayStart, now)}</span>
                  <span class="vh">{formatDate(d.dayStart + 12 * 3600)}</span>
                </span>
                {[0, 1].map((half) => (
                  <div class={`hours__band${vis[r][half] ? '' : ' is-gone'}`} key={half}>
                    {vis[r][half] && (
                      <>
                        {[0, 3, 6, 9].map((k) => {
                          // Over hours that are all past the scale keeps its place but shows nothing.
                          const gone = slots[r].slice(half * 12 + k, half * 12 + k + 3).every((x) => x === 'past');
                          return (
                            <span class={`hours__tick${gone ? ' is-gone' : ''}`} aria-hidden="true" key={`t${k}`}>
                              {pad(half * 12 + k)}
                            </span>
                          );
                        })}
                        {slots[r].slice(half * 12, half * 12 + 12).map((x, i) => cell(x, r, half * 12 + i))}
                      </>
                    )}
                  </div>
                ))}
              </div>
            ),
        )}
      </div>
      {folded.length > 0 && (
        <button
          type="button"
          class="btn btn--line btn--small hours__more"
          aria-expanded={allDays}
          aria-controls="hours-grid"
          onClick={(e) => {
            // Folding takes rows from above the button: keep it under the finger.
            if (allDays) keep(e.currentTarget);
            setAllDays(!allDays);
          }}
        >
          {allDays ? 'Бусад өдрүүдийг хураах' : `Бусад өдрүүд (${folded.length})`}
        </button>
      )}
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
      <p id="hours-rule" class="hours__rule">
        {levelRule(durationS)}
      </p>
    </div>
  );
}
