# Threshold notifications — ТЗ §30 «Уведомления»

Status: design, 2026-12-02. Related: ТЗ §30, US-29 (already done for faults).

## What is missing

§30 lists five notifications a station owner gets. Three exist as
`AssetAlertKind`: a fault (`TELEMETRY_ANOMALY`), a lost link (`LINK_LOST`) and
an asset the operator stopped (`SUSPENDED`). Two of the remaining three are
ours to build; the third is not:

| §30 line | State |
| --- | --- |
| Авария или потеря связи с оборудованием | `AssetAlert`, US-29 |
| Выработка ниже прогноза на X % | нужен источник погоды — отдельная работа (O-5) |
| **Цена в зоне выше или ниже порога пользователя** | **нет** |
| **Накопитель заряжен или разряжен до порога** | **нет** |
| Выплата за проданную энергию зачислена на счёт | ждёт EMI: выплат на счёт нет |

Both missing ones have their data already: `GridZone.spotPrice` carries the
zone's reference price (refreshed hourly from ENTSO-E or set by the operator),
and `Asset.storedKwh / Asset.storageKwh` is the state of charge.

## Decision

**A threshold is a rule the person sets, and firing is a crossing.**

One table for both kinds, because they differ only in what is measured:

```prisma
enum AlertRuleKind { PRICE_ABOVE PRICE_BELOW SOC_ABOVE SOC_BELOW }

model AlertRule {
  id        String
  userId    String          // whose threshold it is — §30 says «порога пользователя»
  kind      AlertRuleKind
  zoneId    String?         // price rules
  assetId   String?         // storage rules
  threshold Decimal         // €/kWh for a price, percent for a charge
  active    Boolean  @default(true)
  // Условие, а не поток событий — то же решение, что у AssetAlert: пока цена
  // держится выше порога, письмо одно. Снова ниже — правило перевзводится.
  firing    Boolean  @default(false)
}

model AlertRuleEvent {
  ruleId, value, occurredAt, notifiedAt
}
```

Why a crossing and not a state: a zone price that sits above the threshold for
six hours is one piece of news, not three hundred and sixty letters. The
worker sets `firing` when the condition becomes true and clears it when the
value comes back, so the next crossing is a new letter. This is exactly how
`AssetAlert` already behaves for flapping equipment, and reusing the idea
keeps one mental model instead of two.

Why the event is a separate row: the letter is owed until it is sent. The
worker marks `notifiedAt` only after the mail goes out, so a provider outage
is retried on the next pass rather than swallowed — again the `AssetAlert`
pattern.

## Who may set what

- A price rule names a zone: every zone is public, and knowing that the Slovak
  price crossed 0,20 € reveals nothing about anybody.
- A storage rule names an asset, and only the owner of the asset's company may
  set it. Checked in the service, not on the page: the page is one caller.
- A person may hold at most twenty rules. Not a licence to be mean — a mail
  per crossing per rule is a mail bill, and twenty thresholds is far past what
  a human reads.

## Where it lives

The station console (§30) already shows the sale rules and the alarms, so the
thresholds belong next to them: one block, the storage rows only for a storage
asset, the price rows for the asset's zone. Rules the person set elsewhere are
listed there too, so nothing is set-and-forgotten invisibly.

## Delivery

Email, like the fault alarm, to the same verified addresses. Push is behind
`gates.pushOpen()` until the owner gets APNs and FCM keys, and the letter
says in plain words what crossed what, with the console's address.

## Tests

- `rule-service.test.ts` — a rule is created only by the owner of the asset;
  a foreign asset is refused; the twenty-rule ceiling; a deleted rule stops
  firing.
- `rule-evaluation.test.ts` — a price above the threshold fires once, keeps
  quiet while it stays there, re-arms after it falls and fires again; a
  storage asset at 95 % fires `SOC_ABOVE 90`; a rule whose asset has no
  storage capacity is never evaluated; `SOC_BELOW` against the reserve.
- `rule-notify.test.ts` — the letter is owed until sent; a failed send is
  retried; nothing is sent twice.
- e2e — set a threshold on the console, move the zone price past it, see the
  crossing on the console.
