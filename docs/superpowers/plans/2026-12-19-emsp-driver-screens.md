# Восемь экранов водителя для роуминга — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** построить восемь экранов приложения из этапа 1 единого ТЗ — карту
чужих станций, фильтры, карточку, сканер QR, подтверждение старта, ход
зарядки, чек и историю — читающими из каталога роуминга, с честными пустыми,
ошибочными и устаревшими состояниями.

**Architecture:** вся арифметика и разбор — чистыми функциями в
`src/lib/emsp/`; читатели базы там же; страницы — серверные компоненты
`/[locale]/app/roaming/**`, которые ничего не считают; три маршрута `/v1` — для
клиентских кусков (карта, QR, запасной опрос).

**Tech Stack:** Next.js 16 App Router, React 19, next-intl v4, Prisma,
maplibre-gl, vitest.

Спецификация: `docs/superpowers/specs/2026-12-19-emsp-driver-screens-design.md`.

**Прогон тестов в этой работе:**

```bash
cd ~/poolwatt
POOLWATT_TESTS_NETWORK=1 NODE_ENV=test \
  DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' \
  | sed 's|/poolwatt?|/poolwatt_test?|')" ./node_modules/.bin/vitest run <путь>
```

---

## Файлы

Создаются:

| Файл | Ответственность |
| --- | --- |
| `src/lib/emsp/freshness.ts` | возраст статуса и порог 60 с |
| `src/lib/emsp/evse-qr.ts` | разбор содержимого QR в EVSE ID |
| `src/lib/emsp/driver-filters.ts` | набор фильтров карты ↔ адрес |
| `src/lib/emsp/session-view.ts` | вид экрана зарядки из строки сеанса |
| `src/lib/emsp/receipt-view.ts` | вид чека из сеанса, CDR и снимка расчёта |
| `src/lib/emsp/driver-catalogue.ts` | читатели каталога для карты и карточки |
| `src/lib/emsp/driver-sessions.ts` | читатели сеансов водителя |
| `src/app/api/v1/charging/locations/route.ts` | станции прямоугольника |
| `src/app/api/v1/charging/evse/[evseId]/route.ts` | станция по EVSE ID |
| `src/app/api/v1/charging/sessions/[id]/route.ts` | состояние сеанса (опрос) |
| `src/components/mobile/roaming-map.tsx` | карта чужих станций |
| `src/components/mobile/roaming-filter-sheet.tsx` | лист фильтров |
| `src/components/mobile/roaming-live.tsx` | ход зарядки, канал §15 |
| `src/components/mobile/roaming-start-form.tsx` | подтверждение старта |
| `src/app/[locale]/app/roaming/page.tsx` | экран 1 и 2 (заменяет заглушку) |
| `src/app/[locale]/app/roaming/actions.ts` | старт, стоп, спор |
| `src/app/[locale]/app/roaming/l/[id]/page.tsx` | экран 3 |
| `src/app/[locale]/app/roaming/scan/page.tsx` | экран 4 |
| `src/app/[locale]/app/roaming/start/page.tsx` | экран 5 |
| `src/app/[locale]/app/roaming/s/[id]/page.tsx` | экран 6 |
| `src/app/[locale]/app/roaming/s/[id]/receipt/page.tsx` | экран 7 |
| `src/app/[locale]/app/roaming/s/[id]/receipt/print/page.tsx` | печать чека |
| `src/app/[locale]/app/roaming/history/page.tsx` | экран 8 |

Правятся: `src/lib/mobile/boards.ts` (плитка «роуминг» — на гейт),
`messages/*.json` (словарь `appRoaming`).

---

### Задача 1. Возраст статуса

**Файлы:** создать `src/lib/emsp/freshness.ts`, тест
`src/lib/emsp/freshness.test.ts`.

- [x] **Шаг 1. Падающий тест**

```ts
import { describe, expect, it } from "vitest";
import { STATUS_MAX_AGE_MS, freshnessOf } from "./freshness";

const now = new Date("2026-12-19T12:00:00.000Z");

describe("freshnessOf", () => {
  it("свежий статус моложе минуты", () => {
    const f = freshnessOf(new Date(now.getTime() - 30_000), now);
    expect(f).toEqual({ known: true, ageMs: 30_000, ageMinutes: 0, stale: false });
  });

  it("статус старше минуты помечен и назван в минутах", () => {
    const f = freshnessOf(new Date(now.getTime() - 185_000), now);
    expect(f.stale).toBe(true);
    expect(f.ageMinutes).toBe(3);
  });

  it("ровно порог ещё не устарел", () => {
    expect(freshnessOf(new Date(now.getTime() - STATUS_MAX_AGE_MS), now).stale).toBe(false);
  });

  it("статуса не было вовсе — это не нулевой возраст", () => {
    expect(freshnessOf(null, now)).toEqual({
      known: false,
      ageMs: null,
      ageMinutes: null,
      stale: true,
    });
  });

  it("время из будущего считается свежим, а не отрицательным", () => {
    const f = freshnessOf(new Date(now.getTime() + 5_000), now);
    expect(f.ageMs).toBe(0);
    expect(f.stale).toBe(false);
  });
});
```

- [x] **Шаг 2. Прогнать, убедиться, что падает** (`Cannot find module './freshness'`).

- [x] **Шаг 3. Реализация**

`STATUS_MAX_AGE_MS = 60_000` (требование ТЗ «не реже раза в 60 секунд»);
`Freshness = { known: boolean; ageMs: number | null; ageMinutes: number | null; stale: boolean }`;
`ageMinutes` — `Math.floor(ageMs / 60_000)`; `null` в `statusAt` даёт
`known: false, stale: true`.

- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5. Коммит** `feat(emsp): возраст статуса разъёма и порог в минуту`.

---

### Задача 2. Разбор QR

**Файлы:** создать `src/lib/emsp/evse-qr.ts`, тест `src/lib/emsp/evse-qr.test.ts`.

- [x] **Шаг 1. Падающий тест**

```ts
import { describe, expect, it } from "vitest";
import { parseEvseQr } from "./evse-qr";

describe("parseEvseQr", () => {
  it("голый EVSE ID со звёздочками", () => {
    expect(parseEvseQr("SK*PWT*E1234")).toEqual({ ok: true, evseId: "SK*PWT*E1234" });
  });

  it("слитная форма приводится к звёздочкам", () => {
    expect(parseEvseQr("skpwte1234")).toEqual({ ok: true, evseId: "SK*PWT*E1234" });
  });

  it("форма OCPI с разделителем перед номером", () => {
    expect(parseEvseQr("DE*ABC*E*5678")).toEqual({ ok: true, evseId: "DE*ABC*E*5678" });
  });

  it("адрес оператора: идентификатор из параметра", () => {
    expect(parseEvseQr("https://cpo.example/charge?evseId=SK*PWT*E1234")).toEqual({
      ok: true,
      evseId: "SK*PWT*E1234",
    });
  });

  it("адрес оператора: идентификатор последним куском пути", () => {
    expect(parseEvseQr("https://cpo.example/evse/DEABCE5678")).toEqual({
      ok: true,
      evseId: "DE*ABC*E5678",
    });
  });

  it("адрес без идентификатора — отказ, а не догадка", () => {
    expect(parseEvseQr("https://cpo.example/app")).toEqual({
      ok: false,
      reason: "NO_EVSE_ID",
    });
  });

  it("пустой код — отказ", () => {
    expect(parseEvseQr("   ")).toEqual({ ok: false, reason: "EMPTY" });
  });

  it("чужой штрихкод — отказ", () => {
    expect(parseEvseQr("4006381333931")).toEqual({ ok: false, reason: "NO_EVSE_ID" });
  });
});
```

- [x] **Шаг 2. Прогнать, убедиться, что падает.**

- [x] **Шаг 3. Реализация.** Форма идентификатора:
`/^([A-Z]{2})\*?([A-Z0-9]{3})\*?(E\*?[A-Z0-9*]{1,30})$/i` по обрезанной строке
в верхнем регистре; собирается обратно как `<CC>*<PARTY>*<REST>`, причём
`REST` сохраняет свою внутреннюю звёздочку (`E*5678`), а слитная форма
получает её только между страной, стороной и остатком. Адрес разбирается
`new URL`: сначала параметры `evseId`, `evse_id`, `evse`, `id`, затем куски
пути с конца; первый подошедший под форму — ответ. Ни догадок, ни обрезок.

- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5. Коммит** `feat(emsp): разбор QR зарядной точки в EVSE ID`.

---

### Задача 3. Фильтры карты

**Файлы:** создать `src/lib/emsp/driver-filters.ts`, тест
`src/lib/emsp/driver-filters.test.ts`.

- [x] **Шаг 1. Падающий тест**

```ts
import { describe, expect, it } from "vitest";
import { activeFilterCount, parseDriverFilters, toQuery } from "./driver-filters";

const q = (s: string) => parseDriverFilters(new URLSearchParams(s));

describe("parseDriverFilters", () => {
  it("пустой адрес — пустой набор", () => {
    expect(q("")).toEqual({
      standards: [],
      powerMin: null,
      powerMax: null,
      availableOnly: false,
      operators: [],
      payPlwt: false,
    });
  });

  it("разъёмы списком через запятую, неизвестные отброшены", () => {
    expect(q("connector=IEC_62196_T2,CHADEMO,ПРИДУМАННЫЙ").standards).toEqual([
      "IEC_62196_T2",
      "CHADEMO",
    ]);
  });

  it("мощность от и до", () => {
    const f = q("powerMin=50&powerMax=150");
    expect([f.powerMin, f.powerMax]).toEqual([50, 150]);
  });

  it("перевёрнутая вилка мощности меняется местами, а не отбрасывается", () => {
    const f = q("powerMin=150&powerMax=50");
    expect([f.powerMin, f.powerMax]).toEqual([50, 150]);
  });

  it("мусор в мощности отброшен", () => {
    expect(q("powerMin=много").powerMin).toBeNull();
  });

  it("только свободные и оплата в PLWT", () => {
    const f = q("free=1&plwt=1");
    expect([f.availableOnly, f.payPlwt]).toEqual([true, true]);
  });

  it("сети CPO списком", () => {
    expect(q("operator=SK*ABC,DE*XYZ").operators).toEqual(["SK*ABC", "DE*XYZ"]);
  });
});

describe("toQuery", () => {
  it("набор уезжает в адрес и возвращается тем же", () => {
    const f = q("connector=CHADEMO&powerMin=50&free=1&operator=SK*ABC&plwt=1");
    expect(parseDriverFilters(new URLSearchParams(toQuery(f)))).toEqual(f);
  });

  it("пустой набор не оставляет в адресе ничего", () => {
    expect(toQuery(q(""))).toBe("");
  });
});

describe("activeFilterCount", () => {
  it("считает включённые условия, а вилку мощности — одним", () => {
    expect(activeFilterCount(q("connector=CHADEMO&powerMin=50&powerMax=150&free=1"))).toBe(3);
  });
});
```

- [x] **Шаг 2. Прогнать, убедиться, что падает.**

- [x] **Шаг 3. Реализация.** `DRIVER_STANDARDS` — белый список стандартов
OCPI (`IEC_62196_T2`, `IEC_62196_T2_COMBO`, `CHADEMO`, `DOMESTIC_F`,
`TESLA_S`, `UNKNOWN`); незнакомое отбрасывается. Мощность — конечные
положительные числа. `toQuery` пишет только непустое.

- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5. Коммит** `feat(emsp): фильтры карты роуминга в адресе страницы`.

---

### Задача 4. Вид экрана зарядки

**Файлы:** создать `src/lib/emsp/session-view.ts`, тест
`src/lib/emsp/session-view.test.ts`.

- [x] **Шаг 1. Падающий тест**

```ts
import { describe, expect, it } from "vitest";
import { buildSessionView, HOLD_WARN_RATIO } from "./session-view";

const base = {
  status: "CHARGING" as const,
  currency: "EUR",
  holdAmount: 40,
  energyKwh: 12.5,
  runningCost: 10,
  startedAt: new Date("2026-12-19T10:00:00.000Z"),
  lastSeenAt: new Date("2026-12-19T10:30:00.000Z"),
  endedAt: null,
};
const now = new Date("2026-12-19T10:30:20.000Z");

describe("buildSessionView", () => {
  it("длительность считается до последнего слова хаба, а не до «сейчас»", () => {
    expect(buildSessionView(base, now).durationSec).toBe(1800);
  });

  it("доля удержания — от суммы холда", () => {
    expect(buildSessionView(base, now).holdUsedPercent).toBe(25);
  });

  it("за 80 % холда поднимается признак", () => {
    const v = buildSessionView({ ...base, runningCost: 32 }, now);
    expect(v.holdUsedPercent).toBe(HOLD_WARN_RATIO * 100);
    expect(v.holdWarning).toBe(true);
  });

  it("стоимости ещё нет — доли нет, а не ноль процентов", () => {
    const v = buildSessionView({ ...base, runningCost: null }, now);
    expect(v.holdUsedPercent).toBeNull();
    expect(v.holdWarning).toBe(false);
  });

  it("холд нулевой — на ноль не делим", () => {
    expect(buildSessionView({ ...base, holdAmount: 0 }, now).holdUsedPercent).toBeNull();
  });

  it("законченный сеанс считает длительность до конца", () => {
    const v = buildSessionView(
      {
        ...base,
        status: "COMPLETED",
        endedAt: new Date("2026-12-19T11:00:00.000Z"),
      },
      now,
    );
    expect(v.durationSec).toBe(3600);
    expect(v.live).toBe(false);
  });

  it("сеанс, о котором хаб давно молчит, помечен устаревшим", () => {
    const v = buildSessionView(base, new Date("2026-12-19T10:35:00.000Z"));
    expect(v.freshness.stale).toBe(true);
  });

  it("ещё не стартовавший сеанс не показывает ни кВт·ч, ни времени", () => {
    const v = buildSessionView(
      { ...base, status: "STARTING", startedAt: null, energyKwh: 0, runningCost: null },
      now,
    );
    expect(v.durationSec).toBeNull();
    expect(v.live).toBe(true);
  });
});
```

- [x] **Шаг 2. Прогнать, убедиться, что падает.**

- [x] **Шаг 3. Реализация.** `HOLD_WARN_RATIO = 0.8`. `live` — статус из
`STARTING | CHARGING | STOPPING`. Длительность: от `startedAt` до
`endedAt ?? lastSeenAt ?? now`; нет `startedAt` — `null`. Возраст — через
`freshnessOf(lastSeenAt, now)` из задачи 1. Процент — округление вниз до
целого, `null` при нулевом холде или отсутствии стоимости.

- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5. Коммит** `feat(emsp): вид экрана зарядки из строки сеанса`.

---

### Задача 5. Вид чека

**Файлы:** создать `src/lib/emsp/receipt-view.ts`, тест
`src/lib/emsp/receipt-view.test.ts`.

- [x] **Шаг 1. Падающий тест**

```ts
import { describe, expect, it } from "vitest";
import { buildReceiptView } from "./receipt-view";

const cdr = {
  cdrId: "CDR-1",
  currency: "EUR",
  totalEnergyKwh: 21.5,
  totalTimeSec: 3720,
  totalParkingSec: 0,
  cpoTotal: 9.15,
  vatAmount: 1.52,
  breakdown: {
    currency: "EUR",
    cpoTotal: 9.15,
    vatAmount: 1.52,
    lines: [
      { type: "ENERGY", quantity: 21.5, unitPrice: 0.39, amount: 8.39, vat: 20, tariffElementIndex: 0 },
      { type: "TIME", quantity: 1.0333, unitPrice: 0.74, amount: 0.76, vat: 20, tariffElementIndex: 0 },
    ],
  },
  startedAt: new Date("2026-12-19T09:00:00.000Z"),
  endedAt: new Date("2026-12-19T10:02:00.000Z"),
};

const session = {
  currency: "EUR",
  holdAmount: 15,
  quote: { markupTotal: 0.5, total: 9.65, eurTotal: 9.65 },
};

const operator = { name: "CPO Example", countryCode: "SK" };

describe("buildReceiptView", () => {
  it("строки расчёта и итог CPO берутся из разбивки CDR", () => {
    const v = buildReceiptView({ cdr, session, operator, timeZone: "Europe/Bratislava" });
    expect(v.lines).toHaveLength(2);
    expect(v.cpoTotal).toBe(9.15);
  });

  it("наценка Poolwatt — отдельная строка, а не растворена в цене CPO", () => {
    const v = buildReceiptView({ cdr, session, operator, timeZone: "Europe/Bratislava" });
    expect(v.markupTotal).toBe(0.5);
    expect(v.total).toBe(9.65);
  });

  it("поставщик энергии — оператор станции, Poolwatt — посредник", () => {
    const v = buildReceiptView({ cdr, session, operator, timeZone: "Europe/Bratislava" });
    expect(v.energySupplier).toBe("CPO Example");
    expect(v.intermediary).toBe(true);
  });

  it("ставка НДС — только та, что передал CPO", () => {
    const bare = { ...cdr, vatAmount: null, breakdown: { ...cdr.breakdown, vatAmount: null } };
    const v = buildReceiptView({ cdr: bare, session, operator, timeZone: "Europe/Bratislava" });
    expect(v.vatAmount).toBeNull();
  });

  it("страна НДС — страна станции, а не наша", () => {
    const v = buildReceiptView({ cdr, session, operator, timeZone: "Europe/Bratislava" });
    expect(v.vatCountry).toBe("SK");
  });

  it("списано и возвращено пусты, пока нет эквайринга", () => {
    const v = buildReceiptView({ cdr, session, operator, timeZone: "Europe/Bratislava" });
    expect(v.captured).toBeNull();
    expect(v.released).toBeNull();
  });

  it("EUR-эквивалент только настоящий", () => {
    const czk = {
      ...cdr,
      currency: "CZK",
      breakdown: { ...cdr.breakdown, currency: "CZK" },
    };
    const v = buildReceiptView({
      cdr: czk,
      session: { ...session, currency: "CZK", quote: { markupTotal: 0.5, total: 9.65, eurTotal: null } },
      operator,
      timeZone: "Europe/Prague",
    });
    expect(v.eurTotal).toBeNull();
    expect(v.eurUnavailableReason).toBe("FX_RATE_UNKNOWN");
  });

  it("без разбивки движка чек не собирается: разбирать спор нечем", () => {
    const blind = { ...cdr, breakdown: null };
    expect(() => buildReceiptView({ cdr: blind, session, operator, timeZone: "Europe/Bratislava" }))
      .toThrowError(/разбивк/i);
  });

  it("итог больше холда виден отдельной величиной", () => {
    const v = buildReceiptView({
      cdr,
      session: { ...session, holdAmount: 5, quote: { markupTotal: 0.5, total: 9.65, eurTotal: 9.65 } },
      operator,
      timeZone: "Europe/Bratislava",
    });
    expect(v.overHold).toBe(4.65);
  });
});
```

- [x] **Шаг 2. Прогнать, убедиться, что падает.**

- [x] **Шаг 3. Реализация.** Тип `ReceiptView` с полями из теста плюс
`cdrId`, `energyKwh`, `durationSec`, `parkingSec`, `startedAt`, `endedAt`,
`timeZone`, `currency`. Наценка берётся из снимка расчёта
(`session.quote.markupTotal`); снимка нет — `markupTotal: null` и
`total: cpoTotal` с признаком `markupUnknown: true`. `overHold` —
положительная разница `total - holdAmount`, иначе `0`. Отсутствие
`breakdown` — ошибка `ReceiptBreakdownMissingError`.

- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5. Коммит** `feat(emsp): вид чека роуминга из CDR и снимка расчёта`.

---

### Задача 6. Читатели каталога

**Файлы:** создать `src/lib/emsp/driver-catalogue.ts`, тест
`src/lib/emsp/driver-catalogue.test.ts` (база `poolwatt_test`).

- [x] **Шаг 1. Падающий тест.** Фикстура: сторона CPO, две станции в Братиславе
(одна со свободным разъёмом CCS 150 кВт и тарифом, вторая с занятым Type 2
22 кВт без тарифа), третья снятая (`removedAt`). Случаи:

```
readRoamingMap: прямоугольник отдаёт две станции, снятую — нет
readRoamingMap: сводка статусов станции («свободно 1 из 2»)
readRoamingMap: фильтр по стандарту оставляет станцию с этим разъёмом
readRoamingMap: фильтр по мощности от 50 оставляет только быструю
readRoamingMap: «только свободные» убирает станцию без свободных разъёмов
readRoamingMap: фильтр по сети CPO
readRoamingMap: станция без тарифа помечена hasTariff=false
readRoamingMap: вне прямоугольника станция не попадает
readRoamingLocation: карточка отдаёт оператора, адрес, пояс, фото, разъёмы
readRoamingLocation: у разъёма с тарифом видна цена за кВт·ч, у второго — null
readRoamingLocation: снятой станции нет (null)
findRoamingEvse: по EVSE ID возвращает станцию и точку
findRoamingEvse: неизвестный EVSE ID — null
гейт закрыт: каждый читатель отвечает пустым, а не падает
```

- [x] **Шаг 2. Прогнать, убедиться, что падает.**

- [x] **Шаг 3. Реализация.** `readRoamingMap({ bbox, filters, hubId, now })`:
Prisma-выборка по `removedAt: null` и прямоугольнику, `include` точек и
разъёмов; структурные фильтры (стандарт, мощность, только свободные,
`payPlwt`) — в памяти над выбранными строками; возвращает
`DriverMapLocation[]` с координатами, именем, оператором, сводкой статусов,
`maxPowerKw`, `hasTariff`, `freshness`. Предел выборки — 300 станций на
прямоугольник, как у карты пунктов. Закрытый гейт `hubRoamingOpen` — пустой
список и `null`, а не исключение: экран обязан нарисоваться и сказать, чего
ждёт. `hasTariff` — есть ли у разъёмов непустой `tariffIds` с живым тарифом.
`readRoamingLocation(id)` — карточка с ценой за кВт·ч на разъём через
`readTariffForConnector` в `try/catch` (`TariffUnknownError` → `null` в цене).

- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5. Коммит** `feat(emsp): читатели каталога роуминга для карты и карточки`.

---

### Задача 7. Читатели сеансов водителя

**Файлы:** создать `src/lib/emsp/driver-sessions.ts`, тест
`src/lib/emsp/driver-sessions.test.ts` (база `poolwatt_test`).

- [x] **Шаг 1. Падающий тест.** Два пользователя, у первого три сеанса
(`SETTLED` с CDR, `CHARGING`, `FAILED`), у второго один. Случаи:

```
readDriverSessions: свои сеансы, новые первыми
readDriverSessions: чужих сеансов нет в списке
readDriverSessions: фильтр по датам from/to
readDriverSessions: курсор отдаёт следующую страницу без повторов
readDriverSession: свой сеанс читается
readDriverSession: чужой сеанс — null, а не строка
readDriverSession: живой сеанс водителя находится без идентификатора (readActiveDriverSession)
readDriverReceipt: сеанс с CDR отдаёт оба и оператора
readDriverReceipt: сеанс без CDR — null, чека ещё нет
```

- [x] **Шаг 2. Прогнать, убедиться, что падает.**

- [x] **Шаг 3. Реализация.** Все функции первым параметром берут `userId` и
ставят его в `where`. Страница истории — 20 строк, курсор по `id` с
`orderBy: [{ createdAt: "desc" }, { id: "desc" }]`.

- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5. Коммит** `feat(emsp): читатели сеансов роуминга для истории и чека`.

---

### Задача 8. Три маршрута `/v1/charging`

**Файлы:** создать три `route.ts` из таблицы файлов, тест
`src/app/api/v1/charging/charging-routes.test.ts`.

- [x] **Шаг 1. Падающий тест.** Гостю — 401; свой сеанс — 200; чужой сеанс —
404; `bbox` с мусором — 400; `evseId` неизвестен — 404; закрытый гейт —
пустой список станций с полем `closed: true`.

- [x] **Шаг 2. Прогнать, убедиться, что падает.**

- [x] **Шаг 3. Реализация** по образцу `src/app/api/v1/roaming/quote/route.ts`
(`sessionUser`, `ok`, `unauthorized`, `domainError`, zod на параметры).
`GET /v1/charging/locations` принимает `bbox=minLng,minLat,maxLng,maxLat` и
фильтры в тех же именах, что `driver-filters`.

- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5. Коммит** `feat(api): маршруты /v1/charging — станции, точка, сеанс`.

---

### Задача 9. Экран 1 и 2 — карта и фильтры

**Файлы:** создать `src/components/mobile/roaming-map.tsx`,
`src/components/mobile/roaming-filter-sheet.tsx`, переписать
`src/app/[locale]/app/roaming/page.tsx`.

- [x] **Шаг 1.** Словарь `appRoaming` в `messages/ru.json`, `en.json`, `sk.json`:
заголовок, «станций нет», «роуминг не подключён», подписи фильтров, «обновлено
N мин назад», «нет тарифа», «свободно N из M».
- [x] **Шаг 2.** `roaming-map.tsx` — клиентский компонент по образцу
`point-map.tsx`: тот же стиль Carto dark-matter, кластеризация источника
GeoJSON, слой «я» через `createMeLayer`, пины цветом по сводке статусов,
тап — переход на `/app/roaming/l/[id]`. Станции тянет с
`/v1/charging/locations` при сдвиге с задержкой 600 мс.
- [x] **Шаг 3.** `roaming-filter-sheet.tsx` — лист с полями набора из задачи 3;
применение пишет набор в адрес.
- [x] **Шаг 4.** Страница: серверная, читает первый экран через
`readRoamingMap`, передаёт подписи и начальный набор; закрытый гейт рисует
пустое состояние с причиной.
- [x] **Шаг 5.** Сборка `npm run build`, проверка `/ru/app/roaming` → 200.
- [x] **Шаг 6. Коммит** `feat(app): карта и фильтры чужих станций роуминга`.

---

### Задача 10. Экран 3 — карточка станции

**Файлы:** создать `src/app/[locale]/app/roaming/l/[id]/page.tsx`.

- [x] **Шаг 1.** Страница читает `readRoamingLocation`; нет станции — `notFound`.
- [x] **Шаг 2.** Показывает адрес, оператора, часы работы, фото, EVSE и
разъёмы с мощностью, статусом и ценой за кВт·ч; строку «энергию поставляет
{оператор}, Poolwatt — посредник»; метку возраста статуса; кнопку маршрута и
выбора разъёма (ведёт на `/app/roaming/start`). Разъём без тарифа помечен, и
кнопка старта у него неактивна.
- [x] **Шаг 3.** Сборка и проверка 200 на несуществующем id → 404.
- [x] **Шаг 4. Коммит** `feat(app): карточка чужой станции роуминга`.

---

### Задача 11. Экран 4 — сканер QR

**Файлы:** создать `src/app/[locale]/app/roaming/scan/page.tsx`; клиентскую
часть взять готовую — `src/components/mobile/qr-scan.tsx`.

- [x] **Шаг 1.** Страница со сканером и ручным вводом EVSE ID.
- [x] **Шаг 2.** Разбор кода — `parseEvseQr`; найденный идентификатор уходит в
`/v1/charging/evse/[evseId]`, и по ответу открывается карточка станции.
Отказ разбора и неизвестная точка — два разных сообщения.
- [x] **Шаг 3.** Сборка, проверка 200.
- [x] **Шаг 4. Коммит** `feat(app): сканер QR чужой зарядной точки`.

---

### Задача 12. Экран 5 — подтверждение старта

**Файлы:** создать `src/app/[locale]/app/roaming/start/page.tsx`,
`src/components/mobile/roaming-start-form.tsx`,
`src/app/[locale]/app/roaming/actions.ts`.

- [x] **Шаг 1. Падающий тест действия** (`src/app/[locale]/app/roaming/actions.test.ts`):
старт отказывает при закрытом гейте роуминга; отказывает без эквайринга;
отказывает без тарифа (`TARIFF_UNKNOWN`); отказывает при ненастроенной
наценке (`MarkupNotSetError`) — и ни в одном случае не создаёт строку
`RoamingSession`.
- [x] **Шаг 2. Прогнать, убедиться, что падает.**
- [x] **Шаг 3.** `actions.ts`: `startRoamingSession` — `assertHubRoamingOpen`,
`assertCryptoAcquiringOpen`, тариф через `readTariffForConnector`, расчёт
`buildQuote` с резолвером наценки (источника нет — `null`), затем удержание
через порт эквайринга; порта нет — отказ словами.
- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5.** Страница: разбивка тарифа по составляющим, итог, сумма
удержания, срок расчёта 120 с, выбор объёма (10/20/30/50 кВт·ч) и валюты
оплаты; каждая закрытая причина — своим текстом.
- [x] **Шаг 6.** Сборка, проверка 200.
- [x] **Шаг 7. Коммит** `feat(app): подтверждение старта зарядки в роуминге`.

---

### Задача 13. Экран 6 — ход зарядки

**Файлы:** создать `src/app/[locale]/app/roaming/s/[id]/page.tsx`,
`src/components/mobile/roaming-live.tsx`; дополнить `actions.ts` стопом.

- [x] **Шаг 1. Падающий тест действия:** стоп чужого сеанса отказывает; стоп
сеанса не в живом состоянии отказывает; при закрытом гейте — отказ.
- [x] **Шаг 2. Прогнать, убедиться, что падает.**
- [x] **Шаг 3.** `stopRoamingSession` в `actions.ts`.
- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5.** Компонент `roaming-live.tsx` по образцу `charge-live.tsx`:
крупная цифра кВт·ч, таймер, мощность, стоимость, полоса удержания с отметкой
80 %, кнопка «Остановить», ссылка в поддержку. Живое — каналом §15, запасной
опрос `/v1/charging/sessions/[id]` раз в 15 секунд.
- [x] **Шаг 6.** Страница читает `readDriverSession` и `buildSessionView`;
чужой сеанс — 404.
- [x] **Шаг 7.** Сборка, проверка 404 на выдуманном id.
- [x] **Шаг 8. Коммит** `feat(app): экран хода зарядки в роуминге`.

---

### Задача 14. Экран 7 — чек и спор

**Файлы:** создать `src/app/[locale]/app/roaming/s/[id]/receipt/page.tsx` и
`.../receipt/print/page.tsx`; дополнить `actions.ts` спором.

- [x] **Шаг 1. Падающий тест действия:** спор по чужому сеансу отказывает;
спор без CDR отказывает; спор заводит тикет с номером CDR в теле.
- [x] **Шаг 2. Прогнать, убедиться, что падает.**
- [x] **Шаг 3.** `disputeRoamingSession` — тикет через существующую службу
поддержки, в тексте номер CDR, сеанс и сумма.
- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5.** Страница чека из `buildReceiptView`: кВт·ч, время в поясе
станции, строки разбивки, курс, списано и возвращено (пусто, пока нет
эквайринга), оператор как поставщик энергии, Poolwatt как посредник, номер
CDR, кнопки «Печать» и «Оспорить сумму». Нет CDR — состояние «ожидаем итог от
оператора».
- [x] **Шаг 6.** Печатная страница — по образцу
`src/app/[locale]/me/wallet/receipts/[id]/print/page.tsx`.
- [x] **Шаг 7.** Сборка, проверка.
- [x] **Шаг 8. Коммит** `feat(app): чек роуминговой зарядки и спор по сумме`.

---

### Задача 15. Экран 8 — история

**Файлы:** создать `src/app/[locale]/app/roaming/history/page.tsx`.

- [x] **Шаг 1.** Страница читает `readDriverSessions`: строки с датой в поясе
станции, станцией, кВт·ч, суммой и состоянием; фильтр по датам; «дальше» по
курсору.
- [x] **Шаг 2.** Выгрузка CSV — `?format=csv`, тем же читателем, разделители и
кавычки как в `src/lib/accounting/export.ts`.
- [x] **Шаг 3.** Тест выгрузки: строка со средней кавычкой не ломает столбцы.
- [x] **Шаг 4.** Сборка, проверка 200.
- [x] **Шаг 5. Коммит** `feat(app): история роуминговых зарядок и выгрузка CSV`.

---

### Задача 16. Плитка и словари

**Файлы:** править `src/lib/mobile/boards.ts`, `src/lib/mobile/boards.test.ts`,
`messages/*.json`.

- [x] **Шаг 1. Падающий тест:** при закрытом `HUB_ROAMING` плитка «роуминг»
немая (`gated: true`), при открытом гейте — ссылка.
- [x] **Шаг 2. Прогнать, убедиться, что падает.**
- [x] **Шаг 3.** `isGated`: `if (key === "roaming") return !hubRoamingOpen(env);`
- [x] **Шаг 4. Прогнать, зелено.**
- [x] **Шаг 5.** Добить словари: `npx tsx scripts/translate-messages.ts`
(английский — источник правды), проверить тест полноты словарей.
- [x] **Шаг 6. Коммит** `feat(app): плитка роуминга ждёт договора с хабом; словари`.

---

### Задача 17. Проверка целиком

- [x] **Шаг 1.** Весь прогон vitest на `poolwatt_test` с
`POOLWATT_TESTS_NETWORK=1` — зелёный, число случаев выросло.
- [x] **Шаг 2.** `./node_modules/.bin/tsc --noEmit` — чисто.
- [x] **Шаг 3.** `./node_modules/.bin/eslint src/lib/emsp src/app/[locale]/app/roaming src/components/mobile` — чисто.
- [x] **Шаг 4.** `npm run build && pm2 restart poolwatt-web`, затем `curl -s -o
/dev/null -w '%{http_code}'` по всем восьми адресам.
- [x] **Шаг 5.** Обновить `inbox/TZ-STATUS.md`: что сдано, чем проверено, что
осталось по этапу 1.
- [x] **Шаг 6. Коммит** `chore(emsp): план экранов закрыт`.

---

## Что вышло иначе, чем в плане

- **Спор о сумме** не лёг в `Ticket`: тикет поддержки привязан к нашей сети и
  обязателен `operatorId`, а спор о роуминге — о сумме, которую взял Poolwatt по
  записи чужого оператора. Заведена своя таблица `RoamingDispute` (миграция
  `20261219210000_roaming_dispute`), один спор на сеанс уникальным индексом,
  строка в `AuditLog` в той же транзакции. Отдельной очереди роуминговых споров
  в поддержке пока нет — команда видит их в журнале.
- **Расчёт до старта** вынесен в отдельный модуль `driver-quote.ts`: его зовут и
  страница, и действие старта. Иначе экран однажды показал бы одну сумму, а
  удержал другую.
- **Эквайринг** получил шов `acquiring()` рядом с типом порта: закрытый гейт и
  отсутствие исполнителя — разные отказы, и водителю они говорятся разными
  словами.
- **Плитка «роуминг»** на доске зарядки стала немой — и выяснилось, что доска
  зарядки вообще не умела рисовать закрытые плитки (в отличие от доски
  профиля). Это исправлено там же.
- **Экран 2 (фильтры)** остался листом на карте, а не отдельной страницей: так
  устроены фильтры своей карты, и второй порядок в телефоне был бы хуже.
