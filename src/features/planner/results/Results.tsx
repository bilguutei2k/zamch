/**
 * The plan, top to bottom as in docs/DESIGN.md: summary, trip strip, when to
 * leave, timeline, profile, fuel, share, and the notes on how it is computed.
 */

import type { AlongItem, FuelStation, Place, Route, TripPlan } from '../../../contracts';
import { ABOUT_HASH } from '../../../app/router';
import { formatWhen } from '../../../lib/format';
import { nowS } from '../../../lib/time';
import type { PlannerController, PlannerState } from '../controller';
import { planHash } from '../url';
import { Departures } from './Departures';
import { Fuel } from './Fuel';
import { shareText } from './logic';
import { Profile } from './Profile';
import { Share } from './Share';
import { Summary } from './Summary';
import { Timeline } from './Timeline';
import { TripStrip } from './TripStrip';

interface Props {
  state: PlannerState;
  route: { route: Route; places: AlongItem<Place>[]; fuel: AlongItem<FuelStation>[] };
  plan: TripPlan;
  c: PlannerController;
  onDeparture: (t: number) => void;
}

export const TIMES_HONESTY =
  'Замд явах хугацааг замын ангилал, хучилтаас хамааруулан ойролцоогоор тооцсон. Цас, мөстөлт, замын эвдрэл хугацааг уртасгана.';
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
  const url = shareUrl(state);
  const title = `${from?.label ?? ''} — ${to?.label ?? ''}`;

  return (
    <div class="results">
      <Summary
        plan={plan}
        route={route.route}
        forecast={state.forecast}
        destinationAimag={to?.aimag}
        now={now}
        onRetryForecast={() => c.retryForecast()}
      />
      <TripStrip plan={plan} route={route.route} forecastOk={forecastOk} />
      <Departures
        ranking={state.ranking}
        forecast={state.forecast}
        departure={state.departure}
        now={now}
        onPick={onDeparture}
      />
      <Timeline plan={plan} forecastOk={forecastOk} now={now} />
      <Profile forecast={state.forecast} route={route.route} plan={plan} />
      <Fuel plan={plan} fuel={route.fuel} index={c.places()} />
      <Share
        url={url}
        title={`${title} · Замч`}
        text={shareText({
          fromLabel: from?.label ?? '',
          toLabel: to?.label ?? '',
          plan,
          distanceM: route.route.distanceM,
          forecastLoaded: forecastOk,
          // The share sheet carries the link separately.
          url: '',
        })}
      />
      <section class="sec notes" aria-labelledby="notes-h">
        <h2 id="notes-h">Тооцооны тухай</h2>
        <p>{TIMES_HONESTY}</p>
        <p>{FORECAST_HONESTY}</p>
        {state.forecast.status === 'ok' && (
          <p class="meta">
            Урьдчилсан мэдээ: Open-Meteo. Татсан: {formatWhen(state.forecast.forecast.fetchedAt, now)}.
          </p>
        )}
        <p>
          <a href={ABOUT_HASH}>Аргачлал, эх сурвалж, хязгаарлалт</a>
        </p>
      </section>
    </div>
  );
}
