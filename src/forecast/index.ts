/**
 * Forecast and trip timeline engine. Pure functions plus one fetch.
 */
export { samplePoints, positionAt, nominalTimeAt, type SamplePoint } from './sample';
export {
  fetchForecast,
  parseForecast,
  forecastUrl,
  ForecastError,
  OPEN_METEO_FORECAST_URL,
  DEFAULT_FORECAST_DAYS,
  type ForecastErrorKind,
  type FetchForecastOptions,
} from './openMeteo';
export {
  solarAltitude,
  sunEvents,
  SUNRISE_ALTITUDE_DEG,
  CIVIL_TWILIGHT_ALTITUDE_DEG,
  type SunEvents,
} from './sun';
export { HAZARD_THRESHOLDS, HAZARD_ORDER, hazardsFor } from './hazards';
export { conditionsAt } from './conditions';
export { planTrip, type PlanTripInput } from './timeline';
export { STOP_MAX_OFFSET_M, FUEL_FALLBACK_LABEL, fuelLabel } from './stops';
export { SAMPLE_STEP_M, SAMPLE_MAX_DRIVE_S } from './evaluate';
export {
  rankDepartures,
  bestDepartures,
  DEPARTURE_SCORE,
  BEST_DEPARTURES_MIN_GAP_S,
  type RankDeparturesInput,
} from './departures';
