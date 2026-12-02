# Plan — a weather expectation for every reading (ТЗ §5, §30)

Design: `docs/superpowers/specs/2026-12-02-weather-expectation-design.md`.

- [x] Prisma `WeatherExpectation` (asset + interval as the key); migration
      `20261202145556_weather_expectation`, applied to both databases.
- [x] `src/lib/weather/expectation-service.test.ts` — 11 cases: the PV estimate
      at known radiation, zero at night and for a negative figure, a quarter of
      an hour is a quarter of the expectation, the recorded Open-Meteo answer
      parsed, rubbish parsed as empty, nothing for wind or an asset with no
      coordinates, a second pass overwrites the same hour, a failed fetch
      leaves the previous forecast, an hour spread across 15-minute intervals.
      No case touches the network.
- [x] `src/lib/weather/expectation-service.ts` — `expectedKwhFor`,
      `parseRadiation`, `refreshExpectations`, `readExpectation`.
      `OPEN_METEO_URL` overridable.
- [x] Ingestion uses it: `telemetry-service.ts` fills `expectedKwh` from the
      stored expectation when the sender sent none, so §5's weather check
      finally fires on real readings. The sender's own figure still wins.
- [x] §30's sixth notification: `AlertRuleKind.GENERATION_BELOW_FORECAST`,
      threshold in percent of shortfall, evaluated on the last interval that
      has both a reading and an expectation. Only offered for a solar asset
      with coordinates — a threshold that can never fire is a lie.
- [x] Worker: `runWeatherRefresh` at :25 every hour.
- [x] Checked against the real service: 48 hours returned for Bratislava,
      December noon 234.8 W/m² → 1.878 kWh expected of a 10 kW array.
- [x] Tracker: O-5 done.
