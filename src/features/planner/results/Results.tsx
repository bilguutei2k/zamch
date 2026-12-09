/**
 * The plan below the map, top to bottom as in docs/DESIGN.md: trip strip,
 * when to leave, timeline, profile, fuel, share, and the notes on how it is
 * computed. The summary (Summary.tsx) is placed by the planner page above the
 * map, so phones see the answer first.
 * The forecast coverage, the trip's stops and the fuel groups are worked out
 * once here, so every section tells the same story with the same numbers.
 */

import type { AlongItem, FuelStation, Place, Route, TripPlan } from '../../../contracts';
import { ABOUT_HASH } from '../../../app/router';
import { nowS } from '../../../lib/time';
import type { PlannerController, PlannerState } from '../controller';
import { planHash } from '../url';
import { Departures } from './Departures';
import { Fuel } from './Fuel';
import { REST_NOTE_S, coverage, fuelGroups, shareEndLabel, shareText, timelineRows, tripStops } from './logic';
import { Profile } from './Profile';
import { Share } from './Share';
import { Timeline } from './Timeline';
import { TripStrip } from './TripStrip';
import { whenInline } from './when';

interface Props {
  state: PlannerState;
  route: { route: Route; places: AlongItem<Place>[]; fuel: AlongItem<FuelStation>[] };
  plan: TripPlan;
  c: PlannerController;
  onDeparture: (t: number) => void;
}

export const TIMES_HONESTY =
  'Замд явах хугацааг замын ангилал, хучилтаас хамааруулан ойролцоогоор тооцоолсон. Энэ нь зогсолтгүй явах хугацаа. Цас, мөстөлт, замын эвдрэл хугацааг уртасгана.';
export const FORECAST_HONESTY =
  'Урьдчилсан мэдээ нь загварын тооцоо. Цаг уур, орчны шинжилгээний газрын албан ёсны сэрэмжлүүлгийг орлохгүй.';

function shareUrl(state: PlannerState): string {
  const hash = planHash({ ...state.inputs, t: state.departure });
  return `${location.origin}${location.pathname}${location.search}${hash}`;
}

export function Results({ state, route, plan, c, onDeparture }: Props) {
  const now = nowS();
  const from = state.from.status === 'ok' ? state.from.endpoint : null;
  const to = state.to.status === 'ok' ? state.to.endpoint : null;
  const forecastOk = state.forecast.status === 'ok';
  const forecast = state.forecast.status === 'ok' ? state.forecast.forecast : null;
  const url = shareUrl(state);
  // Shared text names a position from this device by its place, not «Миний байршил».
  const fromLabel = from ? shareEndLabel(from) : '';
  const toLabel = to ? shareEndLabel(to) : '';

  const cov = coverage(plan, route.route, forecast);
  const stops = tripStops(plan);
  const groups = fuelGroups(route.fuel, stops, route.route, c.places()?.all ?? null);
  const rows = timelineRows({ plan, stops, groups, fuel: route.fuel, route: route.route, coverage: cov, snap: route.route.snap });

  return (
    <div class="results">
      <TripStrip plan={plan} route={route.route} forecast={state.forecast.status} coverage={cov} now={now} />
      <Departures
        ranking={state.ranking}
        forecast={state.forecast}
        departure={state.departure}
        durationS={plan.durationS}
        now={now}
        onPick={onDeparture}
      />
      <Timeline
        rows={rows}
        forecast={state.forecast.status}
        coverage={cov}
        longTrip={plan.durationS >= REST_NOTE_S}
        now={now}
      />
      <Profile forecast={state.forecast} route={route.route} plan={plan} now={now} />
      <Fuel plan={plan} groups={groups} />
      <Share
        url={url}
        title={`${fromLabel} — ${toLabel} · Замч`}
        text={shareText({
          fromLabel,
          toLabel,
          plan,
          distanceM: route.route.distanceM,
          forecastLoaded: forecastOk,
          coverage: cov,
          snap: route.route.snap,
          paved: state.inputs.p === 'paved',
          // The share sheet carries the link separately.
          url: '',
        })}
      />
      <section class="sec notes" aria-labelledby="notes-h">
        <h2 id="notes-h">Тооцооны тухай</h2>
        <p>{TIMES_HONESTY}</p>
        <p>{FORECAST_HONESTY}</p>
        {forecast && (
          <p class="meta">
            Урьдчилсан мэдээ: Open-Meteo. Татсан: {whenInline(forecast.fetchedAt, now)}. Хамрах хугацаа:{' '}
            {whenInline(cov.until ?? forecast.horizon, now, true)} хүртэл.
          </p>
        )}
        <p>
          <a href={ABOUT_HASH}>Аргачлал, эх сурвалж, хязгаарлалт</a>
        </p>
      </section>
    </div>
  );
}
