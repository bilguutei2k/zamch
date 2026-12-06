/**
 * «Хэзээ гарвал дээр вэ»: the best departures as buttons with a reason, and
 * an hour grid (rows = days, columns = hours) shaded by score. The grid is an
 * ARIA grid with a roving tab stop: arrows move, Enter or Space chooses.
 */

import { useMemo, useRef, useState } from 'preact/hooks';
import type { DepartureOption } from '../../../contracts';
import { formatDay, formatTime, formatWhen } from '../../../lib/format';
import { localParts } from '../../../lib/time';
import type { ForecastState, RankingState } from '../controller';
import { departureGrid, departureReason, scoreLevels } from './logic';

interface Props {
  ranking: RankingState;
  forecast: ForecastState;
  departure: number;
  now: number;
  onPick: (t: number) => void;
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));

function describe(o: DepartureOption, now: number): string {
  return `${formatWhen(o.departure, now)} гарвал хүрэх ${formatTime(o.arrival)}. ${departureReason(o)}`;
}

export function Departures({ ranking, forecast, departure, now, onPick }: Props) {
  let body;
  if (forecast.status === 'error') {
    body = <p class="meta">Урьдчилсан мэдээгүй тул гарах цагуудыг харьцуулах боломжгүй.</p>;
  } else if (ranking.status !== 'ok') {
    body = (
      <p class="meta dep__pending">
        Урьдчилсан мэдээ ирмэгц ойрын өдрүүдийн гарах цаг бүрийг харьцуулна.
      </p>
    );
  } else {
    body = <DeparturesReady options={ranking.options} best={ranking.best} departure={departure} now={now} onPick={onPick} />;
  }
  return (
    <section class="sec dep" aria-labelledby="dep-h">
      <h2 id="dep-h">Хэзээ гарвал дээр вэ</h2>
      {body}
    </section>
  );
}

function DeparturesReady({
  options,
  best,
  departure,
  now,
  onPick,
}: {
  options: DepartureOption[];
  best: DepartureOption[];
  departure: number;
  now: number;
  onPick: (t: number) => void;
}) {
  return (
    <>
      {best.length > 0 ? (
        <ul class="best">
          {best.map((o) => {
            const current = o.departure === departure;
            return (
              <li key={o.departure}>
                <button
                  type="button"
                  class={`best__btn${current ? ' is-current' : ''}`}
                  aria-pressed={current}
                  onClick={() => onPick(o.departure)}
                >
                  <span class="best__when">
                    {formatWhen(o.departure, now)}
                    <span class="best__arr"> · хүрэх {formatTime(o.arrival)}</span>
                  </span>
                  <span class="best__why">{departureReason(o)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p class="meta">
          Урьдчилсан мэдээний хугацаанд бүтэн багтах гарах цаг алга. Аялал урт тул замын сүүл хэсгийн цаг агаар
          тодорхойгүй.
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
  onPick: (t: number) => void;
}) {
  const days = useMemo(() => departureGrid(options), [options]);
  const levels = useMemo(() => scoreLevels(options), [options]);
  const bestSet = useMemo(() => {
    let best: number | null = null;
    for (const o of options) if (o.covered && (best === null || o.score < best)) best = o.score;
    return best;
  }, [options]);

  const flat = useMemo(() => days.flatMap((d, r) => d.cells.map((o, c) => ({ o, r, c }))).filter((x) => x.o), [days]);
  const initial = flat.find((x) => x.o!.departure === departure) ?? flat[0];
  const [focus, setFocus] = useState<{ r: number; c: number } | null>(null);
  const [hover, setHover] = useState<DepartureOption | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const tab = focus ?? (initial ? { r: initial.r, c: initial.c } : null);

  const cellAt = (r: number, c: number) => days[r]?.cells[c] ?? null;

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
        onPick(o.departure);
        break;
      default:
        break;
    }
  };

  const shown =
    hover ??
    (focus ? cellAt(focus.r, focus.c) : null) ??
    options.find((o) => o.departure === departure) ??
    null;

  return (
    <div class="hours">
      <p id="hours-cap" class="hours__cap">
        Цаг бүрээр
      </p>
      <div class="hours__scroll">
        <div ref={gridRef} role="grid" aria-labelledby="hours-cap" aria-describedby="hours-legend" class="hours__grid">
          <div role="row" class="hours__row hours__row--head">
            <span role="columnheader" class="hours__day">
              <span class="vh">Өдөр</span>
            </span>
            {Array.from({ length: 24 }, (_, h) => (
              <span role="columnheader" key={h} class="hours__h">
                <span aria-hidden="true">{h % 3 === 0 ? pad(h) : ''}</span>
                <span class="vh">{pad(h)}:00</span>
              </span>
            ))}
          </div>
          {days.map((d, r) => (
            <div role="row" class="hours__row" key={d.dayStart}>
              <span role="rowheader" class="hours__day">
                {formatDay(d.dayStart + 12 * 3600, now)}
              </span>
              {d.cells.map((o, c) => {
                if (!o) return <span role="gridcell" key={c} class="hours__cell is-empty" aria-disabled="true" />;
                const level = levels.get(o.departure);
                const selected = o.departure === departure;
                const isTab = tab && tab.r === r && tab.c === c;
                const isBest = bestSet !== null && o.covered && o.score === bestSet;
                return (
                  <span
                    role="gridcell"
                    key={c}
                    data-cell={`${r}-${c}`}
                    tabIndex={isTab ? 0 : -1}
                    aria-selected={selected}
                    aria-label={describe(o, now)}
                    class={`hours__cell${o.covered ? ` lv-${level ?? 0}` : ' is-uncovered'}${selected ? ' is-selected' : ''}${isBest ? ' is-best' : ''}`}
                    onClick={() => onPick(o.departure)}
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
      </div>
      <p class="hours__detail" aria-hidden="true">
        {shown ? (
          <>
            <span class="hours__detail-when">
              {formatDay(shown.departure, now)} {pad(localParts(shown.departure).hour)}:00
            </span>{' '}
            гарвал хүрэх {formatTime(shown.arrival)}. {departureReason(shown)}
          </>
        ) : (
          ' '
        )}
      </p>
      <div id="hours-legend" class="hours__legend">
        <span class="hours__scale">
          <span>тохиромжтой</span>
          <span class="hours__swatches" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((l) => (
              <span key={l} class={`hours__swatch lv-${l}`} />
            ))}
          </span>
          <span>тохиромжгүй</span>
        </span>
        <span>Нүдний өнгө тод байх тусам тухайн цагт гарахад тохиромжгүй. Цэгтэй нүд нь хамгийн тохиромжтой цаг.</span>
        {options.some((o) => !o.covered) && (
          <span class="hours__unc">
            <span class="hours__swatch is-uncovered" aria-hidden="true" /> Тасархай хүрээтэй нүдэд аяллын зарим хэсэг
            урьдчилсан мэдээнээс хэтэрнэ.
          </span>
        )}
      </div>
    </div>
  );
}
