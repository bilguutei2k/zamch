import type { Route, TripPlan } from '../../../contracts';
import { formatDistance, formatDuration, formatTime } from '../../../lib/format';
import { HOVD_OFFSET_S, offsetForAimag } from '../../../lib/time';
import { Notice } from '../../../ui/Notice';
import { FORECAST_LOADING, RETRY, forecastErrorText, forecastRetryable } from '../copy';
import type { ForecastState } from '../controller';
import { REST_NOTE_S, extremesLine, headline, pavedComparison, type Coverage, type FastestRoute } from './logic';
import { SURFACE_LABEL, SurfaceMark, surfacesPresent } from './marks';
import { dayName, keepRanges, whenText } from './when';

interface Props {
  plan: TripPlan;
  route: Route;
  forecast: ForecastState;
  coverage: Coverage;
  destinationAimag: string | undefined;
  now: number;
  onRetryForecast: () => void;
  /** Paved profile only: the fastest route between the same points. */
  fastest?: FastestRoute;
}

/** General wording for the About page; the summary itself names the hour the forecast ends. */
export const COVERAGE_LINE =
  'Урьдчилсан мэдээ ойрын 4–5 хоногийг л хамардаг. Түүнээс хойших хэсэгт цаг агаарыг харуулахгүй.';

export function Summary({ plan, route, forecast, coverage, destinationAimag, now, onRetryForecast, fastest }: Props) {
  const west = offsetForAimag(destinationAimag) === HOVD_OFFSET_S;
  const surfaces = surfacesPresent(route);

  return (
    <section class="sec summary" aria-labelledby="sum-h">
      <h2 id="sum-h" class="vh">
        Аяллын товч
      </h2>
      <p class="summary__arrive">
        <span class="summary__label">Хүрэх</span>
        <span class="summary__time num">{formatTime(plan.arrival)}</span> <span class="summary__day">{dayName(plan.arrival, now)}</span>
      </p>
      {west && (
        <p class="summary__west">
          Орон нутгийн цагаар <span class="num">{formatTime(plan.arrival, HOVD_OFFSET_S)}</span>
        </p>
      )}
      <dl class="summary__nums">
        <div>
          <dt>Зай</dt>
          <dd class="num">{formatDistance(route.distanceM)}</dd>
        </div>
        <div>
          <dt>Замд явах хугацаа</dt>
          <dd class="num">{formatDuration(plan.durationS)}</dd>
        </div>
      </dl>
      {fastest && <p class="meta summary__paved">{pavedComparison(route, fastest, plan.speedFactor)}</p>}
      {plan.durationS >= REST_NOTE_S && (
        <p class="summary__long">
          Энэ нь зогсолтгүй явах хугацаа. Ийм урт замд амрах, хоноглох зогсолт хэрэгтэй тул хүрэх цаг үүнээс хойшилно.
        </p>
      )}
      <p class="summary__dep">
        Гарах: <span class="num">{whenText(plan.departure, now)}</span>
        {plan.darkS >= 60 && (
          <>
            {' '}
            · харанхуйд <span class="num">{formatDuration(plan.darkS)}</span>
          </>
        )}
      </p>
      {surfaces.length > 0 && (
        <ul class="summary__surface" aria-label="Замын хучилт">
          {surfaces.map((k) => (
            <li key={k}>
              <SurfaceMark surface={k} />
              {SURFACE_LABEL[k]} <span class="num">{formatDistance(route.surfaceM[k])}</span>
            </li>
          ))}
        </ul>
      )}

      <div class="summary__wx">
        {forecast.status === 'loading' || forecast.status === 'idle' ? (
          <p class="meta summary__pending">{FORECAST_LOADING}</p>
        ) : forecast.status === 'error' ? (
          <Notice
            tone="error"
            action={forecastRetryable(forecast) ? { label: RETRY, onClick: onRetryForecast } : undefined}
          >
            <p>{forecastErrorText(forecast)}</p>
          </Notice>
        ) : (
          <Headline plan={plan} coverage={coverage} now={now} />
        )}
      </div>
    </section>
  );
}

function Headline({ plan, coverage, now }: { plan: TripPlan; coverage: Coverage; now: number }) {
  const h = headline(plan, coverage, now);
  const extremes = extremesLine(plan, coverage);
  return (
    <>
      <p class={`summary__headline tone-${h.tone}`}>{keepRanges(h.text)}</p>
      {h.also && <p class="summary__also">{h.also}</p>}
      {extremes && <p class="meta">{extremes}</p>}
      {h.coverage && <p class="meta summary__coverage">{keepRanges(h.coverage)}</p>}
    </>
  );
}
