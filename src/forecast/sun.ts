/**
 * Solar position after the NOAA Solar Calculator ("General Solar Position
 * Calculations", NOAA Global Monitoring Laboratory; equations from Jean Meeus,
 * Astronomical Algorithms). Accurate to well under a minute of time for
 * sunrise, sunset and twilight at Mongolia's latitudes, which is far finer
 * than the timeline needs.
 *
 * Altitudes are geometric (no refraction). Sunrise and sunset are the moments
 * the geometric altitude of the sun's centre is −0.833° (34′ of refraction
 * plus the 16′ semi-diameter), as in USNO and NOAA tables. Civil twilight
 * ends at −6°.
 */

const RAD = Math.PI / 180;
const DAY_S = 86400;

export const SUNRISE_ALTITUDE_DEG = -0.833;
export const CIVIL_TWILIGHT_ALTITUDE_DEG = -6;

export interface SolarParams {
  /** Solar declination, radians. */
  decl: number;
  /** Equation of time, minutes. */
  eqTimeMin: number;
}

/** Declination and equation of time at a moment (both vary slowly). */
export function solarParams(unixS: number): SolarParams {
  const jd = unixS / DAY_S + 2440587.5;
  const t = (jd - 2451545) / 36525;
  const l0 = (((280.46646 + t * (36000.76983 + t * 0.0003032)) % 360) + 360) % 360;
  const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const mr = m * RAD;
  const c =
    Math.sin(mr) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * mr) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * mr) * 0.000289;
  const trueLong = l0 + c;
  const omega = (125.04 - 1934.136 * t) * RAD;
  const lambda = (trueLong - 0.00569 - 0.00478 * Math.sin(omega)) * RAD;
  const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(omega)) * RAD;
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const y = Math.tan(eps / 2) ** 2;
  const l0r = l0 * RAD;
  const eqTime =
    y * Math.sin(2 * l0r) -
    2 * e * Math.sin(mr) +
    4 * e * y * Math.sin(mr) * Math.cos(2 * l0r) -
    0.5 * y * y * Math.sin(4 * l0r) -
    1.25 * e * e * Math.sin(2 * mr);
  return { decl, eqTimeMin: (4 * eqTime) / RAD };
}

/** Hour angle in radians from UTC time, equation of time and longitude. */
function hourAngle(unixS: number, eqTimeMin: number, lon: number): number {
  const utcMin = (((unixS % DAY_S) + DAY_S) % DAY_S) / 60;
  const trueSolarMin = utcMin + eqTimeMin + 4 * lon;
  return (trueSolarMin / 4 - 180) * RAD;
}

/** Geometric altitude of the sun's centre above the horizon, degrees. */
export function solarAltitude(lat: number, lon: number, unixS: number): number {
  const { decl, eqTimeMin } = solarParams(unixS);
  const phi = lat * RAD;
  const s =
    Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(hourAngle(unixS, eqTimeMin, lon));
  return Math.asin(Math.max(-1, Math.min(1, s))) / RAD;
}

export interface SunEvents {
  sunrise: number | null;
  sunset: number | null;
  /** Start of civil twilight (sun rising through −6°). */
  dawn: number | null;
  /** End of civil twilight (sun setting through −6°). */
  dusk: number | null;
}

const SCAN_STEP_S = 600;

/**
 * Sunrise, sunset and civil twilight within the 24 hours starting at
 * localDayStartUnix (for example startOfLocalDay(t) from lib/time). A value
 * is null when the event does not happen in that window (polar day or
 * night). Times are whole unix seconds.
 */
export function sunEvents(lat: number, lon: number, localDayStartUnix: number): SunEvents {
  const out: SunEvents = { sunrise: null, sunset: null, dawn: null, dusk: null };
  const alt = (t: number) => solarAltitude(lat, lon, t);
  let prevT = localDayStartUnix;
  let prevA = alt(prevT);
  for (let t = localDayStartUnix + SCAN_STEP_S; t <= localDayStartUnix + DAY_S; t += SCAN_STEP_S) {
    const end = Math.min(t, localDayStartUnix + DAY_S - 1);
    const a = alt(end);
    for (const [level, rising, setting] of [
      [SUNRISE_ALTITUDE_DEG, 'sunrise', 'sunset'],
      [CIVIL_TWILIGHT_ALTITUDE_DEG, 'dawn', 'dusk'],
    ] as const) {
      if (prevA < level && a >= level && out[rising] === null) out[rising] = crossing(alt, prevT, end, level);
      // The last setting in the window wins (there is only one at these latitudes).
      if (prevA >= level && a < level) out[setting] = crossing(alt, prevT, end, level);
    }
    prevT = end;
    prevA = a;
  }
  return out;
}

/** Bisection for the moment alt(t) crosses level between a and b, to the second. */
function crossing(alt: (t: number) => number, a: number, b: number, level: number): number {
  const rising = alt(a) < level;
  let lo = a;
  let hi = b;
  while (hi - lo > 1) {
    const mid = (lo + hi) / 2;
    if (alt(mid) < level === rising) lo = mid;
    else hi = mid;
  }
  return Math.round((lo + hi) / 2);
}

/**
 * Fast repeated altitude tests over a time window: declination and equation
 * of time are tabulated hourly and interpolated (error ≪ 0.01°), leaving one
 * cosine per evaluation. Used by the trip timeline and departure ranking.
 */
export class SunTable {
  private readonly base: number;
  private readonly dayBase: number;
  private readonly sinDecl: Float64Array;
  private readonly cosDecl: Float64Array;
  private readonly eqTime: Float64Array;

  constructor(fromS: number, toS: number) {
    this.base = Math.floor(fromS / 3600) * 3600;
    this.dayBase = Math.floor(fromS / DAY_S) * DAY_S;
    const n = Math.max(2, Math.ceil((toS - this.base) / 3600) + 2);
    this.sinDecl = new Float64Array(n);
    this.cosDecl = new Float64Array(n);
    this.eqTime = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = solarParams(this.base + i * 3600);
      this.sinDecl[i] = Math.sin(p.decl);
      this.cosDecl[i] = Math.cos(p.decl);
      this.eqTime[i] = p.eqTimeMin;
    }
  }

  /** sin(altitude) at a position given by sin/cos of its latitude and its longitude. */
  sinAltitude(sinLat: number, cosLat: number, lon: number, unixS: number): number {
    const x = (unixS - this.base) / 3600;
    const i = Math.floor(x);
    if (i < 0 || i >= this.sinDecl.length - 1) {
      const p = solarParams(unixS);
      return sinLat * Math.sin(p.decl) + cosLat * Math.cos(p.decl) * Math.cos(hourAngle(unixS, p.eqTimeMin, lon));
    }
    const f = x - i;
    const sd = this.sinDecl[i] + (this.sinDecl[i + 1] - this.sinDecl[i]) * f;
    const cd = this.cosDecl[i] + (this.cosDecl[i + 1] - this.cosDecl[i]) * f;
    const eq = this.eqTime[i] + (this.eqTime[i + 1] - this.eqTime[i]) * f;
    // Hour angle without a modulo: cos is periodic, and minutes are counted
    // from a UTC midnight near the table start so the argument stays small.
    const ha = ((unixS - this.dayBase) / 240 + eq / 4 + lon - 180) * RAD;
    return sinLat * sd + cosLat * cd * Math.cos(ha);
  }
}
