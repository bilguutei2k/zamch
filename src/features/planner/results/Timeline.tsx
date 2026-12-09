/**
 * «Замын явц»: the trip ends, aimag centres, towns and passes with their ETA,
 * the temperature there at that moment and the whole weather line where it
 * changes; where darkness, a weather stretch, the forecast or the fuel
 * changes; villages and fuel on the open road as short lines, each with its
 * own time and kilometre. Built from timelineRows().
 *
 * Facts are inline blocks, so a line breaks only between whole facts; a «·»
 * is joined to the fact before it by a no-break space, so it ends a line and
 * never starts one.
 */

import { Fragment, type ComponentChildren } from 'preact';
import type { Place, TimelineStop } from '../../../contracts';
import {
  NBSP,
  edgePeak,
  formatElevation,
  formatKm,
  formatKmRange,
  formatTemp,
  formatTime,
  hazardEdge,
  hazardTone,
  placeSubtitle,
} from '../../../lib/format';
import { HazardChip } from '../../../ui/HazardChip';
import type { ForecastState } from '../controller';
import {
  brandNames,
  conditionsFacts,
  fuelCount,
  kmSpan,
  rowRange,
  stationName,
  stretchLength,
  type Coverage,
  type FuelGroup,
  type TimelineRow,
} from './logic';
import { linkAttrs, useLinkGroup, useLinked, useRevealNearest } from './link';
import { Swatch } from './marks';
import { dayHeading, dayName } from './when';

interface Props {
  rows: TimelineRow[];
  forecast: ForecastState['status'];
  coverage: Coverage;
  /** Nonstop driving long enough that rest stops will make every time later (REST_NOTE_S). */
  longTrip: boolean;
  now: number;
}

/** At most this many brands on a timeline line; the Шатахуун section lists them all. */
const TIMELINE_BRANDS = 2;

/** A short second line: where the place is, without repeating its name. */
function placeLine(p: Place): string {
  if (p.kind === 'capital') return 'Нийслэл';
  if (p.kind === 'aimag' && p.aimag) return `${p.aimag} аймгийн төв`;
  if (p.aimag === 'Улаанбаатар') return p.soum && p.soum !== p.name ? `${p.soum} дүүрэг, Улаанбаатар` : 'Улаанбаатар';
  if (p.kind === 'town' || p.kind === 'village') {
    if (!p.aimag) return '';
    return p.soum && p.soum !== p.name ? `${p.soum} сум, ${p.aimag} аймаг` : `${p.aimag} аймаг`;
  }
  if (p.kind === 'pass') {
    const parts: string[] = [];
    if (typeof p.ele === 'number') parts.push(formatElevation(p.ele));
    if (p.aimag) parts.push(`${p.aimag} аймаг`);
    return parts.join(', ');
  }
  return placeSubtitle(p);
}

function stopSub(stop: TimelineStop): string {
  if (stop.place) {
    const line = placeLine(stop.place);
    if (line) return line;
  }
  if (stop.kind === 'start') return 'Гарах цэг';
  if (stop.kind === 'end') return 'Хүрэх цэг';
  return '';
}

/** Closes a fact that another follows in a «·» list: the dot stays on the fact's line. */
const DOT = `${NBSP}·`;

/**
 * Facts as unbreakable pieces with a break opportunity between them. Every
 * fact before the last ends with its separator: « ·» with `dot`, else «,»;
 * the last one with `end`, when something follows the list on the line.
 */
function Facts({
  parts,
  dot = false,
  cls = '',
  end = '',
}: {
  parts: readonly ComponentChildren[];
  dot?: boolean;
  cls?: string;
  end?: string;
}) {
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span class={`tl__fact${cls ? ` ${cls}` : ''}`}>
            {p}
            {i < parts.length - 1 ? (dot ? DOT : ',') : end}
          </span>
        </Fragment>
      ))}
    </>
  );
}

const subParts = (sub: string) => sub.split(', ');

/**
 * «3 ШТС · Петровис, Шунхлай», «4 ШТС, Хонгор орчим · …» (the place unless
 * the line already names it), one fact per brand so a line breaks between
 * them. No mark: «ШТС» says what it is, and the map's open square would read
 * as a checkbox in running text.
 */
function FuelBit({ g, named, end = '' }: { g: FuelGroup; named: boolean; end?: string }) {
  const { names, more } = brandNames(
    g.stations.map((s) => stationName(s.item)),
    TIMELINE_BRANDS,
  );
  const head = named && g.label ? `${fuelCount(g.stations.length)}, ${g.label}` : fuelCount(g.stations.length);
  const brands = names.map((n, i) => {
    const lastOne = i === names.length - 1;
    return `${n}${lastOne ? `${more ? ' гэх мэт' : ''}${end}` : ','}`;
  });
  return (
    <span class="tl__fuel">
      <span class="tl__fact">
        {head}
        {brands.length > 0 ? DOT : end}
      </span>
      {brands.map((b, i) => (
        <Fragment key={i}>
          {' '}
          <span class="tl__fact">{b}</span>
        </Fragment>
      ))}
    </span>
  );
}

/** «Борнуур, Баянгол», «Борнуур, Баянгол болон өөр 3 суурин». */
function villageNames(villages: readonly TimelineStop[]): string[] {
  const names = villages.map((v) => v.label);
  if (names.length <= 3) return names;
  return [...names.slice(0, 2), `болон өөр ${names.length - 2}${NBSP}суурин`];
}

function Time({ t }: { t: number }) {
  return <span class="tl__time num">{formatTime(t)}</span>;
}

function StopRow({ row }: { row: Extract<TimelineRow, { type: 'stop' }> }) {
  const s = row.stop;
  const sub = stopSub(s);
  const c = row.wx ? s.conditions : undefined;
  const major = s.kind === 'start' || s.kind === 'end' || s.place?.kind === 'capital' || s.place?.kind === 'aimag';
  // With the temperature alone, the fuel shares its line.
  const fuelInline = row.fuel && row.wx !== 'full';
  return (
    <li class={`tl__row tl__row--${s.kind}${major ? ' tl__row--major' : ''}`} data-stop {...linkAttrs(rowRange(row))}>
      <Time t={s.eta} />
      <span class="tl__mark" aria-hidden="true" />
      <div class="tl__body">
        <p class="tl__name">
          <span class="tl__what">
            <span class="tl__label">{s.label}</span>
            {sub && (
              <>
                {' '}
                <Facts parts={subParts(sub)} cls="tl__sub" />
              </>
            )}
          </span>
          <span class="tl__km num">{formatKm(s.distM)}</span>
        </p>
        {(c || fuelInline) && (
          <p class="tl__wx">
            {/* «−21° · 7 ШТС · Петровис»: the dot keeps the two numbers apart. */}
            {c && (
              <span class="tl__temp num">
                {formatTemp(c.temp)}
                {fuelInline && <span class="tl__sep">{DOT}</span>}
              </span>
            )}
            {c && row.wx === 'full' && (
              <>
                {' '}
                <Facts parts={conditionsFacts(c)} dot />
              </>
            )}
            {fuelInline && (
              <>
                {c && ' '}
                <FuelBit g={row.fuel!} named={false} />
              </>
            )}
          </p>
        )}
        {row.active.length > 0 && (
          <p class="tl__chips">
            {row.active.map((h) => (
              <HazardChip key={h.kind} kind={h.kind} severe={h.severe} />
            ))}
          </p>
        )}
        {row.fuel && !fuelInline && (
          <p class="tl__more">
            <FuelBit g={row.fuel} named={false} />
          </p>
        )}
        {row.note && <p class="tl__note">{row.note}</p>}
      </div>
    </li>
  );
}

function FoldRow({ row }: { row: Extract<TimelineRow, { type: 'fold' }> }) {
  const km = kmSpan(row.fromM, row.toM).text;
  const own = new Set(row.villages.map((v) => v.label));
  const names = villageNames(row.villages);
  // A range is stacked in the narrow time column: the dash ends the first line, never starts the second.
  return (
    <li class="tl__row tl__row--fold" {...linkAttrs(rowRange(row))}>
      <span class="tl__time num">
        {row.endTime !== null ? (
          <>
            <span class="tl__from">{formatTime(row.time)}–</span>
            <span class="tl__until">{formatTime(row.endTime)}</span>
          </>
        ) : (
          formatTime(row.time)
        )}
      </span>
      <span class="tl__mark" aria-hidden="true" />
      <p class="tl__name">
        <span class="tl__what">
          {/* «Борнуур · 2 ШТС · Петровис»; two groups of stations: «…, Петровис; 1 ШТС, Хонгор орчим». */}
          {names.length > 0 && <Facts parts={names} end={row.fuel.length > 0 ? DOT : ''} />}
          {row.fuel.map((g, i) => (
            <Fragment key={g.key}>
              {(i > 0 || names.length > 0) && ' '}
              <FuelBit g={g} named={!(g.label && own.has(g.label))} end={i < row.fuel.length - 1 ? ';' : ''} />
            </Fragment>
          ))}
        </span>
        <span class="tl__km num">{km}</span>
      </p>
    </li>
  );
}

/** A one-line row: what changes here, and where. */
function EventRow({ row, cls, km, children }: { row: TimelineRow; cls: string; km: string; children: ComponentChildren }) {
  return (
    <li class={`tl__row tl__row--event ${cls}`} {...linkAttrs(rowRange(row))}>
      <Time t={(row as { time: number }).time} />
      <span class="tl__mark" aria-hidden="true" />
      <p class="tl__name">
        <span class="tl__what">{children}</span>
        <span class="tl__km num">{km}</span>
      </p>
    </li>
  );
}

function Row({ row, now }: { row: TimelineRow; now: number }) {
  switch (row.type) {
    case 'day': {
      const name = dayName(row.time, now);
      const rest = dayHeading(row.time, now).slice(name.length);
      return (
        <li class="tl__day">
          {name}
          {rest && <span class="tl__day-date">{rest}</span>}
        </li>
      );
    }
    case 'event':
      return (
        <EventRow row={row} cls="tl__row--dark" km={formatKm(row.distM)}>
          {row.kind === 'dusk' ? 'Харанхуй болно' : 'Үүр цайна'}
        </EventRow>
      );
    case 'hazard': {
      // Each kind with its own verb («Салхи ширүүснэ», «Цас орохоо болино»); the colour of its strip lane as the mark.
      // A start gives the peak in words that do not repeat the verb: «Салхи ширүүснэ, 24 м/с хүртэл».
      const s = row.span;
      const parts: ComponentChildren[] = [
        <>
          <Swatch tone={hazardTone(s.kind, s.severe)} />
          {hazardEdge(s.kind, s.severe, row.edge)}
        </>,
      ];
      const peak = row.edge === 'start' ? edgePeak(s.kind, s.peak) : '';
      if (peak) parts.push(peak);
      return (
        <EventRow row={row} cls="tl__row--hazard" km={formatKm(row.distM)}>
          <Facts parts={parts} />
        </EventRow>
      );
    }
    case 'coverage':
      return (
        <EventRow row={row} cls="tl__row--coverage" km={formatKm(row.distM)}>
          {row.edge === 'end' ? 'Эндээс цааш урьдчилсан мэдээ хамрахгүй' : 'Урьдчилсан мэдээ эндээс хамарна'}
        </EventRow>
      );
    case 'gap':
      return (
        <EventRow row={row} cls="tl__row--gap" km={formatKmRange(row.fromM, row.toM)}>
          Дараагийн {stretchLength(row.fromM, row.toM)}-т ШТС байхгүй
        </EventRow>
      );
    case 'fold':
      return <FoldRow row={row} />;
    case 'stop':
      return <StopRow row={row} />;
  }
}

export function Timeline({ rows, forecast, coverage, longTrip, now }: Props) {
  const linked = useLinked();
  const group = useLinkGroup<HTMLOListElement>(linked);
  useRevealNearest(group.ref, linked);

  let note: string | null = null;
  if (forecast === 'loading' || forecast === 'idle') note = 'Газар бүрийн цаг агаарыг урьдчилсан мэдээ ирмэгц нэмнэ.';
  else if (forecast === 'error') note = 'Урьдчилсан мэдээ татагдаагүй тул газар бүрийн цаг агаарыг харуулахгүй.';
  else if (coverage.state === 'none') note = 'Энэ аяллыг урьдчилсан мэдээ хамрахгүй тул газар бүрийн цаг агаарыг харуулахгүй.';
  return (
    <section class="sec tl-sec" aria-labelledby="tl-h">
      <h2 id="tl-h">Замын явц</h2>
      {longTrip && (
        <p class="tl__long">
          Цагийг зогсолтгүй явахаар тооцсон. Ийм урт замд амрах, хоноглох зогсолт хэрэгтэй тул газар бүрт үүнээс хожуу
          хүрнэ.
        </p>
      )}
      <p class="meta tl__intro">
        Бүх цаг Улаанбаатарын цагаар.
        {note && <> {note}</>}
      </p>
      <ol ref={group.ref} class={`tl${linked ? ' is-linked' : ''}`} {...group.props}>
        {rows.map((row, i) => (
          <Row key={i} row={row} now={now} />
        ))}
      </ol>
    </section>
  );
}
