/**
 * Test helpers: synthetic routes and forecasts. Test-only; never imported by
 * shipped code.
 */
import type { AlongItem, Forecast, FuelStation, HourlySeries, Place, PlaceKind, Route } from '../../contracts';
import { haversineM } from '../../lib/geo';
import { parseForecast } from '../openMeteo';
import type { SamplePoint } from '../sample';
import fixture from './open-meteo-ub-moron.json';

/** The 12 points of the recorded request, in order (lat, lon). */
export const UB_MORON_POINTS: [number, number][] = [
  [47.918, 106.917],
  [47.92, 106.45],
  [47.9, 105.85],
  [47.87, 105.25],
  [48.05, 104.85],
  [48.25, 104.4],
  [48.5, 103.95],
  [48.81, 103.53],
  [49.0, 102.9],
  [49.2, 102.1],
  [49.45, 101.2],
  [49.64, 100.16],
];

/** First hour of the fixture: 2026-12-06T00:00Z. */
export const FIXTURE_T0 = 1796515200;
/** Last hour of the fixture: 2026-12-09T23:00Z. */
export const FIXTURE_HORIZON = FIXTURE_T0 + 95 * 3600;

export interface TestRoute {
  route: Route;
  /** Distance along the route of each waypoint. */
  waypointDistM: number[];
}

/**
 * A straight-legged route through the waypoints with a vertex about every
 * vertexSpacingM, driven at speedsKmh[leg] (or the last given speed).
 */
export function makeRoute(waypoints: [number, number][], vertexSpacingM = 500, speedsKmh: number[] = [70]): TestRoute {
  const lons: number[] = [];
  const lats: number[] = [];
  const cumD: number[] = [];
  const cumT: number[] = [];
  const waypointDistM: number[] = [0];
  const segments: Route['segments'] = [];
  lats.push(waypoints[0][0]);
  lons.push(waypoints[0][1]);
  cumD.push(0);
  cumT.push(0);
  for (let leg = 0; leg < waypoints.length - 1; leg++) {
    const [aLat, aLon] = waypoints[leg];
    const [bLat, bLon] = waypoints[leg + 1];
    const legM = haversineM(aLat, aLon, bLat, bLon);
    const steps = Math.max(1, Math.round(legM / vertexSpacingM));
    const speed = (speedsKmh[Math.min(leg, speedsKmh.length - 1)] * 1000) / 3600;
    const startIdx = lats.length - 1;
    const startD = cumD[cumD.length - 1];
    const startT = cumT[cumT.length - 1];
    for (let s = 1; s <= steps; s++) {
      const lat = aLat + ((bLat - aLat) * s) / steps;
      const lon = aLon + ((bLon - aLon) * s) / steps;
      const d = haversineM(lats[lats.length - 1], lons[lons.length - 1], lat, lon);
      lats.push(lat);
      lons.push(lon);
      cumD.push(cumD[cumD.length - 1] + d);
      cumT.push(cumT[cumT.length - 1] + d / speed);
    }
    waypointDistM.push(cumD[cumD.length - 1]);
    segments.push({
      startIdx,
      endIdx: lats.length - 1,
      roadClass: 1,
      surface: 'paved',
      distanceM: cumD[cumD.length - 1] - startD,
      durationS: cumT[cumT.length - 1] - startT,
    });
  }
  const coords = new Float64Array(lats.length * 2);
  for (let i = 0; i < lats.length; i++) {
    coords[2 * i] = lons[i];
    coords[2 * i + 1] = lats[i];
  }
  const distanceM = cumD[cumD.length - 1];
  return {
    route: {
      profile: 'fastest',
      distanceM,
      durationS: cumT[cumT.length - 1],
      coords,
      cumDistM: Float64Array.from(cumD),
      cumTimeS: Float64Array.from(cumT),
      segments,
      surfaceM: { paved: distanceM, unpaved: 0, unknown: 0 },
      snap: { fromM: 0, toM: 0 },
      bbox: [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)],
    },
    waypointDistM,
  };
}

/** The UB → Мөрөн test route with the recorded forecast attached to its waypoints. */
export function ubMoron(speedsKmh: number[] = [70]): TestRoute & { points: SamplePoint[]; forecast: Forecast } {
  const r = makeRoute(UB_MORON_POINTS, 500, speedsKmh);
  const points = UB_MORON_POINTS.map(([lat, lon], i) => ({ lat, lon, distM: r.waypointDistM[i] }));
  return { ...r, points, forecast: parseForecast(fixture, points, FIXTURE_T0 + 20 * 3600) };
}

export interface SyntheticHour {
  temp?: number;
  gust?: number;
  snowfall?: number;
  visibility?: number | null;
  snowDepth?: number | null;
}

/**
 * A hand-made forecast: `points` at the given distances, `hours` hourly
 * steps from t0, values from `at(pointIndex, hourIndex)` over mild defaults.
 */
export function syntheticForecast(
  points: SamplePoint[],
  t0: number,
  hours: number,
  at: (p: number, h: number) => SyntheticHour = () => ({}),
): Forecast {
  return {
    fetchedAt: t0,
    source: 'open-meteo',
    horizon: t0 + (hours - 1) * 3600,
    points: points.map((pt, p) => {
      const hourly: HourlySeries = {
        time: [],
        temp: [],
        feels: [],
        wind: [],
        gust: [],
        windDir: [],
        snowfall: [],
        precip: [],
        code: [],
        visibility: [],
        snowDepth: [],
      };
      for (let h = 0; h < hours; h++) {
        const v = at(p, h);
        const temp = v.temp ?? -10;
        const snowfall = v.snowfall ?? 0;
        hourly.time.push(t0 + h * 3600);
        hourly.temp.push(temp);
        hourly.feels.push(temp - 4);
        hourly.wind.push((v.gust ?? 4) / 1.6);
        hourly.gust.push(v.gust ?? 4);
        hourly.windDir.push(270);
        hourly.snowfall.push(snowfall);
        hourly.precip.push(snowfall / 7);
        hourly.code.push(snowfall > 0 ? 73 : 0);
        hourly.visibility.push(v.visibility === undefined ? 20000 : v.visibility);
        hourly.snowDepth.push(v.snowDepth === undefined ? 0 : v.snowDepth);
      }
      return { lat: pt.lat, lon: pt.lon, distM: pt.distM, elevation: 1300, hourly, ...(pt.stopId ? { stopId: pt.stopId } : {}) };
    }),
  };
}

let nextId = 1;

export function place(
  name: string,
  kind: PlaceKind,
  distM: number,
  offsetM = 100,
  extra: Partial<Place> = {},
): AlongItem<Place> {
  return {
    item: { id: `n${nextId++}`, name, kind, lat: 48, lon: 105, rank: 1, node: 0, snapM: 0, ...extra },
    distM,
    offsetM,
  };
}

export function station(distM: number, offsetM = 50, extra: Partial<FuelStation> = {}): AlongItem<FuelStation> {
  return { item: { id: `n${nextId++}`, lat: 48, lon: 105, ...extra }, distM, offsetM };
}
