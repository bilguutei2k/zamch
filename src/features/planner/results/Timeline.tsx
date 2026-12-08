/**
 * «Замын явц»: the trip ends, aimag centres, towns and passes with their ETA
 * and the conditions forecast for that place at that moment; where darkness,
 * a weather stretch, the forecast or the fuel changes; villages and fuel on
 * the open road folded into short lines. Built from timelineRows().
 */

import type { Conditions, Place, TimelineStop } from '../../../contracts';
import {
  formatDate,
  formatDistance,
  formatElevation,
  formatKm,
  formatKmRange,
  formatSnow,
  formatTemp,
  formatTime,
  formatVisibility,
  hazardPeak,
  placeSubtitle,
  weatherText,
} from '../../../lib/format';
import { HazardChip } from '../../../ui/HazardChip';
import type { ForecastState } from '../controller';
import { brandList, fuelCount, stationName, windText, type Coverage, type FuelGroup, type TimelineRow } from './logic';
import { dayName, lowerFirst } from './when';

interface Props {
  rows: TimelineRow[];
  forecast: ForecastState['status'];
  coverage: Coverage;
  now: number;
}

/** Feels-like is worth a word only when it differs this much from the air temperature. */
const FEELS_DIFF = 3;

/** The sky as a state at that moment, in lower case inside the line. */
function skyText(code: number): string {
  return lowerFirst(weatherText(code));
}

function conditionsText(c: Conditions): string {
  const parts = [skyText(c.code)];
  if (Math.abs(Math.round(c.feels) - Math.round(c.temp)) >= FEELS_DIFF) parts.push(`мэдрэгдэх ${formatTemp(c.feels)}`);
  parts.push(windText(c.wind, c.gust, c.windDir));
  if (c.snowfall >= 0.1) parts.push(`цагт ${formatSnow(c.snowfall)} цас`);
  if (c.visibility !== null && c.visibility < 5000) parts.push(`үзэгдэх орчин ${formatVisibility(c.visibility)}`);
  return parts.join(' · ');
}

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

/** «43 ШТС · Петровис, МТ, Сод Монгол гэх мэт», with the group's place when it is not the row's own. */
function fuelText(g: FuelGroup, named: boolean): string {
  const brands = brandList(g.stations.map((s) => stationName(s.item)));
  const head = named && g.label ? `${fuelCount(g.stations.length)}, ${g.label}` : fuelCount(g.stations.length);
  return brands ? `${head} · ${brands}` : head;
}

/**
 * One line per fuel group, so each count matches its line in the Шатахуун
 * section. A group that belongs to the row's own settlement needs no name.
 */
function FuelLines({ groups, own }: { groups: readonly FuelGroup[]; own: TimelineStop | null }) {
  return (
    <>
      {groups.map((g) => (
        <p class="tl__fuel" key={g.key}>
          <span class="tl__fuel-mark" aria-hidden="true" />
          {fuelText(g, !own || g.host !== own)}
        </p>
      ))}
    </>
  );
}

/** «Борнуур, Баянгол», «Борнуур, Баянгол болон өөр 3 суурин». */
function villageNames(villages: readonly TimelineStop[]): string {
  const names = villages.map((v) => v.label);
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 2).join(', ')} болон өөр ${names.length - 2} суурин`;
}

function Row({ row, now }: { row: TimelineRow; now: number }) {
  switch (row.type) {
    case 'day': {
      const name = dayName(row.time, now);
      const date = formatDate(row.time);
      return (
        <li class="tl__day">
          {name}
          {name !== date && <span class="tl__day-date">, {date}</span>}
        </li>
      );
    }
    case 'event':
      return (
        <li class="tl__row tl__row--event tl__row--dark">
          <span class="tl__time num">{formatTime(row.time)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <p class="tl__name">
            <span>{row.kind === 'dusk' ? 'Харанхуй болно' : 'Үүр цайна'}</span>
            <span class="tl__km num">{formatKm(row.distM)}</span>
          </p>
        </li>
      );
    case 'hazard': {
      const s = row.span;
      const peak = row.edge === 'start' ? hazardPeak(s.kind, s.peak) : '';
      const extra = row.edge === 'start' ? [s.pieces > 1 ? 'үе үе' : '', peak].filter(Boolean).join(', ') : '';
      return (
        <li class="tl__row tl__row--event tl__row--hazard">
          <span class="tl__time num">{formatTime(row.time)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <p class="tl__name">
            <span>
              <HazardChip kind={s.kind} severe={s.severe} /> {row.edge === 'start' ? 'эхэлнэ' : 'дуусна'}
              {extra && `, ${extra}`}
            </span>
            <span class="tl__km num">{formatKm(row.distM)}</span>
          </p>
        </li>
      );
    }
    case 'coverage':
      return (
        <li class="tl__row tl__row--event tl__row--coverage">
          <span class="tl__time num">{formatTime(row.time)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <p class="tl__name">
            <span>
              {row.edge === 'end'
                ? 'Эндээс цааш урьдчилсан мэдээ хамрахгүй'
                : 'Урьдчилсан мэдээ эндээс хамарна'}
            </span>
            <span class="tl__km num">{formatKm(row.distM)}</span>
          </p>
        </li>
      );
    case 'gap':
      return (
        <li class="tl__row tl__row--event tl__row--gap">
          <span class="tl__time num">{formatTime(row.time)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <p class="tl__name">
            <span>Цаашид {formatDistance(row.toM - row.fromM)} ШТС байхгүй</span>
            <span class="tl__km num">{formatKmRange(row.fromM, row.toM)}</span>
          </p>
        </li>
      );
    case 'fold': {
      const km = row.toM - row.fromM >= 1000 ? formatKmRange(row.fromM, row.toM) : formatKm(row.fromM);
      return (
        <li class="tl__row tl__row--fold">
          <span class="tl__time num">{formatTime(row.time)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <div class="tl__body">
            {row.villages.length > 0 ? (
              <>
                <p class="tl__name">
                  <span>{villageNames(row.villages)}</span>
                  <span class="tl__km num">{km}</span>
                </p>
                {/* A village's own stations need no name; others say where they are. */}
                <FuelLines groups={row.fuel} own={row.villages.length === 1 ? row.villages[0] : null} />
              </>
            ) : (
              <>
                <p class="tl__name">
                  <span class="tl__fuel">
                    <span class="tl__fuel-mark" aria-hidden="true" />
                    {fuelText(row.fuel[0], true)}
                  </span>
                  <span class="tl__km num">{km}</span>
                </p>
                <FuelLines groups={row.fuel.slice(1)} own={null} />
              </>
            )}
          </div>
        </li>
      );
    }
    case 'stop': {
      const s = row.stop;
      const sub = stopSub(s);
      const c = s.conditions;
      const major = s.kind === 'start' || s.kind === 'end' || s.place?.kind === 'capital' || s.place?.kind === 'aimag';
      return (
        <li class={`tl__row tl__row--${s.kind}${major ? ' tl__row--major' : ''}`}>
          <span class="tl__time num">{formatTime(s.eta)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <div class="tl__body">
            <p class="tl__name">
              <span>
                <span class="tl__label">{s.label}</span>
                {sub && <span class="tl__sub"> {sub}</span>}
              </span>
              <span class="tl__km num">{formatKm(s.distM)}</span>
            </p>
            {c && (
              <p class="tl__wx">
                <span class="tl__temp num">{formatTemp(c.temp)}</span> {conditionsText(c)}
              </p>
            )}
            {row.active.length > 0 && (
              <p class="tl__chips">
                {row.active.map((h) => (
                  <HazardChip key={h.kind} kind={h.kind} severe={h.severe} />
                ))}
              </p>
            )}
            {row.fuel && <FuelLines groups={[row.fuel]} own={row.fuel.host} />}
          </div>
        </li>
      );
    }
  }
}

export function Timeline({ rows, forecast, coverage, now }: Props) {
  let note: string | null = null;
  if (forecast === 'loading' || forecast === 'idle') note = 'Газар бүрийн цаг агаарыг урьдчилсан мэдээ ирмэгц нэмнэ.';
  else if (forecast === 'error') note = 'Урьдчилсан мэдээ татагдаагүй тул газар бүрийн цаг агаарыг харуулахгүй.';
  else if (coverage.state === 'none') note = 'Энэ аяллыг урьдчилсан мэдээ хамрахгүй тул газар бүрийн цаг агаарыг харуулахгүй.';
  return (
    <section class="sec tl-sec" aria-labelledby="tl-h">
      <h2 id="tl-h">Замын явц</h2>
      <p class="meta tl__intro">
        Цагийг Улаанбаатарын цагаар бичсэн. ШТС гэдэг нь шатахуун түгээх станц.
        {note && <> {note}</>}
      </p>
      <ol class="tl">
        {rows.map((row, i) => (
          <Row key={i} row={row} now={now} />
        ))}
      </ol>
    </section>
  );
}
