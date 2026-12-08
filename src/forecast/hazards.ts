/**
 * Hazard thresholds and classification. One source of truth: the trip
 * timeline, the departure ranking and the About page all use these numbers.
 *
 * The values are Замч's own driving thresholds applied to *model* values
 * (Open-Meteo, hourly, grid cells of several kilometres). They are informed by
 * NAMEM (ЦУОШГ) warning practice and WMO / national-service definitions, but
 * they are not NAMEM's official warning criteria and never replace its
 * warnings. Grid models smooth out local extremes (valley cold pools, gusts in
 * passes), so several thresholds sit below the official ones on purpose.
 */
import type { Conditions, Hazard, HazardKind } from '../contracts';

export const HAZARD_THRESHOLDS = {
  /**
   * Air temperature at 2 m, °C, at or below.
   * −30 °C: Environment Canada's wind-chill bands put −28…−39 at "high risk:
   * exposed skin can freeze in 10 to 30 minutes"; a breakdown or a stuck
   * vehicle becomes a danger to people, and diesel without winter additives
   * gels. −38 °C: with even a light wind the wind chill falls below −40
   * ("very high risk: 5 to 10 minutes").
   */
  cold: { tempC: -30, severeTempC: -38 },
  /**
   * Wind gusts at 10 m, m/s, at or above.
   * NAMEM's public warnings treat 18–24 m/s as dangerous wind
   * («хүчтэй салхи, аюултай үзэгдэл») and 24–28 m/s and above as disastrous.
   * We warn earlier, at 15 m/s gusts (about Beaufort 7 in a gust), because
   * model gusts are smoothed, light and high-sided vehicles are affected, and
   * on unpaved roads dust or snow is lifted. 20 m/s is roughly NAMEM's
   * dangerous level.
   */
  wind: { gustMs: 15, severeGustMs: 20 },
  /**
   * Snowfall, cm in the hour, at or above. Open-Meteo snowfall is depth of
   * fresh snow (about 7 × the water equivalent in mm). 0.3 cm/h is light but
   * steady snow that covers the road surface; 1 cm/h is moderate to heavy
   * snow with poor visibility and the road soon unploughed.
   */
  snow: { cmPerHour: 0.3, severeCmPerHour: 1.0 },
  /**
   * Blizzard (цасан шуурга): wind with falling snow, or wind lifting snow that
   * already lies on the ground. Conditions (either is enough):
   * - falling snow ≥ fallingSnowCmPerHour with gusts ≥ gustMs, or
   * - lying snow ≥ lyingSnowM with gusts ≥ lyingSnowGustMs.
   * For comparison, the US NWS blizzard definition uses sustained wind or
   * frequent gusts ≥ 15.6 m/s with falling or blowing snow. Dry snow on the
   * open steppe drifts at lower winds: Li & Pomeroy (1997) measured
   * blowing-snow thresholds of 4–11 m/s mean wind at 10 m (7.7 m/s on
   * average for dry snow). A 17 m/s gust is roughly 10–11 m/s mean wind,
   * the upper end of that range, so old wind-packed snow is not flagged on
   * every breezy day. Severe at gusts ≥ severeGustMs, or when the falling
   * snow alone is at the severe snowfall threshold (a blizzard is never
   * reported as less severe than the snowfall it replaces).
   */
  blizzard: { gustMs: 12, fallingSnowCmPerHour: 0.1, lyingSnowM: 0.03, lyingSnowGustMs: 17, severeGustMs: 20 },
  /**
   * Visibility, m, below. 1000 m is the WMO definition of fog (visibility
   * under 1 km). Below 200 m the distance seen is about the stopping distance
   * from 80 km/h on snow or ice. Only used when the model provides visibility.
   */
  visibility: { m: 1000, severeM: 200 },
  /** Sun below −6°: after civil dusk and before civil dawn. */
  dark: { sunAltitudeDeg: -6 },
} as const;

/** Display and ranking priority, most serious kind first. */
export const HAZARD_ORDER: readonly HazardKind[] = ['blizzard', 'visibility', 'snow', 'wind', 'cold', 'dark'];

/* Bit flags, shared with the fast evaluation in timeline.ts. */
export const H_COLD = 1;
export const H_COLD_SEVERE = 2;
export const H_WIND = 4;
export const H_WIND_SEVERE = 8;
export const H_SNOW = 16;
export const H_SNOW_SEVERE = 32;
export const H_BLIZZARD = 64;
export const H_BLIZZARD_SEVERE = 128;
export const H_VISIBILITY = 256;
export const H_VISIBILITY_SEVERE = 512;
export const H_DARK = 1024;
export const H_ANY_SEVERE = H_COLD_SEVERE | H_WIND_SEVERE | H_SNOW_SEVERE | H_BLIZZARD_SEVERE | H_VISIBILITY_SEVERE;

/** Base bit (the severe bit is always base << 1) for each kind. */
export const HAZARD_BIT: Readonly<Record<HazardKind, number>> = {
  cold: H_COLD,
  wind: H_WIND,
  snow: H_SNOW,
  blizzard: H_BLIZZARD,
  visibility: H_VISIBILITY,
  dark: H_DARK,
};

const T = HAZARD_THRESHOLDS;

/**
 * Hazards are judged on the values as the app shows them
 * (src/lib/format.ts), so a chip never disagrees with the number beside it:
 * −29.6 °C is shown as «−30°» and is cold; a 14.5 m/s gust is shown as
 * «15 м/с» and is wind. Steps: temperature 1 °C, gusts 1 m/s, snowfall
 * 0.1 cm, visibility 50 m (below 1 km, where it can be a hazard). Rounding
 * is Math.round, as in format.ts. Lying snow is not shown and is compared
 * as given.
 */
export const HAZARD_ROUNDING = { tempC: 1, gustMs: 1, snowCm: 0.1, visibilityM: 50 } as const;

/** Temperature as shown: whole °C. */
export function shownTemp(c: number): number {
  return Math.round(c);
}
/** Gust as shown: whole m/s. */
export function shownGust(ms: number): number {
  return Math.round(ms);
}
/** Snowfall as shown: 0.1 cm. */
export function shownSnowfall(cm: number): number {
  return Math.round(cm * 10) / 10;
}
/** Visibility below 1 km as shown: 50 m steps. */
export function shownVisibility(m: number): number {
  return Math.round(m / 50) * 50;
}

/**
 * Weather hazards as bit flags, from model values (rounded here as shown).
 * Missing values are NaN (every comparison with NaN is false, so a missing
 * field never raises a hazard).
 */
export function weatherMask(
  rawTemp: number,
  rawGust: number,
  rawSnowfall: number,
  snowDepthM: number,
  rawVisibilityM: number,
): number {
  const temp = Math.round(rawTemp);
  const gust = Math.round(rawGust);
  const snowfall = Math.round(rawSnowfall * 10) / 10;
  const visibilityM = Math.round(rawVisibilityM / 50) * 50;
  let m = 0;
  if (temp <= T.cold.tempC) m |= temp <= T.cold.severeTempC ? H_COLD | H_COLD_SEVERE : H_COLD;
  if (gust >= T.wind.gustMs) m |= gust >= T.wind.severeGustMs ? H_WIND | H_WIND_SEVERE : H_WIND;
  const blizzard =
    (snowfall >= T.blizzard.fallingSnowCmPerHour && gust >= T.blizzard.gustMs) ||
    (snowDepthM >= T.blizzard.lyingSnowM && gust >= T.blizzard.lyingSnowGustMs);
  if (blizzard) {
    const severe = gust >= T.blizzard.severeGustMs || snowfall >= T.snow.severeCmPerHour;
    m |= severe ? H_BLIZZARD | H_BLIZZARD_SEVERE : H_BLIZZARD;
  } else if (snowfall >= T.snow.cmPerHour) {
    m |= snowfall >= T.snow.severeCmPerHour ? H_SNOW | H_SNOW_SEVERE : H_SNOW;
  }
  if (visibilityM < T.visibility.m) {
    m |= visibilityM < T.visibility.severeM ? H_VISIBILITY | H_VISIBILITY_SEVERE : H_VISIBILITY;
  }
  return m;
}

export function isDark(sunAltitudeDeg: number): boolean {
  return sunAltitudeDeg < T.dark.sunAltitudeDeg;
}

/** Converts bit flags to Hazard objects in HAZARD_ORDER. */
export function hazardsFromMask(mask: number): Hazard[] {
  const out: Hazard[] = [];
  for (const kind of HAZARD_ORDER) {
    const bit = HAZARD_BIT[kind];
    if (mask & bit) out.push({ kind, severe: (mask & (bit << 1)) !== 0 && kind !== 'dark' });
  }
  return out;
}

/** The hazards that apply at one place and moment. */
export function hazardsFor(c: Omit<Conditions, 'hazards'>): Hazard[] {
  let mask = weatherMask(c.temp, c.gust, c.snowfall, c.snowDepth ?? NaN, c.visibility ?? NaN);
  if (isDark(c.sunAltitude)) mask |= H_DARK;
  return hazardsFromMask(mask);
}
