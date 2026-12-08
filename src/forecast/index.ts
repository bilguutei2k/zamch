/**
 * Forecast and trip timeline engine. Pure functions plus one fetch.
 */
export {
  samplePoints,
  positionAt,
  nominalTimeAt,
  SAMPLE_SPACING_M,
  SAMPLE_MAX_POINTS,
  type SamplePoint,
  type SamplePointsOptions,
} from './sample';
export {
  fetchForecast,
  parseForecast,
  forecastUrl,
  retryAfterOf,
  ForecastError,
  OPEN_METEO_FORECAST_URL,
  DEFAULT_FORECAST_DAYS,
  DEFAULT_TIMEOUT_MS,
  CACHED_AT_HEADER,
  FALLBACK_HEADER,
  type ForecastErrorKind,
  type RateLimitWindow,
  type FetchedForecast,
  type FetchForecastOptions,
} from './openMeteo';
export {
  CACHE_FRESH_S,
  CACHE_STALE_S,
  CACHE_MAX_ENTRIES,
  CACHE_KEY_PREFIX,
  cellKey,
  type ForecastStorage,
} from './cache';
export {
  solarAltitude,
  sunEvents,
  SUNRISE_ALTITUDE_DEG,
  CIVIL_TWILIGHT_ALTITUDE_DEG,
  type SunEvents,
} from './sun';
export {
  HAZARD_THRESHOLDS,
  HAZARD_ROUNDING,
  HAZARD_ORDER,
  hazardsFor,
  shownTemp,
  shownGust,
  shownSnowfall,
  shownVisibility,
} from './hazards';
export { conditionsAt } from './conditions';
export { planTrip, type PlanTripInput, type PlannedTrip, type TripExtreme } from './timeline';
export { STOP_MAX_OFFSET_M, FUEL_FALLBACK_LABEL, fuelLabel, passDistances } from './stops';
export { SAMPLE_STEP_M, SAMPLE_MAX_DRIVE_S } from './evaluate';
export {
  rankDepartures,
  bestDepartures,
  DEPARTURE_SCORE,
  BEST_DEPARTURES_MIN_GAP_S,
  LONG_TRIP_S,
  type RankDeparturesInput,
} from './departures';
