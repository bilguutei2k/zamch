# Forecast fixtures

## `open-meteo-ub-moron.json`

A real, unmodified Open-Meteo forecast response for 12 points along the
Улаанбаатар → Лүн → Булган → Мөрөн corridor (approximate road positions).

- Recorded: 2026-12-06T20:22:49Z (HTTP 200, `X-RateLimit-Cost: 12.0`).
- Request:

```
https://api.open-meteo.com/v1/forecast?latitude=47.918,47.92,47.9,47.87,48.05,48.25,48.5,48.81,49.0,49.2,49.45,49.64&longitude=106.917,106.45,105.85,105.25,104.85,104.4,103.95,103.53,102.9,102.1,101.2,100.16&hourly=temperature_2m,apparent_temperature,wind_speed_10m,wind_gusts_10m,wind_direction_10m,snowfall,precipitation,weather_code,visibility,snow_depth&timeformat=unixtime&wind_speed_unit=ms&forecast_days=4&timezone=GMT
```

| # | Requested lat, lon | Near |
| --- | --- | --- |
| 0 | 47.918, 106.917 | Улаанбаатар |
| 1 | 47.92, 106.45 | west of the city |
| 2 | 47.90, 105.85 | |
| 3 | 47.87, 105.25 | Лүн |
| 4 | 48.05, 104.85 | |
| 5 | 48.25, 104.40 | |
| 6 | 48.50, 103.95 | |
| 7 | 48.81, 103.53 | Булган |
| 8 | 49.00, 102.90 | |
| 9 | 49.20, 102.10 | |
| 10 | 49.45, 101.20 | |
| 11 | 49.64, 100.16 | Мөрөн |

What the response showed (default `best_match` model):

- A JSON array of 12 objects, in request order. A single-location request
  returns one object, not an array.
- 96 hourly steps from 2026-12-06T00:00Z to 2026-12-09T23:00Z for every point.
- No nulls at all, including `visibility` and `snow_depth`. The same was true
  for a 16-day request. With `models=ecmwf_ifs025` instead, `visibility` is
  null for every hour, so the parser keeps those two fields nullable.
- Temperatures −36.1 … −11.8 °C, gusts up to 8.6 m/s, no snowfall, visibility
  down to 640 m in fog (weather code 45) around Лүн.
- The coordinates in the response are the model grid cell (e.g. 47.90861,
  106.86567 for Улаанбаатар), not the requested point. The `elevation`,
  though, is for the requested point: Open-Meteo takes it from a 90 m
  digital elevation model and adjusts the temperature to it (an independent
  SRTM lookup agrees within about 10 m). The app keeps the requested point.
- Recorded with `forecast_days=4`; the app now asks for 5 days (see
  `DEFAULT_FORECAST_DAYS`), so tests that need the full look-ahead use a
  synthetic response of the same shape (`openMeteo.test.ts`).
- Errors are HTTP 400 with `{"error":true,"reason":"…"}`.

Tests build a synthetic `Route` through these 12 points
(`route.ts`) and use this response as its forecast.
