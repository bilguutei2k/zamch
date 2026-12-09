/**
 * Weather at a point of the route and a moment, from the forecast.
 *
 * - Place: a named stop's own point when it has one (its own coordinates,
 *   see samplePoints); otherwise the forecast point nearest in distance
 *   along the route. Points are at most about 50 km apart (further on very
 *   long routes) and each is the model's forecast for that place and its
 *   own elevation, so blending two of them would mix a valley and a pass and
 *   show numbers no forecast gave; the nearest one is the honest answer.
 * - Time: linear between hourly values for instantaneous fields (temperature,
 *   wind, gusts, visibility, snow depth); the short way round for wind
 *   direction; hourly sums (snowfall, precipitation) and the weather code
 *   take the value of the hour that contains the moment, since Open-Meteo
 *   reports them for the preceding hour.
 */
import type { Conditions, Forecast } from '../contracts';
import { hazardsFor } from './hazards';
import { solarAltitude } from './sun';
import { forecastTable, lerpAngle, lerpNullable, nearestPoint, stopPoint, type ForecastTable } from './table';

/** Hour indices for a time inside the table: [i, i1] for interpolation with weight f, and k for hourly sums. */
export function hourIndex(table: ForecastTable, time: number): { i: number; i1: number; f: number; k: number } {
  const x = (time - table.t0) / 3600;
  const last = table.nHours - 1;
  let i = Math.floor(x);
  if (i >= last) i = Math.max(0, last - 1);
  const i1 = Math.min(i + 1, last);
  const f = i1 === i ? 0 : Math.min(1, Math.max(0, x - i));
  const k = Math.min(last, Math.max(0, Math.ceil(x)));
  return { i, i1, f, k };
}

/**
 * The forecast point a stop reads: its own point (the first of `stopIds` the
 * forecast has, see conditionsAt), else the point nearest in distance.
 */
export function readPoint(t: ForecastTable, distM: number, stopIds: readonly (string | undefined)[] = []): number {
  const own = stopPoint(t, stopIds);
  return own >= 0 ? own : nearestPoint(t, distM);
}

/**
 * Temperature and gust of forecast point `p` at `time`, with exactly the
 * arithmetic of conditionsAt (so the very same numbers), written into `out`.
 * False outside [first forecast hour, horizon], where conditionsAt gives
 * nothing. Allocation-free apart from hourIndex: the departure ranking calls
 * it for every stop of every departure.
 */
export function tempGustAt(t: ForecastTable, p: number, time: number, out: { temp: number; gust: number }): boolean {
  if (!(time >= t.t0 && time <= t.horizon)) return false;
  const { i, i1, f } = hourIndex(t, time);
  const base = p * t.nHours;
  const a = base + i;
  const b = base + i1;
  out.temp = t.temp[a] + (t.temp[b] - t.temp[a]) * f;
  out.gust = t.gust[a] + (t.gust[b] - t.gust[a]) * f;
  return true;
}

/** Position between forecast points, interpolated by distance (points lie on the route). */
function positionBetweenPoints(table: ForecastTable, distM: number): { lat: number; lon: number } {
  const n = table.nPoints;
  const d = table.dist;
  if (n === 1 || distM <= d[0]) return { lat: table.lat[0], lon: table.lon[0] };
  if (distM >= d[n - 1]) return { lat: table.lat[n - 1], lon: table.lon[n - 1] };
  let j = 1;
  while (d[j] < distM) j++;
  const span = d[j] - d[j - 1];
  const f = span > 0 ? (distM - d[j - 1]) / span : 0;
  return {
    lat: table.lat[j - 1] + (table.lat[j] - table.lat[j - 1]) * f,
    lon: table.lon[j - 1] + (table.lon[j] - table.lon[j - 1]) * f,
  };
}

/**
 * Conditions at distance distM along the route at the given time, or
 * undefined outside [first forecast hour, horizon]. Pass `at` with the exact
 * route position when known (used for the solar altitude); otherwise it is
 * interpolated between the forecast points. `stopIds`: the stop's own
 * point is the first of these the forecast has (a place id, then
 * START_STOP_ID / END_STOP_ID); without one, the nearest point.
 */
export function conditionsAt(
  forecast: Forecast,
  distM: number,
  time: number,
  at?: { lat: number; lon: number },
  stopIds: readonly (string | undefined)[] = [],
): Conditions | undefined {
  const t = forecastTable(forecast);
  if (!(time >= t.t0 && time <= t.horizon)) return undefined;
  const { i, i1, f, k } = hourIndex(t, time);
  const base = readPoint(t, distM, stopIds) * t.nHours;
  const a = base + i;
  const b = base + i1;
  const lin = (arr: Float64Array) => arr[a] + (arr[b] - arr[a]) * f;
  const visibility = lerpNullable(t.visibility[a], t.visibility[b], f);
  const snowDepth = lerpNullable(t.snowDepth[a], t.snowDepth[b], f);
  const pos = at ?? positionBetweenPoints(t, distM);
  const c: Omit<Conditions, 'hazards'> = {
    time,
    temp: lin(t.temp),
    feels: lin(t.feels),
    wind: lin(t.wind),
    gust: lin(t.gust),
    windDir: lerpAngle(t.windDir[a], t.windDir[b], f),
    snowfall: t.snowfall[base + k],
    precip: t.precip[base + k],
    code: t.code[base + k],
    visibility: visibility === visibility ? visibility : null,
    snowDepth: snowDepth === snowDepth ? snowDepth : null,
    sunAltitude: solarAltitude(pos.lat, pos.lon, time),
  };
  return { ...c, hazards: hazardsFor(c) };
}
