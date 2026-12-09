/**
 * The answer at the top of the planner: arrival, distance, driving time, the
 * notes that qualify them (nonstop on a long trip, paved comparison, where
 * the road ends short of a chosen place), darkness, surfaces, and the
 * forecast's main finding.
 *
 * On phones the map sits right below it, so the parts that arrive later
 * have slots: the notes (known from the inputs), the darkness and surface
 * lines, and the forecast's finding (offline, with the age of the stored
 * copy), each sized for the usual answer (summary.css), never for the rarest
 * one. Once the forecast has come or failed, nothing more is coming and no
 * slot keeps more height than its text: no blank band is left under the
 * answer, and the blocks are always the same distance apart. A longer
 * answer (several conditions) moves the map down once, by a line or two.
 * The arrival in Ховд time shares the label's line, so it needs no room of
 * its own. SummaryHold draws the same slots, with dashes for the numbers
 * and the state of the answer (download, routing) written over the empty
 * ones; a final state (no route, offline without the road network) drops
 * the dashes and keeps only what happened.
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
  formatWind,
  shownSpan,
  snapNote,
} from '../../../lib/format';
import { HOVD_OFFSET_S, UB_OFFSET_S, offsetForAimag } from '../../../lib/time';
import { LONG_TRIP_S } from '../../../forecast';
import { FORECAST_LOADING, RETRY, forecastErrorText, forecastFromCache, forecastRetryable } from '../copy';
import type { ForecastState } from '../controller';
import {
  extremesLine,
  headline,
  pavedComparison,
  shownDarkS,
  surfaceShares,
  type Coverage,
  type FastestRoute,
} from './summary-logic';
import { SURFACE_LABEL, SurfaceMark, surfacesPresent } from './marks';
import { dayInline, keepRanges } from './when';
// All result styles load with the summary: the results chunk arrives later (lazy.ts).
import './results.css';
import './summary.css';

/**
 * What the summary holds room for, known before the route: the comparison
 * with the fastest route (paved profile), a note for each chosen place that
 * lies more than SNAP_NOTE_M from the nearest road, the sentence on what
 * the forecast does not cover when the departure is close enough to the
 * forecast's end for the trip to run past it, and the nonstop note of a
 * long trip (mayRunLong). A position from a link or the device cannot be
 * told in advance: its note, if any, arrives with the route.
 */
export interface SummaryLayout {
  paved: boolean;
  /** 0, 1 or 2 snap notes. */
  snap: number;
  /** The trip may run past the forecast's end. */
  coverage: boolean;
  /** The trip is likely to take longer than LONG_TRIP_S (mayRunLong): the nonstop note's line is held. */
  long?: boolean;
}

/**
 * Two ends this far apart in a straight line (km) make a trip over
 * LONG_TRIP_S: the roads of Mongolia run about 1.35 times the straight line
 * at about 70 km/h (Улаанбаатар–Өлгий: 1250 km apart, 1682 km, 23½ hours;
 * –Чойбалсан, 566 km apart, under 14 hours; –Улиастай, 751 km, over).
 * Nearer to the line a guess can be wrong and the summary moves once.
 */
export const LONG_TRIP_LINE_KM = 660;

/** Whether the trip between two ends will likely run over LONG_TRIP_S, from the inputs alone (SummaryLayout.long). */
export function mayRunLong(a: { lat: number; lon: number } | null, b: { lat: number; lon: number } | null): boolean {
  if (!a || !b) return false;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h)) > LONG_TRIP_LINE_KM;
}

/** The line under the numbers of a trip over LONG_TRIP_S, whose times assume no stop. */
export const LONG_TRIP_NOTE = 'Зогсолтгүй явбал. Ийм урт замд хоноглох хэрэгтэй тул үүнээс хожуу хүрнэ.';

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
  /** Asks for the forecast again: after a failure, or to replace a stored copy. */
  onRetryForecast: () => void;
  /** Whether the device is online (default: navigator.onLine); a stored forecast says why it is not newer. */
  online?: boolean;
  /** Paved profile only: the fastest route between the same points. */
  fastest?: FastestRoute;
}

/** General wording for the About page; the summary itself names the hour the forecast ends. */
export const COVERAGE_LINE =
  'Урьдчилсан мэдээ ойрын 4–5 хоногийг л хамардаг. Түүнээс хойших хэсэгт цаг агаарыг харуулахгүй.';

const DASH_TIME = '––:––';
const DASH = '—';

/** Whether the device says it is online, where the planner page does not say. */
const navigatorOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

/**
 * Offline, the forecast is either the stored copy with the sentence on how old
 * it is (two lines more than the usual finding) or the offline failure (as
 * long as the usual finding): the slot holds the longer one from the start.
 */
function layoutClass(layout: SummaryLayout, online: boolean, extra = ''): string {
  let c = 'sec summary';
  if (!online) c += ' summary--offline';
  if (layout.long) c += ' summary--long';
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

/**
 * «Ховдын цагаар 01:30», with the day when it is not the day of the Ulaanbaatar
 * time («Ховдын цагаар өнөөдөр 23:30», «… лхагва гараг 23:30»): the day words
 * of the results (when.ts), read for the instant whose Ulaanbaatar clock shows
 * the Ховд time.
 */
function westText(arrival: number, now: number): string {
  const time = formatTime(arrival, HOVD_OFFSET_S);
  if (dayDiff(arrival, now, HOVD_OFFSET_S) === dayDiff(arrival, now)) return `Ховдын цагаар ${time}`;
  return `Ховдын цагаар ${dayInline(arrival - (UB_OFFSET_S - HOVD_OFFSET_S), now)} ${time}`;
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
  online = navigatorOnline(),
  fastest,
}: Props) {
  const surfaces = surfaceShares(route, surfacesPresent(route));
  const notes = snapNotes(route, ends);
  const west = offsetForAimag(destinationAimag) === HOVD_OFFSET_S;
  const darkS = shownDarkS(plan);
  const long = plan.durationS > LONG_TRIP_S;
  // Nothing more is coming once the forecast has come or failed: the slots give up their held height.
  const settled = forecast.status === 'ok' || forecast.status === 'error';

  return (
    <section class={layoutClass(layout, online, settled ? 'summary--settled' : '')} aria-labelledby="sum-h">
      <h2 id="sum-h" class="vh">
        Аяллын товч
      </h2>
      {/*
       * The day before the time, as it is said: «Хүрэх: маргааш» over «08:30».
       * Read in this order: «Хүрэх: маргааш 11:30, Улаанбаатарын цагаар.
       * Ховдын цагаар 10:30.»; the Ховд time is drawn on the label's line (summary.css).
       */}
      <p class="summary__arrive">
        <span class="summary__label">Хүрэх: {dayInline(plan.arrival, now)}</span>
        <span class="vh"> </span>
        <span class="summary__time num">{formatTime(plan.arrival)}</span>
        {west && (
          <>
            <span class="vh">, Улаанбаатарын цагаар. </span>
            <span class="summary__west">
              {westText(plan.arrival, now)}
              <span class="vh">.</span>
            </span>
          </>
        )}
      </p>
      <dl class="summary__nums">
        <div>
          <dt>Зай</dt>
          <dd class="num">{formatDistance(route.distanceM)}</dd>
        </div>
        <div>
          <dt>Замд явах хугацаа</dt>
          {/* The difference of the departure and arrival as printed. */}
          <dd class="num">{formatDuration(shownSpan(plan.departure, plan.arrival))}</dd>
        </div>
      </dl>
      <div class="summary__slots">
          <div class="summary__notes">
            {long && <p class="summary__long">{LONG_TRIP_NOTE}</p>}
            {layout.paved && fastest && <p class="summary__paved">{pavedComparison(route, fastest, plan.speedFactor)}</p>}
            {notes.map((n) => (
              <p key={n} class="summary__snap">
                {n}
              </p>
            ))}
          </div>
          <div class="summary__facts">
            <p class="summary__dark">
              {darkS >= 60 ? (
                <>
                  Харанхуйд <span class="num">{formatDuration(darkS)}</span>
                </>
              ) : (
                'Харанхуйд явахгүй'
              )}
            </p>
            {surfaces.length > 0 && (
              <ul class="summary__surface" aria-label="Замын хучилт">
                {surfaces.map((s) => (
                  <li key={s.surface}>
                    <SurfaceMark surface={s.surface} />
                    <span>
                      {SURFACE_LABEL[s.surface]}
                      {NBSP}
                      <span class="num">{s.text}</span>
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
              <WxNote tone="error" onRetry={forecastRetryable(forecast) ? onRetryForecast : undefined}>
                {forecastErrorText(forecast)}
              </WxNote>
            ) : (
              <>
                <Headline plan={plan} coverage={coverage} now={now} />
                {/* Offline the forecast's age is always said, even of a copy fresh enough to stand for a new one. */}
                {(forecast.forecast.fromCache || !online) && (
                  <WxNote tone="quiet" onRetry={online ? onRetryForecast : undefined}>
                    {forecastFromCache(forecast.forecast.fetchedAt, now, online)}
                  </WxNote>
                )}
              </>
            )}
        </div>
      </div>
    </section>
  );
}

/**
 * What happened to the forecast, in the weather slot itself: one paragraph
 * with its retry at the end of the text, so it takes the room of the
 * finding it stands in for and nothing is fixed over the page.
 */
function WxNote({ tone, onRetry, children }: { tone: 'error' | 'quiet'; onRetry?: () => void; children: string }) {
  return (
    <p class={`summary__note summary__note--${tone}`}>
      {children}
      {onRetry && (
        <>
          {' '}
          <button type="button" class="linkbtn summary__retry" onClick={onRetry}>
            {RETRY}
          </button>
        </>
      )}
    </p>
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
 * below them (`children`). Its height is the summary's. A final state (the
 * planner page writes it as a Notice: no route, the road network cannot be
 * had offline) drops the dashes, which would never fill, and their height,
 * and says only what happened.
 */
export function SummaryHold({
  layout,
  online = navigatorOnline(),
  children,
}: {
  layout: SummaryLayout;
  /** As for Summary: offline, the forecast's slot is held taller. */
  online?: boolean;
  children?: ComponentChildren;
}) {
  return (
    <section class={layoutClass(layout, online, 'summary--hold')} aria-labelledby="sum-h">
      <h2 id="sum-h" class="vh">
        Аяллын товч
      </h2>
      <p class="summary__arrive" aria-hidden="true">
        <span class="summary__label">Хүрэх</span>
        <span class="summary__time num">{DASH_TIME}</span>
      </p>
      <dl class="summary__nums" aria-hidden="true">
        <div>
          <dt>Зай</dt>
          <dd>{DASH}</dd>
        </div>
        <div>
          <dt>Замд явах хугацаа</dt>
          <dd>{DASH}</dd>
        </div>
      </dl>
      <div class="summary__slots" aria-hidden="true">
        <div class="summary__notes" />
        <div class="summary__facts" />
        <div class="summary__wx" />
      </div>
      <div class="summary__status">{children}</div>
    </section>
  );
}
