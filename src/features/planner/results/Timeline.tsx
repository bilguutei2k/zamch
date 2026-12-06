/**
 * «Замын явц»: start, every settlement, pass and fuel station, end; each with
 * its ETA and the conditions forecast for that place at that moment.
 */

import type { Conditions, TimelineStop, TripPlan } from '../../../contracts';
import {
  formatDate,
  formatDay,
  formatKm,
  formatKmRange,
  formatSnow,
  formatTemp,
  formatTime,
  formatVisibility,
  formatWind,
  placeSubtitle,
  weatherText,
  windFrom,
} from '../../../lib/format';
import { FUEL_FALLBACK_LABEL, HAZARD_ORDER } from '../../../forecast';
import { HazardChip } from '../../../ui/HazardChip';
import { sortedCopy } from '../../../ui/sort';
import { brandList, timelineRows, type TimelineRow } from './logic';

interface Props {
  plan: TripPlan;
  forecastOk: boolean;
  now: number;
}

function conditionsParts(c: Conditions): string[] {
  const parts = [formatTemp(c.temp)];
  if (Math.round(c.feels) !== Math.round(c.temp)) parts.push(`мэдрэгдэх ${formatTemp(c.feels)}`);
  let wind = `салхи ${windFrom(c.windDir)} ${formatWind(c.wind)}`;
  if (c.gust - c.wind >= 3) wind += `, ширүүсэхдээ ${formatWind(c.gust)}`;
  parts.push(wind);
  if (c.snowfall >= 0.1) parts.push(`цагт ${formatSnow(c.snowfall)} цас`);
  if (c.visibility !== null && c.visibility < 5000) parts.push(`үзэгдэх орчин ${formatVisibility(c.visibility)}`);
  parts.push(weatherText(c.code));
  return parts;
}

function stopSub(stop: TimelineStop): string {
  if (stop.kind === 'start') return 'Гарах цэг';
  if (stop.kind === 'end') return 'Хүрэх цэг';
  if (stop.place) return placeSubtitle(stop.place);
  return stop.kind === 'pass' ? 'Даваа' : '';
}

function Conditions({ c, forecastOk }: { c: Conditions | undefined; forecastOk: boolean }) {
  if (!c) {
    return forecastOk ? <p class="tl__wx tl__wx--none">Урьдчилсан мэдээний хугацаанаас хойш</p> : null;
  }
  const hazards = sortedCopy(c.hazards, (a, b) => HAZARD_ORDER.indexOf(a.kind) - HAZARD_ORDER.indexOf(b.kind));
  return (
    <>
      <p class="tl__wx">{conditionsParts(c).join(' · ')}</p>
      {hazards.length > 0 && (
        <p class="tl__chips">
          {hazards.map((h) => (
            <HazardChip key={h.kind} kind={h.kind} severe={h.severe} />
          ))}
        </p>
      )}
    </>
  );
}

/** Fuel folded into a settlement's row: «3 ШТС · Петровис, Шунхлай, МТ». */
function FuelLine({ stops }: { stops: TimelineStop[] }) {
  const brands = brandList(stops.map((s) => s.label));
  return (
    <p class="tl__fuel">
      <span class="tl__fuel-mark" aria-hidden="true" />
      {stops.length > 1 ? `${stops.length} ШТС` : 'ШТС'}
      {brands && ` · ${brands}`}
    </p>
  );
}

function Row({ row, forecastOk, now }: { row: TimelineRow; forecastOk: boolean; now: number }) {
  switch (row.type) {
    case 'day':
      return (
        <li class="tl__day">
          <span>{formatDay(row.time, now)}</span>
          {formatDay(row.time, now) !== formatDate(row.time) && <span class="meta">, {formatDate(row.time)}</span>}
        </li>
      );
    case 'event':
      return (
        <li class="tl__row tl__row--event">
          <span class="tl__time num">{formatTime(row.time)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <div class="tl__body">
            <p class="tl__name">
              {row.kind === 'dusk' ? 'Харанхуй болно' : 'Үүр цайна'}
              <span class="tl__km num">{formatKm(row.distM)}</span>
            </p>
          </div>
        </li>
      );
    case 'fuel': {
      const first = row.stops[0];
      const last = row.stops[row.stops.length - 1];
      const many = row.stops.length > 1;
      const detail = many ? brandList(row.stops.map((s) => s.label)) : first.fuel?.brand && first.fuel.brand !== first.label ? first.fuel.brand : '';
      return (
        <li class="tl__row tl__row--fuel">
          <span class="tl__time num">{formatTime(first.eta)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <div class="tl__body">
            <p class="tl__name">
              <span>
                {many ? `${row.stops.length} ШТС` : first.label === FUEL_FALLBACK_LABEL ? 'ШТС' : `ШТС · ${first.label}`}
                {detail && <span class="tl__fuel-brands"> · {detail}</span>}
              </span>
              <span class="tl__km num">{many ? formatKmRange(first.distM, last.distM) : formatKm(first.distM)}</span>
            </p>
          </div>
        </li>
      );
    }
    case 'stop': {
      const s = row.stop;
      return (
        <li class={`tl__row tl__row--${s.kind}`}>
          <span class="tl__time num">{formatTime(s.eta)}</span>
          <span class="tl__mark" aria-hidden="true" />
          <div class="tl__body">
            <p class="tl__name">
              {s.label}
              <span class="tl__km num">{formatKm(s.distM)}</span>
            </p>
            {stopSub(s) && <p class="tl__sub">{stopSub(s)}</p>}
            <Conditions c={s.conditions} forecastOk={forecastOk} />
            {row.fuel && row.fuel.length > 0 && <FuelLine stops={row.fuel} />}
          </div>
        </li>
      );
    }
  }
}

export function Timeline({ plan, forecastOk, now }: Props) {
  const rows = timelineRows(plan);
  return (
    <section class="sec" aria-labelledby="tl-h">
      <h2 id="tl-h">Замын явц</h2>
      <ol class="tl">
        {rows.map((row, i) => (
          <Row key={i} row={row} forecastOk={forecastOk} now={now} />
        ))}
      </ol>
    </section>
  );
}
