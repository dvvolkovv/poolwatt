# Plan — threshold notifications (ТЗ §30)

Design: `docs/superpowers/specs/2026-12-02-threshold-alerts-design.md`.

- [x] Prisma: `AlertRule`, `AlertRuleEvent`, `AlertRuleKind`; migration
      `20261202144141_threshold_alerts`, applied to both databases.
- [x] `src/lib/alerts/rule-service.test.ts` — 18 cases: who may set what, the
      twenty-rule ceiling, a crossing fires once, re-arms after the value
      comes back, SoC in percent of capacity, a zone with no price is skipped,
      the letter is owed until sent, a failed send is retried, nobody is
      written to twice.
- [x] `src/lib/alerts/rule-service.ts` — create/list/delete/activate,
      `evaluateRules`, `notifyPendingRuleEvents`; every crossing writes an
      `AuditLog` entry.
- [x] The station console (§30) carries the block, next to the alarms:
      `src/components/listing/threshold-alerts.tsx`, actions in the console's
      own `actions.ts`.
- [x] Strings in English plus the ten complete dictionaries.
- [x] Worker: both passes inside the existing minute sweep, next to the
      alarms — a crossing is the same kind of news as a fault.
- [x] e2e `tests/e2e/threshold-alerts.spec.ts` — draw a line on the console,
      move the zone price through it, see the crossing; SoC in percent.
- [x] Tracker: O-3 done.
