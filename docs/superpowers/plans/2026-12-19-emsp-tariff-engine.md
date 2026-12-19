# Ядро шлюза eMSP: тарифный движок и машина состояний — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** построить ту часть этапа 1 единого ТЗ, которая не зависит от хаба —
расчёт цены из тарифа CPO, расчёт до старта с наценкой и предавторизацией и
машину состояний роумингового сеанса, — а всё, что ходит к Hubject, закрыть
новым гейтом.

**Architecture:** четыре независимых модуля в `src/lib/emsp/`, все — чистые
функции без базы и без сети. `tariff.ts` считает цену по периодам зарядки из
тарифа формы OCPI 2.2.1, `quote.ts` строит расчёт до старта (ориентир,
наценка, холд, срок), `session-state.ts` — переходы и таймауты,
`payment-port.ts` — только тип интерфейса к эквайрингу. Гейт
`hubRoamingOpen` живёт в общем `gates.ts`, модуль ядра `hubRoaming`
переводится с «не построено» на него.

**Tech Stack:** TypeScript, vitest, существующие `roundMoney`/`ceilMoney` из
`src/lib/exchange/precision.ts`, `Intl.DateTimeFormat` для часового пояса
станции.

Спецификация: `docs/superpowers/specs/2026-12-19-emsp-tariff-engine-design.md`.

---

## Файлы

- Создать: `src/lib/emsp/tariff.ts` — типы тарифа CPO и `priceTariff`.
- Создать: `src/lib/emsp/tariff.test.ts` — 12 примеров с ручными суммами.
- Создать: `src/lib/emsp/quote.ts` — ориентир, наценка, холд, срок.
- Создать: `src/lib/emsp/quote.test.ts`.
- Создать: `src/lib/emsp/session-state.ts` — машина состояний.
- Создать: `src/lib/emsp/session-state.test.ts`.
- Создать: `src/lib/emsp/payment-port.ts` — тип интерфейса к эквайрингу.
- Изменить: `src/lib/exchange/gates.ts` — гейт `hubRoamingOpen`.
- Изменить: `src/lib/exchange/gates.test.ts` — случаи гейта.
- Изменить: `src/lib/core/modules.ts` — `hubRoaming` за гейтом.
- Изменить: `src/lib/core/modules.test.ts` — случай на это.

Тесты гоняются так (без базы они и так не ходят, но правило дома одно):

```bash
cd ~/poolwatt && POOLWATT_TESTS_NETWORK=1 NODE_ENV=test \
  DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' \
  | sed 's|/poolwatt?|/poolwatt_test?|')" ./node_modules/.bin/vitest run src/lib/emsp
```

---

### Задача 1: гейт `hubRoamingOpen`

**Files:**
- Modify: `src/lib/exchange/gates.ts` (в конец файла)
- Test: `src/lib/exchange/gates.test.ts`

- [x] **Шаг 1: падающий тест**

```ts
describe("hubRoamingOpen", () => {
  const full = {
    HUB_ROAMING: "open",
    EMSP_PROVIDER_ID: "SK-PWT",
    HUB_OICP_URL: "https://service.hubject.com",
    HUB_OICP_TOKEN: "t",
  };
  it("открыт при всех трёх ответах", () => {
    expect(hubRoamingOpen(full)).toBe(true);
  });
  it("закрыт без слова владельца", () => {
    expect(hubRoamingOpen({ ...full, HUB_ROAMING: undefined })).toBe(false);
  });
  it("закрыт без адреса хаба", () => {
    expect(hubRoamingOpen({ ...full, HUB_OICP_URL: "  " })).toBe(false);
  });
  it("закрыт без учётных данных", () => {
    expect(hubRoamingOpen({ ...full, HUB_OICP_TOKEN: undefined })).toBe(false);
  });
  it("заглушка вместо ID провайдера гейт не открывает", () => {
    expect(hubRoamingOpen({ ...full, EMSP_PROVIDER_ID: "PROVIDER" })).toBe(false);
    expect(hubRoamingOpen({ ...full, EMSP_PROVIDER_ID: "SK-xxx" })).toBe(false);
  });
});
```

- [x] **Шаг 2: прогон — падает** на `hubRoamingOpen is not a function`.

- [x] **Шаг 3: реализация**

```ts
/** Формат ID провайдера мобильности: `SK-PWT`. */
const PROVIDER_ID_RE = /^[A-Z]{2}-[A-Z0-9]{3}$/;

export function hubRoamingOpen(env: Env = process.env): boolean {
  return (
    env.HUB_ROAMING === "open" &&
    PROVIDER_ID_RE.test(env.EMSP_PROVIDER_ID?.trim() ?? "") &&
    Boolean(env.HUB_OICP_URL?.trim()) &&
    Boolean(env.HUB_OICP_TOKEN?.trim())
  );
}

export function assertHubRoamingOpen(env: Env = process.env): void {
  if (!hubRoamingOpen(env)) {
    throw new FeatureClosedError(
      "Роуминг через хаб не подключён: нет ID провайдера, договора с Hubject и учётных данных",
    );
  }
}
```

С комментарием над функцией из спецификации: что значит закрыто, чего не
значит и почему ID проверяется формой.

- [x] **Шаг 4: прогон — зелено.**

- [x] **Шаг 5: модуль ядра за гейтом**

В `src/lib/core/modules.ts`: импорт `hubRoamingOpen`, строка модуля —
`hubRoaming: { stage: 1, global: hubRoamingOpen, title: "Роуминг через хаб" }`.
Случай в `modules.test.ts`:

```ts
it("hubRoaming идёт за гейтом и не открывается страной", () => {
  expect(moduleEnabled("hubRoaming", { country: "SK" }, {})).toBe(false);
  expect(
    moduleEnabled("hubRoaming", { country: "SK" }, {
      HUB_ROAMING: "open",
      EMSP_PROVIDER_ID: "SK-PWT",
      HUB_OICP_URL: "https://h",
      HUB_OICP_TOKEN: "t",
      MODULE_HUB_ROAMING_COUNTRIES: "SK",
    }),
  ).toBe(true);
});
```

- [x] **Шаг 6: коммит**

```bash
git add src/lib/exchange/gates.ts src/lib/exchange/gates.test.ts \
  src/lib/core/modules.ts src/lib/core/modules.test.ts
git commit -m "feat(emsp): гейт роуминга через хаб — три ответа сразу"
```

---

### Задача 2: типы тарифа и расчёт только по энергии

**Files:**
- Create: `src/lib/emsp/tariff.ts`
- Test: `src/lib/emsp/tariff.test.ts`

- [x] **Шаг 1: падающий тест**

```ts
import { describe, it, expect } from "vitest";
import { priceTariff, TariffUnknownError, type CpoTariff } from "./tariff";

const energyOnly: CpoTariff = {
  id: "t-energy",
  currency: "EUR",
  timeZone: "Europe/Bratislava",
  elements: [{ priceComponents: [{ type: "ENERGY", price: 0.39 }] }],
};

it("считает одну энергию", () => {
  const out = priceTariff(energyOnly, [
    { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 23.456, durationSec: 1800 },
  ]);
  // 23.456 × 0.39 = 9.14784 → 9.15
  expect(out.cpoTotal).toBe(9.15);
  expect(out.lines).toHaveLength(1);
  expect(out.lines[0]).toMatchObject({ type: "ENERGY", quantity: 23.456, unitPrice: 0.39, amount: 9.15 });
  expect(out.vatAmount).toBeNull();
});

it("тариф без элементов — отказ", () => {
  expect(() => priceTariff({ ...energyOnly, elements: [] }, [])).toThrow(TariffUnknownError);
});

it("валюта не ISO 4217 — отказ", () => {
  expect(() => priceTariff({ ...energyOnly, currency: "euro" }, [
    { startedAt: new Date(), energyKwh: 1, durationSec: 60 },
  ])).toThrow(TariffUnknownError);
});
```

- [x] **Шаг 2: прогон — падает** (модуля нет).

- [x] **Шаг 3: реализация** — типы из спецификации (`PriceComponentType`,
`PriceComponent`, `TariffRestrictions`, `TariffElement`, `CpoTariff`,
`ChargingPeriod`, `PriceBreakdown`), класс `TariffUnknownError extends Error`
и `priceTariff(tariff, periods)`:

1. проверить валюту `/^[A-Z]{3}$/` и непустые `elements`;
2. сложить по периодам кВт·ч, секунды зарядки и секунды простоя, выбрав на
   каждый период первый подходящий элемент на каждую размерность;
3. применить `stepSize`, посчитать строки `roundMoney`, сложить.

- [x] **Шаг 4: прогон — зелено.**

- [x] **Шаг 5: коммит**

```bash
git add src/lib/emsp/tariff.ts src/lib/emsp/tariff.test.ts
git commit -m "feat(emsp): тариф CPO — расчёт энергии по форме OCPI 2.2.1"
```

---

### Задача 3: время, простой, плата за сеанс, шаг тарификации

**Files:**
- Modify: `src/lib/emsp/tariff.ts`
- Test: `src/lib/emsp/tariff.test.ts`

- [x] **Шаг 1: падающие тесты**

```ts
it("энергия плюс время", () => {
  const t: CpoTariff = {
    id: "t2", currency: "EUR", timeZone: "Europe/Bratislava",
    elements: [{ priceComponents: [
      { type: "ENERGY", price: 0.35 },
      { type: "TIME", price: 6 },      // 6 € в час
    ] }],
  };
  const out = priceTariff(t, [
    { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 20, durationSec: 2700 },
  ]);
  // энергия 20 × 0.35 = 7.00; время 0.75 ч × 6 = 4.50
  expect(out.cpoTotal).toBe(11.5);
});

it("плата за сеанс берётся один раз на сеанс, а не на период", () => {
  const t: CpoTariff = {
    id: "t3", currency: "EUR", timeZone: "Europe/Bratislava",
    elements: [{ priceComponents: [
      { type: "FLAT", price: 0.5 },
      { type: "ENERGY", price: 0.3 },
    ] }],
  };
  const out = priceTariff(t, [
    { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 5, durationSec: 600 },
    { startedAt: new Date("2026-12-19T10:10:00Z"), energyKwh: 5, durationSec: 600 },
  ]);
  // 0.50 + 10 × 0.30 = 3.50
  expect(out.cpoTotal).toBe(3.5);
});

it("простой считается отдельной строкой", () => {
  const t: CpoTariff = {
    id: "t4", currency: "EUR", timeZone: "Europe/Bratislava",
    elements: [{ priceComponents: [
      { type: "ENERGY", price: 0.3 },
      { type: "PARKING_TIME", price: 12 },
    ] }],
  };
  const out = priceTariff(t, [
    { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 10, durationSec: 1800, parkingSec: 900 },
  ]);
  // 3.00 + 0.25 ч × 12 = 6.00
  expect(out.cpoTotal).toBe(6);
});

it("шаг тарификации применяется к сумме за сеанс, а не к периоду", () => {
  const t: CpoTariff = {
    id: "t5", currency: "EUR", timeZone: "Europe/Bratislava",
    elements: [{ priceComponents: [{ type: "ENERGY", price: 0.4, stepSize: 1000 }] }],
  };
  const out = priceTariff(t, [
    { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 1.2, durationSec: 600 },
    { startedAt: new Date("2026-12-19T10:10:00Z"), energyKwh: 1.3, durationSec: 600 },
  ]);
  // сумма 2.5 кВт·ч → шаг 1 кВт·ч → 3 кВт·ч × 0.4 = 1.20
  // (по периодам было бы 2 + 2 = 4 кВт·ч)
  expect(out.lines[0].quantity).toBe(3);
  expect(out.cpoTotal).toBe(1.2);
});

it("НДС, который передал CPO, виден в строке и в сумме", () => {
  const t: CpoTariff = {
    id: "t6", currency: "EUR", timeZone: "Europe/Bratislava",
    elements: [{ priceComponents: [{ type: "ENERGY", price: 0.5, vat: 20 }] }],
  };
  const out = priceTariff(t, [
    { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 10, durationSec: 600 },
  ]);
  expect(out.lines[0].vat).toBe(20);
  expect(out.vatAmount).toBe(1); // 5.00 × 20 %
});
```

- [x] **Шаг 2: прогон — падает.**
- [x] **Шаг 3: реализация** размерностей TIME (часы), PARKING_TIME (часы),
  FLAT (один раз), `stepSize` к сумме, `vatAmount` сложением НДС по строкам
  (`null`, если ни у одной строки ставки нет).
- [x] **Шаг 4: прогон — зелено.**
- [x] **Шаг 5: коммит**

```bash
git add src/lib/emsp/tariff.ts src/lib/emsp/tariff.test.ts
git commit -m "feat(emsp): время, простой, плата за сеанс и шаг тарификации"
```

---

### Задача 4: ограничения элементов — время суток, день недели, мощность

**Files:**
- Modify: `src/lib/emsp/tariff.ts`
- Test: `src/lib/emsp/tariff.test.ts`

- [x] **Шаг 1: падающие тесты**

```ts
const dayNight: CpoTariff = {
  id: "t7", currency: "EUR", timeZone: "Europe/Bratislava",
  elements: [
    { restrictions: { startTime: "22:00", endTime: "06:00" },
      priceComponents: [{ type: "ENERGY", price: 0.2 }] },
    { priceComponents: [{ type: "ENERGY", price: 0.5 }] },
  ],
};

it("ночной элемент выбирается по часовому поясу станции", () => {
  // 21:30 UTC = 22:30 в Братиславе зимой → ночь
  const night = priceTariff(dayNight, [
    { startedAt: new Date("2026-12-19T21:30:00Z"), energyKwh: 10, durationSec: 600 },
  ]);
  expect(night.cpoTotal).toBe(2);
  // 12:00 UTC = 13:00 в Братиславе → день
  const day = priceTariff(dayNight, [
    { startedAt: new Date("2026-12-19T12:00:00Z"), energyKwh: 10, durationSec: 600 },
  ]);
  expect(day.cpoTotal).toBe(5);
});

it("сеанс через границу тарифа считается по периодам CDR", () => {
  const out = priceTariff(dayNight, [
    { startedAt: new Date("2026-12-19T20:30:00Z"), energyKwh: 10, durationSec: 1800 },
    { startedAt: new Date("2026-12-19T21:30:00Z"), energyKwh: 10, durationSec: 1800 },
  ]);
  // день 5.00 + ночь 2.00; две строки ENERGY, у каждой свой элемент
  expect(out.cpoTotal).toBe(7);
  expect(out.lines.map((l) => l.tariffElementIndex).sort()).toEqual([0, 1]);
});

it("выходной элемент по дню недели", () => {
  const t: CpoTariff = {
    id: "t8", currency: "EUR", timeZone: "Europe/Bratislava",
    elements: [
      { restrictions: { dayOfWeek: ["SATURDAY", "SUNDAY"] },
        priceComponents: [{ type: "ENERGY", price: 0.25 }] },
      { priceComponents: [{ type: "ENERGY", price: 0.45 }] },
    ],
  };
  // 2026-12-19 — суббота
  const sat = priceTariff(t, [
    { startedAt: new Date("2026-12-19T12:00:00Z"), energyKwh: 10, durationSec: 600 },
  ]);
  expect(sat.cpoTotal).toBe(2.5);
  // 2026-12-21 — понедельник
  const mon = priceTariff(t, [
    { startedAt: new Date("2026-12-21T12:00:00Z"), energyKwh: 10, durationSec: 600 },
  ]);
  expect(mon.cpoTotal).toBe(4.5);
});

it("быстрый разъём дороже — ограничение по мощности", () => {
  const t: CpoTariff = {
    id: "t9", currency: "EUR", timeZone: "Europe/Bratislava",
    elements: [
      { restrictions: { minPowerKw: 50 },
        priceComponents: [{ type: "ENERGY", price: 0.59 }] },
      { priceComponents: [{ type: "ENERGY", price: 0.39 }] },
    ],
  };
  const fast = priceTariff(t, [
    { startedAt: new Date("2026-12-19T12:00:00Z"), energyKwh: 10, durationSec: 600, powerKw: 120 },
  ]);
  expect(fast.cpoTotal).toBe(5.9);
  const slow = priceTariff(t, [
    { startedAt: new Date("2026-12-19T12:00:00Z"), energyKwh: 10, durationSec: 600, powerKw: 11 },
  ]);
  expect(slow.cpoTotal).toBe(3.9);
});

it("тариф, из которого не следует цена энергии, — не тариф", () => {
  const t: CpoTariff = {
    id: "t10", currency: "EUR", timeZone: "Europe/Bratislava",
    elements: [{ restrictions: { minPowerKw: 150 },
      priceComponents: [{ type: "ENERGY", price: 0.6 }] }],
  };
  expect(() => priceTariff(t, [
    { startedAt: new Date("2026-12-19T12:00:00Z"), energyKwh: 10, durationSec: 600, powerKw: 11 },
  ])).toThrow(TariffUnknownError);
});
```

- [x] **Шаг 2: прогон — падает.**
- [x] **Шаг 3: реализация** `matches(restrictions, period, timeZone)`:
  местные дата/время периода берутся
  `Intl.DateTimeFormat("en-GB", { timeZone, ... })`; окно `startTime > endTime`
  читается как переход через полночь; `dayOfWeek` — по местному дню;
  мощность, кВт·ч и длительность — по величинам периода (сумма сеанса для
  `minKwh`/`maxKwh`). Строки группируются по паре «размерность + элемент»,
  чтобы периоды с разными элементами дали разные строки.
- [x] **Шаг 4: прогон — зелено.**
- [x] **Шаг 5: коммит**

```bash
git add src/lib/emsp/tariff.ts src/lib/emsp/tariff.test.ts
git commit -m "feat(emsp): ограничения тарифа — ночь, выходные, мощность"
```

---

### Задача 5: расчёт до старта — ориентир, наценка, холд, срок

**Files:**
- Create: `src/lib/emsp/quote.ts`
- Test: `src/lib/emsp/quote.test.ts`

- [x] **Шаг 1: падающий тест**

```ts
import { describe, it, expect } from "vitest";
import { buildQuote, MarkupNotSetError, isQuoteExpired } from "./quote";
import type { CpoTariff } from "./tariff";

const tariff: CpoTariff = {
  id: "t", currency: "EUR", timeZone: "Europe/Bratislava",
  elements: [{ priceComponents: [{ type: "ENERGY", price: 0.4 }] }],
};
const now = new Date("2026-12-19T12:00:00Z");

it("ориентир из целевого объёма и мощности", () => {
  const q = buildQuote({
    tariff, targetKwh: 30, powerKw: 60, now,
    markup: { perKwh: 0.05 },
  });
  expect(q.estimateKwh).toBe(30);
  expect(q.durationKnown).toBe(true);
  expect(q.cpoTotal).toBe(12);          // 30 × 0.40
  expect(q.markupTotal).toBe(1.5);      // 30 × 0.05
  expect(q.total).toBe(13.5);
  expect(q.holdAmount).toBe(17.55);     // 13.50 × 1.3, вверх
  expect(q.currency).toBe("EUR");
  expect(q.eurTotal).toBe(13.5);
  expect(q.expiresAt.getTime() - now.getTime()).toBe(120_000);
});

it("без мощности время в ориентир не идёт и это видно", () => {
  const q = buildQuote({ tariff, targetKwh: 30, now, markup: { perKwh: 0 } });
  expect(q.durationKnown).toBe(false);
  expect(q.estimateDurationSec).toBe(0);
});

it("целевой объём по умолчанию — 30 кВт·ч", () => {
  const q = buildQuote({ tariff, powerKw: 22, now, markup: { perSession: 0.3 } });
  expect(q.estimateKwh).toBe(30);
});

it("наценка процентом и за сеанс", () => {
  const q = buildQuote({ tariff, targetKwh: 10, powerKw: 22, now,
    markup: { percent: 10, perSession: 0.5 } });
  // CPO 4.00; наценка 0.40 + 0.50 = 0.90
  expect(q.markupTotal).toBe(0.9);
  expect(q.total).toBe(4.9);
});

it("ненастроенная наценка — отказ, а не ноль", () => {
  expect(() => buildQuote({ tariff, targetKwh: 10, powerKw: 22, now, markup: null }))
    .toThrow(MarkupNotSetError);
});

it("зажим холда по минимуму и максимуму", () => {
  const q = buildQuote({ tariff, targetKwh: 5, powerKw: 22, now,
    markup: { perKwh: 0 }, holdLimits: { minAmount: 10, maxAmount: 50 } });
  expect(q.total).toBe(2);
  expect(q.holdAmount).toBe(10);
  const big = buildQuote({ tariff, targetKwh: 200, powerKw: 150, now,
    markup: { perKwh: 0 }, holdLimits: { minAmount: 10, maxAmount: 50 } });
  expect(big.holdAmount).toBe(50);
});

it("тариф не в EUR: сумма своя, EUR-эквивалента нет", () => {
  const czk: CpoTariff = { ...tariff, currency: "CZK" };
  const q = buildQuote({ tariff: czk, targetKwh: 10, powerKw: 22, now, markup: { perKwh: 0 } });
  expect(q.currency).toBe("CZK");
  expect(q.eurTotal).toBeNull();
  expect(q.eurUnavailableReason).toBe("FX_RATE_UNKNOWN");
});

it("расчёт протухает через 120 секунд", () => {
  const q = buildQuote({ tariff, targetKwh: 10, powerKw: 22, now, markup: { perKwh: 0 } });
  expect(isQuoteExpired(q, new Date(now.getTime() + 119_000))).toBe(false);
  expect(isQuoteExpired(q, new Date(now.getTime() + 121_000))).toBe(true);
});
```

- [x] **Шаг 2: прогон — падает.**
- [x] **Шаг 3: реализация** `buildQuote` поверх `priceTariff` с одним
  искусственным периодом; `MarkupNotSetError`; `PREAUTH_FACTOR = 1.3`;
  `DEFAULT_TARGET_KWH = 30`; `QUOTE_TTL_MS = 120_000`; `ceilMoney` на холд.
- [x] **Шаг 4: прогон — зелено.**
- [x] **Шаг 5: коммит**

```bash
git add src/lib/emsp/quote.ts src/lib/emsp/quote.test.ts
git commit -m "feat(emsp): расчёт до старта — ориентир, наценка, предавторизация"
```

---

### Задача 6: машина состояний сеанса

**Files:**
- Create: `src/lib/emsp/session-state.ts`
- Create: `src/lib/emsp/payment-port.ts`
- Test: `src/lib/emsp/session-state.test.ts`

- [x] **Шаг 1: падающий тест**

```ts
import { describe, it, expect } from "vitest";
import { applyEvent, dueActions, InvalidTransitionError } from "./session-state";

it("удачный путь: старт, зарядка, стоп, CDR", () => {
  expect(applyEvent("STARTING", "startAccepted")).toEqual({ state: "CHARGING", money: "none" });
  expect(applyEvent("CHARGING", "stopRequested")).toEqual({ state: "STOPPING", money: "none" });
  expect(applyEvent("STOPPING", "sessionEnded")).toEqual({ state: "COMPLETED", money: "none" });
  expect(applyEvent("COMPLETED", "cdrWithinHold")).toEqual({ state: "SETTLED", money: "capture" });
});

it("станция отказала — холд отпускается", () => {
  expect(applyEvent("STARTING", "startRejected")).toEqual({ state: "FAILED", money: "release" });
  expect(applyEvent("STARTING", "timeout")).toEqual({ state: "FAILED", money: "release" });
});

it("CDR больше холда — доплата", () => {
  expect(applyEvent("COMPLETED", "cdrOverHold")).toEqual({ state: "PAYMENT_DUE", money: "none" });
  expect(applyEvent("PAYMENT_DUE", "extraCharged")).toEqual({ state: "SETTLED", money: "chargeExtra" });
});

it("кабель вынут на станции — сеанс завершён", () => {
  expect(applyEvent("CHARGING", "cableUnplugged")).toEqual({ state: "COMPLETED", money: "none" });
});

it("израсходован холд — останов", () => {
  expect(applyEvent("CHARGING", "holdExhausted")).toEqual({ state: "STOPPING", money: "none" });
});

it("повтор CDR ничего не двигает второй раз", () => {
  expect(applyEvent("SETTLED", "cdrWithinHold")).toEqual({ state: "SETTLED", money: "none" });
  expect(applyEvent("FAILED", "timeout")).toEqual({ state: "FAILED", money: "none" });
});

it("запрещённый переход — отказ с названиями", () => {
  expect(() => applyEvent("COMPLETED", "startAccepted")).toThrow(InvalidTransitionError);
  expect(() => applyEvent("SETTLED", "stopRequested")).toThrow(InvalidTransitionError);
});

it("сроки: 60 секунд на старт, 24 и 48 часов на итог", () => {
  const t0 = new Date("2026-12-19T12:00:00Z");
  const at = (ms: number) => new Date(t0.getTime() + ms);
  expect(dueActions({ state: "STARTING", since: t0 }, at(59_000))).toEqual([]);
  expect(dueActions({ state: "STARTING", since: t0 }, at(61_000))).toEqual(["cancelAndRelease"]);
  expect(dueActions({ state: "COMPLETED", since: t0 }, at(23 * 3_600_000))).toEqual([]);
  expect(dueActions({ state: "COMPLETED", since: t0 }, at(25 * 3_600_000))).toEqual(["notifyDelay"]);
  expect(dueActions({ state: "COMPLETED", since: t0 }, at(49 * 3_600_000)))
    .toEqual(["notifyDelay", "askHub"]);
  expect(dueActions({ state: "CHARGING", since: t0 }, at(49 * 3_600_000))).toEqual([]);
});
```

- [x] **Шаг 2: прогон — падает.**
- [x] **Шаг 3: реализация** — таблица переходов данными
  (`TRANSITIONS: Record<State, Partial<Record<Event, {state, money}>>>`),
  `IDEMPOTENT` — множество пар «состояние + событие», которые уже случились и
  повтор которых возвращает то же состояние с `money: "none"`; `dueActions`
  чистой функцией. `payment-port.ts` — тип `PaymentPort` с пятью методами из
  ТЗ и комментарием, что реализации нет, пока закрыт `cryptoAcquiringOpen`.
- [x] **Шаг 4: прогон — зелено.**
- [x] **Шаг 5: коммит**

```bash
git add src/lib/emsp/session-state.ts src/lib/emsp/session-state.test.ts src/lib/emsp/payment-port.ts
git commit -m "feat(emsp): машина состояний роумингового сеанса и порт эквайринга"
```

---

### Задача 7: проверка целиком

- [x] **Шаг 1:** весь модульный прогон

```bash
cd ~/poolwatt && POOLWATT_TESTS_NETWORK=1 NODE_ENV=test \
  DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' \
  | sed 's|/poolwatt?|/poolwatt_test?|')" ./node_modules/.bin/vitest run
```

Ожидание: зелёный, случаев на 40+ больше прежних 3386.

- [x] **Шаг 2:** `./node_modules/.bin/tsc --noEmit` и
  `./node_modules/.bin/next lint --dir src --dir bot` — чисто.
- [x] **Шаг 3:** `/admin/modules` после сборки показывает «Роуминг через хаб»
  закрытым с именем переменной `HUB_ROAMING`. Сборка и перезапуск
  `poolwatt-web` по рецепту Common ops.
- [x] **Шаг 4:** реестр `inbox/TZ-STATUS.md` — раздел о блоке, открытые
  вопросы владельцу.
- [x] **Шаг 5:** коммит и отчёт владельцу тремя частями, MP3 на двух языках.
