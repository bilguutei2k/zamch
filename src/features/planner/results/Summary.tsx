import type { Route, TripPlan } from '../../../contracts';
import {
  formatDay,
  formatDistance,
  formatDuration,
  formatTemp,
  formatTime,
  formatWhen,
  formatWind,
  westernTimeNote,
} from '../../../lib/format';
import { Notice } from '../../../ui/Notice';
import { FORECAST_ERROR, FORECAST_LOADING, RETRY } from '../copy';
import type { ForecastState } from '../controller';
import { headline } from './logic';

interface Props {
  plan: TripPlan;
  route: Route;
  forecast: ForecastState;
  destinationAimag: string | undefined;
  now: number;
  onRetryForecast: () => void;
}

export const COVERAGE_LINE = 'Урьдчилсан мэдээ 4 хоногийн дотор л гардаг. Түүнээс хойших хэсэгт цаг агаарыг харуулахгүй.';

export function Summary({ plan, route, forecast, destinationAimag, now, onRetryForecast }: Props) {
  const west = westernTimeNote(plan.arrival, destinationAimag);
  const surfaces = (
    [
      ['paved', 'хатуу хучилт'],
      ['unpaved', 'шороон зам'],
      ['unknown', 'хучилт тодорхойгүй'],
    ] as const
  ).filter(([k]) => route.surfaceM[k] >= 500);

  return (
    <section class="sec summary" aria-labelledby="sum-h">
      <h2 id="sum-h" class="vh">
        Аяллын товч
      </h2>
      <div class="summary__top">
        <div class="summary__arrive">
          <p class="summary__label">Хүрэх</p>
          <p class="summary__big num">{formatTime(plan.arrival)}</p>
          <p class="summary__day">
            {formatDay(plan.arrival, now)}
            {west && <span class="summary__west">{west}</span>}
          </p>
        </div>
        <dl class="summary__nums">
          <div>
            <dt class="summary__label">Зай</dt>
            <dd class="summary__big num">{formatDistance(route.distanceM)}</dd>
          </div>
          <div>
            <dt class="summary__label">Замд</dt>
            <dd class="summary__big num">{formatDuration(plan.durationS)}</dd>
          </div>
        </dl>
      </div>
      <p class="summary__dep">
        Гарах: {formatWhen(plan.departure, now)}
        {plan.darkS >= 60 && <> · харанхуйд {formatDuration(plan.darkS)}</>}
      </p>
      {surfaces.length > 0 && (
        <p class="summary__surface">
          {surfaces.map(([k, label], i) => (
            <span key={k} class={`surf surf--${k}`}>
              {i > 0 && <span aria-hidden="true"> · </span>}
              <span class="surf__mark" aria-hidden="true" />
              {label} <span class="num">{formatDistance(route.surfaceM[k])}</span>
            </span>
          ))}
        </p>
      )}

      <div class="summary__wx">
        {forecast.status === 'loading' || forecast.status === 'idle' ? (
          <p class="meta summary__pending">{FORECAST_LOADING}</p>
        ) : forecast.status === 'error' ? (
          <Notice tone="error" action={{ label: RETRY, onClick: onRetryForecast }}>
            <p>{FORECAST_ERROR[forecast.kind]}</p>
          </Notice>
        ) : (
          <Headline plan={plan} />
        )}
      </div>
    </section>
  );
}

function Headline({ plan }: { plan: TripPlan }) {
  const h = headline(plan);
  const extremes: string[] = [];
  if (plan.minTemp !== null) extremes.push(`хамгийн хүйтэн ${formatTemp(plan.minTemp)}`);
  if (plan.maxGust !== null) extremes.push(`салхи ширүүсэхдээ ${formatWind(plan.maxGust)}`);
  return (
    <>
      <p class={`summary__headline tone-${h.tone}`}>{h.text}</p>
      {h.also && <p class="summary__also">{h.also}</p>}
      {extremes.length > 0 && <p class="meta">Замд {extremes.join(', ')}.</p>}
      {!plan.coveredByForecast && <p class="meta summary__coverage">{COVERAGE_LINE}</p>}
    </>
  );
}
