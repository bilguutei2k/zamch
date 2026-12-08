/**
 * Weather at a point of the route and a moment, from the forecast.
 *
 * - Place: the forecast sample point nearest in distance along the route.
 *   Sample points are about 50 km apart (further on very long routes, see
 *   samplePoints) and each is the model's forecast for that place and its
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
import { forecastTable, lerpAngle, lerpNullable, nearestPoint, type ForecastTable } from './table';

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
 * interpolated between the forecast points.
 */
export function conditionsAt(
  forecast: Forecast,
  distM: number,
  time: number,
  at?: { lat: number; lon: number },
): Conditions | undefined {
  const t = forecastTable(forecast);
  if (!(time >= t.t0 && time <= t.horizon)) return undefined;
  const { i, i1, f, k } = hourIndex(t, time);
  const base = nearestPoint(t, distM) * t.nHours;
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
