/**
 * The trip form: from, to (with swap), the departure day and time in
 * Ulaanbaatar time, and the route profile. Every change goes to the URL.
 *
 * The departure is two native selects drawn by the app (not type=date/time,
 * which print «12/07/2026» and «06:00 AM» on phones set to English): a day
 * (today and the next 13 days, grouped by whether the forecast reaches them)
 * and a time every 30 minutes, 24-hour.
 *
 * TripBar is the short form shown at every width once a trip is chosen, so
 * the answer is in the first screen; «Засах» opens the full form in place.
 */

import type { Place, Profile } from '../../contracts';
import { DEFAULT_FORECAST_DAYS } from '../../forecast';
import { DAY, nowS, startOfLocalDay } from '../../lib/time';
import {
  BEYOND_FORECAST,
  DAYS_COVERED,
  DAYS_NOT_COVERED,
  PLACES_FAILED,
  PLACES_LOADING,
  UB_TIME,
  pastDeparture,
} from './copy';
import type { PlannerState, PlaceIndexLike } from './controller';
import { SLOT_S, dayOptions, timeOptions, withDay, type DayOption, type TimeOption } from './departure';
import { PlaceField } from './PlaceField';
import { whenText } from './results/when';
import type { EndpointRef } from './url';

interface Props {
  state: PlannerState;
  index: PlaceIndexLike | null;
  onEndpoint: (which: 'a' | 'b', ref: EndpointRef, own?: { nearby: string }) => void;
  onSwap: () => void;
  onDeparture: (t: number) => void;
  onProfile: (p: Profile) => void;
  /** The suggestion highlighted in either field's list (PlaceField onPreview). */
  onPreview?: (field: 'from' | 'to', place: Place | null) => void;
}

const PROFILES = [
  ['fastest', 'Хамгийн хурдан'],
  ['paved', 'Хатуу хучилттай замаар'],
] as const;

/**
 * Where the forecast ends: its real horizon once loaded, else what the request
 * is sure to reach (DEFAULT_FORECAST_DAYS days asked for, at least 96 hours
 * past the current hour, openMeteo.ts).
 */
export function forecastEnd(state: PlannerState, now: number): number {
  if (state.forecast.status === 'ok') return state.forecast.forecast.horizon;
  return now - (now % 3600) + (DEFAULT_FORECAST_DAYS - 1) * DAY;
}

/**
 * Today's times start at the next half hour: a time already gone cannot be
 * chosen. The departure itself stays in the list (a link's time within the
 * grace period, or the next whole hour by default) so the select shows it.
 */
export function upcomingTimes(times: TimeOption[], now: number, departure: number): TimeOption[] {
  const first = Math.ceil(now / SLOT_S) * SLOT_S;
  return times.filter((o) => o.value >= first || o.value === departure);
}

function DayGroup({ label, days }: { label: string; days: DayOption[] }) {
  if (days.length === 0) return null;
  return (
    <optgroup label={label}>
      {days.map((d) => (
        <option key={d.value} value={String(d.value)}>
          {d.label}
        </option>
      ))}
    </optgroup>
  );
}

export function TripForm({ state, index, onEndpoint, onSwap, onDeparture, onProfile, onPreview }: Props) {
  const t = state.departure;
  const now = nowS();
  const end = forecastEnd(state, now);
  const days = dayOptions(now, t, end);
  const times = upcomingTimes(timeOptions(now, t), now, t);
  const beyond = t >= end;
  const past = state.departureAdjusted && state.inputs.t !== null ? pastDeparture(state.inputs.t, now) : null;
  const canSwap = state.inputs.a !== null || state.inputs.b !== null;

  const swap = canSwap ? (
    <button type="button" class="linkbtn trip__swap" onClick={onSwap} aria-label="Хаанаас, хаашаа хоёрыг солих">
      Солих
    </button>
  ) : null;

  return (
    <form class="trip" id="trip-form" onSubmit={(e) => e.preventDefault()} aria-label="Аяллын мэдээлэл">
      <div class="trip__ends">
        <PlaceField
          id="from"
          label="Хаанаас"
          state={state.from}
          index={index}
          placesStatus={state.places}
          onSelect={(ref, own) => onEndpoint('a', ref, own)}
          onPreview={(p) => onPreview?.('from', p)}
        />
        <PlaceField
          id="to"
          label="Хаашаа"
          state={state.to}
          index={index}
          placesStatus={state.places}
          onSelect={(ref, own) => onEndpoint('b', ref, own)}
          onPreview={(p) => onPreview?.('to', p)}
          labelAction={swap}
        />
      </div>

      <div class="trip__when">
        <div class="field">
          <label class="label" for="dep-day">
            Гарах өдөр
          </label>
          <span class="select">
            <select
              id="dep-day"
              class="input"
              value={String(startOfLocalDay(t))}
              aria-describedby="dep-note"
              onChange={(e) => onDeparture(withDay(t, Number(e.currentTarget.value), nowS()))}
            >
              <DayGroup label={DAYS_COVERED} days={days.filter((d) => d.covered)} />
              <DayGroup label={DAYS_NOT_COVERED} days={days.filter((d) => !d.covered)} />
            </select>
          </span>
        </div>
        <div class="field">
          <label class="label" for="dep-time">
            Гарах цаг
          </label>
          <span class="select">
            <select
              id="dep-time"
              class="input"
              value={String(t)}
              aria-describedby="dep-note"
              onChange={(e) => onDeparture(Number(e.currentTarget.value))}
            >
              {times.map((o) => (
                <option key={o.value} value={String(o.value)}>
                  {o.label}
                </option>
              ))}
            </select>
          </span>
        </div>
        <p id="dep-note" class="trip__dep">
          {UB_TIME}
          {beyond && ` ${BEYOND_FORECAST}`}
          {past && ` ${past}`}
        </p>
      </div>

      <fieldset class="trip__profile">
        <legend class="label">Замын сонголт</legend>
        <div class="seg seg--wide">
          {PROFILES.map(([value, text]) => (
            <label key={value}>
              <input
                type="radio"
                name="profile"
                value={value}
                checked={state.inputs.p === value}
                onChange={() => onProfile(value)}
              />
              <span>{text}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </form>
  );
}

/** One line for an endpoint in the trip bar. */
function endLabel(s: PlannerState['from']): string {
  return s.status === 'ok' ? s.endpoint.label : '…';
}

interface BarProps {
  state: PlannerState;
  expanded: boolean;
  onToggle: () => void;
  barRef: { current: HTMLDivElement | null };
}

/**
 * «Улаанбаатар → Мөрөн / Маргааш 07:00 · хатуу хучилттай замаар» and a button that
 * opens or closes the full form below it. Long names wrap rather than lose
 * the destination. A shared link whose departure had passed says so, naming
 * the link's time, under the departure that replaced it (qa-3): set before
 * the first paint, so the bar is that tall from the start.
 */
export function TripBar({ state, expanded, onToggle, barRef }: BarProps) {
  const pending = state.from.status === 'pending' || state.to.status === 'pending';
  const failed = pending && state.places === 'error';
  const from = endLabel(state.from);
  const to = endLabel(state.to);
  const now = nowS();
  const when = whenText(state.departure, now);
  const past = state.departureAdjusted && state.inputs.t !== null ? pastDeparture(state.inputs.t, now) : null;
  return (
    <div class="tripbar" ref={barRef} tabIndex={-1} role="group" aria-label="Аялал">
      <p class="tripbar__text">
        {pending ? (
          <span class="tripbar__route tripbar__route--pending">{failed ? PLACES_FAILED : PLACES_LOADING}</span>
        ) : (
          <span class="tripbar__route">
            <span aria-hidden="true">
              {from} → {to}
            </span>
            <span class="vh">
              Хаанаас: {from}. Хаашаа: {to}.
            </span>
          </span>
        )}
        <span class="tripbar__when">
          <span class="vh">Гарах: </span>
          {when}
          {state.inputs.p === 'paved' && ' · хатуу хучилттай замаар'}
        </span>
        {past && (
          <span class="tripbar__note">
            <span class="vh">. </span>
            {past}
          </span>
        )}
      </p>
      <button
        type="button"
        class="btn btn--line btn--small tripbar__btn"
        aria-expanded={expanded}
        aria-controls="trip-form"
        onClick={onToggle}
      >
        {expanded ? 'Хураах' : 'Засах'}
      </button>
    </div>
  );
}
