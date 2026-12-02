
# A weather expectation for every reading — ТЗ §5, §30

Status: design, 2026-12-02.

## What is missing

§5 asks that a reading be validated against three things: the asset's rated
power, **weather data**, and the grid operator's figures. The first is in
(`minting.ts` refuses a reading above the plate rating); the third needs a
contract with a grid operator and is not ours to invent. The second half-works:
`minting.ts` already compares a reading to `expectedKwh` and sends it for review
when it falls more than 60 % below — but `expectedKwh` only ever arrives if the
*sender* puts it in the message. Nobody sends it, so in practice no reading is
ever checked against the weather.

§30 then asks for a notification "выработка ниже прогноза на X %", which cannot
exist at all without an expectation of our own.

## Decision

**Open-Meteo, hourly, for solar assets only.**

- No key, no account, no bill, free for non-commercial and commercial use with
  attribution. Nothing is invented: it is a real public forecast service, and
  the figures it returns are its own, not ours.
- `shortwave_radiation` (W/m²) at the asset's coordinates is what a PV array
  actually responds to. The expectation is
  `capacityKw × (radiation / 1000) × PERFORMANCE_RATIO × hours`, with
  `PERFORMANCE_RATIO = 0.8` — the usual allowance for inverter losses, heat,
  wiring and dirt. It is an expectation, not a promise: it decides whether a
  reading deserves a human's eyes, nothing more.
- **Wind and biogas get no expectation.** A wind power curve needs the turbine
  model, hub height and air density; a biogas plant does not depend on weather
  at all. Guessing here would be exactly the invention the playbook forbids, so
  those assets keep behaving as they do today.
- An asset with no coordinates gets no expectation either, and that is
  deliberate: §28 makes coordinates mandatory for an acceptance point, but a
  generation asset may legitimately have none yet.

## Model

```prisma
model WeatherExpectation {
  assetId       String
  intervalStart DateTime
  expectedKwh   Decimal
  radiationWm2  Decimal?
  source        String    // "open-meteo"
  fetchedAt     DateTime
  @@id([assetId, intervalStart])
}
```

Stored rather than fetched on demand: a reading is validated the moment it
lands, and an HTTP call inside ingestion would make telemetry depend on
somebody else's uptime. The worker fetches the next 48 hours once an hour; a
failed fetch leaves the last forecast in place, like the spot feed.

## How it is used

1. **Validation (§5).** `minting.ts` keeps its `expectedKwh` argument; the
   telemetry service fills it from the stored expectation when the sender did
   not send one. The sender's own figure wins — equipment that reports its own
   model knows better than our estimate.
2. **Notification (§30).** A new `AlertRuleKind.GENERATION_BELOW_FORECAST`,
   threshold in percent: fires when the last closed interval came in more than
   X % below the expectation. Same crossing/re-arm machinery as the price and
   charge thresholds, so there is one mental model, not three.

## Gate

None. There is no money, no licence and no personal data in a public weather
forecast, and no provider contract to sign. `OPEN_METEO_URL` is overridable so
tests never reach the network and a self-hosted instance stays possible.

## Tests

- `weather-expectation.test.ts` — the PV estimate at known radiation, zero at
  night, nothing for a wind asset, nothing without coordinates, a failed fetch
  leaves the previous forecast, re-fetching the same hour overwrites it.
- `minting.test.ts` — a reading well below a stored expectation becomes
  SUSPICIOUS; one near it stays VALID; the sender's own expectation wins.
- `rule-service.test.ts` — the generation rule fires on the closed interval
  and re-arms.
- The fetch itself is tested against a recorded Open-Meteo answer, like the
  ENTSO-E client: no test touches the network.
