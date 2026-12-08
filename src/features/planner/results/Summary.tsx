/**
 * The answer at the top of the planner: arrival, distance, driving time, the
 * notes that qualify them (paved comparison, where the road ends short of a
 * chosen place), darkness, surfaces, and the forecast's main finding.
 *
 * Its height never depends on the trip (docs/DESIGN.md, Layout): on phones
 * the map sits right below it, so every part has a slot whose size is known
 * before the route is, from the inputs alone (the paved profile, a chosen
 * place that lies far from any road). The arrival in Ховд time shares the
 * label's line, so it needs no room of its own. SummaryHold
 * draws the same slots, with dashes for the numbers and the state of the
 * answer (download, routing, a failure) written over the empty ones, so the
 * map does not move when the answer arrives and the space is never blank.
 */

import type { ComponentChildren } from 'preact';
import type { Route, TripPlan } from '../../../contracts';
import {
  NBSP,
  SNAP_NOTE_M,
  dayDiff,
  formatDistance,
  formatDuration,
  formatTemp,
  formatTime,
  formatWhenInline,
  formatWind,
  snapNote,
} from '../../../lib/format';
import { HOVD_OFFSET_S, offsetForAimag } from '../../../lib/time';
import { Notice } from '../../../ui/Notice';
import { FORECAST_LOADING, RETRY, forecastErrorText, forecastRetryable } from '../copy';
import type { ForecastState } from '../controller';
import { extremesLine, headline, pavedComparison, type Coverage, type FastestRoute } from './logic';
import { SURFACE_LABEL, SurfaceMark, surfacesPresent } from './marks';
import { dayInline, keepRanges } from './when';
// All result styles load with the summary: the results chunk arrives later (lazy.ts).
import './results.css';
import './summary.css';

/**
 * What the summary holds room for, known before the route: the comparison
 * with the fastest route (paved profile), a note for each chosen place that
 * lies more than SNAP_NOTE_M from the nearest road, and the sentence on what
 * the forecast does not cover when the departure is close enough to the
 * forecast's end for the trip to run past it.
 */
export interface SummaryLayout {
  paved: boolean;
  /** 0, 1 or 2 snap-note lines. */
  snap: number;
  /** The trip may run past the forecast's end. */
  coverage: boolean;
}

export interface SummaryEnds {
  /** Display names of the two ends, for the snap notes. */
  from: string;
  to: string;
}

interface Props {
  plan: TripPlan;
  route: Route;
  forecast: ForecastState;
  coverage: Coverage;
  layout: SummaryLayout;
  ends: SummaryEnds;
  /** The destination's aimag: in Баян-Өлгий, Ховд or Увс the arrival is also given in Ховд time. */
  destinationAimag: string | undefined;
  now: number;
  onRetryForecast: () => void;
  /** Paved profile only: the fastest route between the same points. */
  fastest?: FastestRoute;
}

/** General wording for the About page; the summary itself names the hour the forecast ends. */
export const COVERAGE_LINE =
  'Урьдчилсан мэдээ ойрын 4–5 хоногийг л хамардаг. Түүнээс хойших хэсэгт цаг агаарыг харуулахгүй.';

const DASH_TIME = '––:––';
const DASH = '—';

function layoutClass(layout: SummaryLayout, extra = ''): string {
  let c = 'sec summary';
  if (layout.paved) c += ' summary--paved';
  if (layout.coverage) c += ' summary--coverage';
  if (layout.snap > 0) c += ` summary--snap${Math.min(2, layout.snap)}`;
  return extra ? `${c} ${extra}` : c;
}

/** The snap notes for the ends whose route stops short of them. */
export function snapNotes(route: Pick<Route, 'snap'>, ends: SummaryEnds): string[] {
  const out: string[] = [];
  const a = route.snap.fromM > SNAP_NOTE_M ? snapNote(ends.from, route.snap.fromM) : null;
  const b = route.snap.toM > SNAP_NOTE_M ? snapNote(ends.to, route.snap.toM) : null;
  if (a) out.push(a);
  if (b) out.push(b);
  return out;
}

/** «Ховдын цагаар 01:30», with the day when it is not the day of the Ulaanbaatar time. */
function westText(arrival: number, now: number): string {
  const sameDay = dayDiff(arrival, now, HOVD_OFFSET_S) === dayDiff(arrival, now);
  return `Ховдын цагаар ${sameDay ? formatTime(arrival, HOVD_OFFSET_S) : formatWhenInline(arrival, now, HOVD_OFFSET_S)}`;
}

export function Summary({
  plan,
  route,
  forecast,
  coverage,
  layout,
  ends,
  destinationAimag,
  now,
  onRetryForecast,
  fastest,
}: Props) {
  const surfaces = surfacesPresent(route);
  const notes = snapNotes(route, ends);
  const west = offsetForAimag(destinationAimag) === HOVD_OFFSET_S;

  return (
    <section class={layoutClass(layout)} aria-labelledby="sum-h">
      <h2 id="sum-h" class="vh">
        Аяллын товч
      </h2>
      <p class="summary__arrive">
        <span class="summary__label">Хүрэх</span>
        <span class="summary__time num">{formatTime(plan.arrival)}</span>{' '}
        <span class="summary__day">{dayInline(plan.arrival, now)}</span>
        {west && (
          <span class="summary__west">
            <span class="vh">. </span>
            {westText(plan.arrival, now)}
          </span>
        )}
      </p>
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
      <div class="summary__rest">
        <div class="summary__slots">
          <div class="summary__notes">
            {layout.paved && fastest && <p class="summary__paved">{pavedComparison(route, fastest, plan.speedFactor)}</p>}
            {notes.map((n) => (
              <p key={n} class="summary__snap">
                {n}
              </p>
            ))}
          </div>
          <div class="summary__facts">
            <p class="summary__dark">
              {plan.darkS >= 60 ? (
                <>
                  Харанхуйд <span class="num">{formatDuration(plan.darkS)}</span>
                </>
              ) : (
                'Харанхуйд явахгүй'
              )}
            </p>
            {surfaces.length > 0 && (
              <ul class="summary__surface" aria-label="Замын хучилт">
                {surfaces.map((k) => (
                  <li key={k}>
                    <SurfaceMark surface={k} />
                    <span>
                      {SURFACE_LABEL[k]}
                      {NBSP}
                      <span class="num">{formatDistance(route.surfaceM[k])}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div class="summary__wx">
            {forecast.status === 'loading' || forecast.status === 'idle' ? (
              <p class="meta">{FORECAST_LOADING}</p>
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
        </div>
      </div>
    </section>
  );
}

/** `needle` appears in `text` as a whole number (not as the tail of a longer one: «−3°» in «−31°»). */
function names(text: string, needle: string): boolean {
  let i = text.indexOf(needle);
  while (i >= 0) {
    if (i === 0 || !/\d/.test(text.charAt(i - 1))) return true;
    i = text.indexOf(needle, i + 1);
  }
  return false;
}

function Headline({ plan, coverage, now }: { plan: TripPlan; coverage: Coverage; now: number }) {
  const h = headline(plan, coverage, now);
  // «Хэт хүйтэн: …, −30° хүртэл.» already names the coldest; the extremes line
  // then says only what the headline does not.
  const minTemp = plan.minTemp !== null && names(h.text, formatTemp(plan.minTemp)) ? null : plan.minTemp;
  const maxGust = plan.maxGust !== null && names(h.text, formatWind(plan.maxGust)) ? null : plan.maxGust;
  const extremes = extremesLine({ minTemp, maxGust }, coverage);
  return (
    <>
      <p class={`summary__headline tone-${h.tone}`}>{keepRanges(h.text)}</p>
      {h.also && <p class="summary__also">{h.also}</p>}
      {extremes && <p class="meta">{extremes}</p>}
      {h.coverage && <p class="meta">{keepRanges(h.coverage)}</p>}
    </>
  );
}

/**
 * The summary's own layout while the answer is not here: the same slots, the
 * numbers as dashes, and the state of the answer written into the free space
 * below them (`children`). Its height is the summary's.
 */
export function SummaryHold({ layout, children }: { layout: SummaryLayout; children?: ComponentChildren }) {
  return (
    <section class={layoutClass(layout, 'summary--hold')} aria-labelledby="sum-h">
      <h2 id="sum-h" class="vh">
        Аяллын товч
      </h2>
      <div aria-hidden="true">
        <p class="summary__arrive">
          <span class="summary__label">Хүрэх</span>
          <span class="summary__time num">{DASH_TIME}</span>
        </p>
        <dl class="summary__nums">
          <div>
            <dt>Зай</dt>
            <dd>{DASH}</dd>
          </div>
          <div>
            <dt>Замд явах хугацаа</dt>
            <dd>{DASH}</dd>
          </div>
        </dl>
      </div>
      <div class="summary__rest">
        <div class="summary__slots" aria-hidden="true">
          <div class="summary__notes" />
          <div class="summary__facts" />
          <div class="summary__wx" />
        </div>
        <div class="summary__status">{children}</div>
      </div>
    </section>
  );
}
