/**
 * «Хэзээ гарвал дээр вэ?»: the best departures as a short ranked list with a
 * reason each, and an hour grid (rows = days, 24 columns = hours) in three
 * steps. The grid is an ARIA grid with a roving tab stop: arrows move, Enter
 * or Space chooses. The departure time field in the form is the equivalent
 * control for anyone who cannot hit an 11 px cell.
 *
 * Choosing a time changes the summary above; the chosen element is kept
 * where it was on screen so nothing moves under the pointer.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { DepartureOption } from '../../../contracts';
import { LONG_TRIP_S } from '../../../forecast';
import { formatDate, formatDuration } from '../../../lib/format';
import type { ForecastState, RankingState } from '../controller';
import {
  BEST_WORD,
  LEVEL_WORDS,
  UNCOVERED_WORD,
  arrivalShort,
  bestScore,
  departureGrid,
  departureReason,
  describeOption,
  gridDayLabel,
  ratingWord,
  scoreLevels,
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
  const current = options.find((o) => o.departure === departure) ?? null;
  const currentInBest = best.some((o) => o.departure === departure);
  return (
    <>
      {/* The ranking leaves darkness out of the score from this length (forecast/departures.ts). */}
      {durationS > LONG_TRIP_S && (
        <p class="dep__note">
          Зогсолтгүй {formatDuration(durationS)} явах тул аль ч цагт гарсан ч харанхуйд явна. Иймээс харьцуулахдаа
          харанхуйг тооцоогүй. Замдаа хоноглохоор төлөвлөвөл энэ харьцуулалт хамаарахгүй.
        </p>
      )}
      {best.length > 0 ? (
        <>
          <p class="dep__cap" id="best-cap">
            {best.length === 1
              ? 'Ойрын өдрүүдэд гарахад хамгийн тохиромжтой цаг:'
              : `Ойрын өдрүүдэд гарахад хамгийн тохиромжтой ${best.length} хувилбар, сайнаас нь эхлээд:`}
          </p>
          <ol class="best" aria-labelledby="best-cap">
            {best.map((o, i) => {
              const isCurrent = o.departure === departure;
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
                    <span class="best__body">
                      <span class="best__when">
                        {/* Spaces outside the no-wrap pieces, so a long line can break between them. */}
                        <span class="num">{whenText(o.departure, now)}</span>{' '}
                        <span class="best__arr">· {arrivalShort(o, now)}</span>
                        {isCurrent && (
                          <>
                            {' '}
                            <span class="best__mark">· сонгосон</span>
                          </>
                        )}
                      </span>
                      <span class="best__why">{departureReason(o)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {current && !currentInBest && (
            <p class="best__current">
              <span class="best__current-h">Одоо сонгосон: </span>
              <span class="num">{whenText(current.departure, now)}</span> · {arrivalShort(current, now)}.{' '}
              {departureReason(current)}
            </p>
          )}
        </>
      ) : (
        <p class="meta">
          Аялал урт тул аль ч цагт гарсан ч замын сүүлийн хэсгийг урьдчилсан мэдээ хамрахгүй. Иймээс гарах цагуудыг
          харьцуулах боломжгүй.
        </p>
      )}
      <HourGrid options={options} departure={departure} now={now} onPick={onPick} />
    </>
  );
}

function HourGrid({
  options,
  departure,
  now,
  onPick,
}: {
  options: DepartureOption[];
  departure: number;
  now: number;
  onPick: PickFn;
}) {
  const days = useMemo(() => departureGrid(options), [options]);
  const levels = useMemo(() => scoreLevels(options), [options]);
  const best = useMemo(() => bestScore(options), [options]);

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
  const rating = (o: DepartureOption) => ratingWord(o, levels.get(o.departure), best);

  const move = (r: number, c: number, dr: number, dc: number) => {
    let nr = r;
    let nc = c;
    for (let i = 0; i < 24 * days.length; i++) {
      nc += dc;
      nr += dr;
      if (dc !== 0) {
        if (nc > 23) {
          nc = 0;
          nr++;
        } else if (nc < 0) {
          nc = 23;
          nr--;
        }
      }
      if (nr < 0 || nr >= days.length) return;
      if (cellAt(nr, nc)) {
        setFocus({ r: nr, c: nc });
        gridRef.current?.querySelector<HTMLElement>(`[data-cell="${nr}-${nc}"]`)?.focus();
        return;
      }
      if (dr !== 0) return;
    }
  };

  const onKeyDown = (e: KeyboardEvent, r: number, c: number, o: DepartureOption) => {
    switch (e.key) {
      case 'ArrowRight':
        e.preventDefault();
        move(r, c, 0, 1);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        move(r, c, 0, -1);
        break;
      case 'ArrowDown':
        e.preventDefault();
        move(r, c, 1, 0);
        break;
      case 'ArrowUp':
        e.preventDefault();
        move(r, c, -1, 0);
        break;
      case 'Home': {
        e.preventDefault();
        const first = days[r].cells.findIndex(Boolean);
        if (first >= 0) move(r, first - 1, 0, 1);
        break;
      }
      case 'End': {
        e.preventDefault();
        let last = -1;
        days[r].cells.forEach((x, i) => {
          if (x) last = i;
        });
        if (last >= 0) move(r, last + 1, 0, -1);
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

  return (
    <div class="hours">
      <p id="hours-cap" class="hours__cap">
        Цаг бүрээр
      </p>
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
          {Array.from({ length: 24 }, (_, h) => (
            <span role="columnheader" key={h} class={`hours__h${h % 6 === 0 ? ' is-tick' : ''}`}>
              {h % 6 === 0 && <span aria-hidden="true">{pad(h)}</span>}
              <span class="vh">{pad(h)}:00</span>
            </span>
          ))}
        </div>
        {days.map((d, r) => (
          <div role="row" class="hours__row" key={d.dayStart}>
            <span role="rowheader" class="hours__day">
              <span aria-hidden="true">{gridDayLabel(d.dayStart, now)}</span>
              <span class="vh">{formatDate(d.dayStart + 12 * 3600)}</span>
            </span>
            {d.cells.map((o, c) => {
              if (!o) return <span role="gridcell" key={c} class="hours__cell is-empty" aria-disabled="true" />;
              const level = levels.get(o.departure);
              const isSel = o.departure === departure;
              const isTab = tab && tab.r === r && tab.c === c;
              const isBest = best !== null && o.covered && o.score === best;
              return (
                <span
                  role="gridcell"
                  key={c}
                  data-cell={`${r}-${c}`}
                  tabIndex={isTab ? 0 : -1}
                  aria-selected={isSel}
                  aria-label={describeOption(o, rating(o), now)}
                  class={`hours__cell${o.covered ? ` lv-${level ?? 0}` : ' is-uncovered'}${isSel ? ' is-selected' : ''}${isBest ? ' is-best' : ''}`}
                  onClick={(e) => onPick(o.departure, e.currentTarget)}
                  onKeyDown={(e) => onKeyDown(e, r, c, o)}
                  onFocus={() => setFocus({ r, c })}
                  onMouseEnter={() => setHover(o)}
                  onMouseLeave={() => setHover(null)}
                />
              );
            })}
          </div>
        ))}
      </div>
      <p class="hours__detail" aria-hidden="true">
        {shown ? (
          <>
            <span class="hours__detail-when num">{whenText(shown.departure, now)}</span> · {rating(shown)}.{' '}
            {shown.departure === departure ? 'Одоо сонгосон. ' : ''}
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
          <li>
            <span class="hours__swatch lv-0 is-best" aria-hidden="true" />
            {BEST_WORD}
          </li>
          {hasUncovered && (
            <li>
              <span class="hours__swatch is-uncovered" aria-hidden="true" />
              {UNCOVERED_WORD}
            </li>
          )}
        </ul>
        <p>
          Тухайн цагт гарвал замд таарах хэт хүйтэн, салхи, цас, харанхуйг ойрын өдрүүдийн бусад цагтай харьцуулсан
          үнэлгээ.
        </p>
      </div>
    </div>
  );
}
