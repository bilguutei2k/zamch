/**
 * The trip form: from, to (with swap), departure date and time in
 * Ulaanbaatar time, and the route profile. Every change goes to the URL.
 */

import type { Profile } from '../../contracts';
import { formatWhen } from '../../lib/format';
import { fromLocal, localParts, nowS } from '../../lib/time';
import type { PlannerState, PlaceIndexLike } from './controller';
import { PlaceField } from './PlaceField';
import type { EndpointRef } from './url';

interface Props {
  state: PlannerState;
  index: PlaceIndexLike | null;
  onEndpoint: (which: 'a' | 'b', ref: EndpointRef, own?: { nearby: string }) => void;
  onSwap: () => void;
  onDeparture: (t: number) => void;
  onProfile: (p: Profile) => void;
  onInteract: () => void;
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));

function dateValue(t: number): string {
  const p = localParts(t);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

function timeValue(t: number): string {
  const p = localParts(t);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

export function TripForm({ state, index, onEndpoint, onSwap, onDeparture, onProfile, onInteract }: Props) {
  const t = state.departure;
  const canSwap = state.inputs.a !== null || state.inputs.b !== null;

  const setDate = (v: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) return;
    const p = localParts(t);
    onDeparture(fromLocal(Number(m[1]), Number(m[2]), Number(m[3]), p.hour, p.minute));
  };

  const setTime = (v: string) => {
    const m = /^(\d{2}):(\d{2})/.exec(v);
    if (!m) return;
    const p = localParts(t);
    onDeparture(fromLocal(p.year, p.month, p.day, Number(m[1]), Number(m[2])));
  };

  return (
    <form class="trip" onSubmit={(e) => e.preventDefault()} aria-label="Аяллын мэдээлэл">
      <div class="trip__ends">
        <PlaceField
          id="from"
          label="Хаанаас"
          state={state.from}
          index={index}
          placesStatus={state.places}
          onSelect={(ref, own) => onEndpoint('a', ref, own)}
          onInteract={onInteract}
        />
        <button
          type="button"
          class="btn btn--line btn--small trip__swap"
          onClick={onSwap}
          disabled={!canSwap}
          aria-label="Хаанаас, хаашаа хоёрыг солих"
        >
          Солих
        </button>
        <PlaceField
          id="to"
          label="Хаашаа"
          state={state.to}
          index={index}
          placesStatus={state.places}
          onSelect={(ref, own) => onEndpoint('b', ref, own)}
          onInteract={onInteract}
        />
      </div>

      <div class="trip__when">
        <div class="field">
          <label class="label" for="dep-date">
            Гарах өдөр
          </label>
          <input
            id="dep-date"
            class="input"
            type="date"
            value={dateValue(t)}
            required
            aria-describedby="dep-note"
            onChange={(e) => setDate(e.currentTarget.value)}
          />
        </div>
        <div class="field">
          <label class="label" for="dep-time">
            Гарах цаг
          </label>
          <input
            id="dep-time"
            class="input"
            type="time"
            value={timeValue(t)}
            required
            aria-describedby="dep-note"
            onChange={(e) => setTime(e.currentTarget.value)}
          />
        </div>
        <p id="dep-note" class="field__note trip__dep">
          {formatWhen(t, nowS())}, Улаанбаатарын цагаар
        </p>
      </div>

      <fieldset class="trip__profile">
        <legend class="label">Замын сонголт</legend>
        <div class="seg seg--wide">
          {(
            [
              ['fastest', 'Хамгийн хурдан'],
              ['paved', 'Хатуу хучилттай замаар'],
            ] as const
          ).map(([value, text]) => (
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
