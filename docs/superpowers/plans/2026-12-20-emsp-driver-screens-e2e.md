# Сценарии e2e на восемь экранов водителя — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** восемь браузерных файлов, по одному на экран водителя из этапа 1, с
пустыми, ошибочными и офлайн-состояниями, плюс недостающая на карте метка
«обновлено N мин назад».

**Architecture:** общий помощник фикстур кладёт в базу прогона свой каталог
роуминга и свои сеансы под префиксом файла; экраны 6–8 проверяются на обычной
репетиционной сборке, экраны 1–5 — её же пустыми состояниями и второй сборкой
с открытым гейтом по адресу `E2E_ROAMING_BASE_URL`.

**Tech Stack:** Playwright (проект `mobile`, Pixel 7, системный Chrome),
Prisma-клиент прогона из `tests/e2e/env.ts`, vitest для правки карты.

Замысел: `docs/superpowers/specs/2026-12-20-emsp-driver-screens-e2e-design.md`.

---

## Задача 1: адрес второй сборки в окружении прогона

**Files:**

- Modify: `tests/e2e/env.ts`
- Test: `src/lib/testing/e2e-fixture-hygiene.test.ts` (сторож уже есть — он
  следит, чтобы имена переменных знал только `env.ts`)

- [ ] **Шаг 1. Добавить переменную в `env.ts`** — рядом с `E2E_BASE_URL_RAW`:

```ts
/**
 * Вторая репетиционная сборка — с открытым `hubRoamingOpen`. Экраны 1–5
 * роуминга без гейта данных не имеют вовсе, и на обычной сборке у них видны
 * только пустые состояния. Не названа — блоки, которым она нужна,
 * пропускаются с причиной.
 */
export const E2E_ROAMING_BASE_URL = named("E2E_ROAMING_BASE_URL");

/** Причина пропуска — одной строкой, чтобы отчёт прогона её называл. */
export const ROAMING_SKIP =
  "E2E_ROAMING_BASE_URL не названа: нет второй сборки с открытым HUB_ROAMING";
```

  В `missingEnv()` переменную **не добавлять**: без неё прогон обязан идти, а
  не падать.

- [ ] **Шаг 2. Прогнать сторож гигиены**

Run: `POOLWATT_TESTS_NETWORK=1 NODE_ENV=test ./node_modules/.bin/vitest run src/lib/testing/e2e-fixture-hygiene.test.ts`
Expected: PASS.

- [ ] **Шаг 3. Коммит**

```bash
git add tests/e2e/env.ts
git commit -m "test(emsp): адрес второй репетиционной сборки в окружении прогона"
```

---

## Задача 2: метка «обновлено N мин назад» на карте

ТЗ: «при потере связи — последние данные с меткой „обновлено N мин назад“».
На карте метки нет: отказ запроса молча оставляет прежние пины.

**Files:**

- Create: `src/components/mobile/roaming-map-age.test.ts`
- Modify: `src/components/mobile/roaming-map.tsx`

- [ ] **Шаг 1. Написать падающий тест** на чистую функцию подписи плашки:

```ts
// src/components/mobile/roaming-map-age.test.ts
import { describe, expect, it } from "vitest";
import { mapCountLabel } from "./roaming-map-age";

const labels = { loading: "Loading…", found: "found", updatedAgo: "updated {minutes} min ago" };
const now = new Date("2026-12-20T12:00:00.000Z");

describe("подпись плашки карты", () => {
  it("пока идёт запрос — «идёт загрузка»", () => {
    expect(mapCountLabel({ loading: true, count: 3, lastOkAt: now, now, labels })).toBe("Loading…");
  });

  it("свежий ответ — число найденных станций", () => {
    expect(mapCountLabel({ loading: false, count: 3, lastOkAt: now, now, labels })).toBe("3 found");
  });

  it("ответа нет дольше минуты — возраст последних данных", () => {
    const old = new Date(now.getTime() - 185_000);
    expect(mapCountLabel({ loading: false, count: 3, lastOkAt: old, now, labels })).toBe(
      "updated 3 min ago",
    );
  });

  it("удачного ответа не было ни разу — число, а не возраст", () => {
    expect(mapCountLabel({ loading: false, count: 0, lastOkAt: null, now, labels })).toBe("0 found");
  });
});
```

- [ ] **Шаг 2. Убедиться, что тест падает**

Run: `NODE_ENV=test ./node_modules/.bin/vitest run src/components/mobile/roaming-map-age.test.ts`
Expected: FAIL — `Cannot find module './roaming-map-age'`.

- [ ] **Шаг 3. Написать функцию**

```ts
// src/components/mobile/roaming-map-age.ts
/**
 * Подпись плашки счётчика на карте станций.
 *
 * Требование ТЗ к интерфейсу: «при потере связи — последние данные с меткой
 * „обновлено N мин назад“». Карта при отказе запроса оставляет прежние пины, и
 * без этой метки водитель видит вчерашние станции как сегодняшние. Порог и
 * расчёт возраста — общие с карточкой станции (`freshnessOf`), чтобы «свежо»
 * на двух экранах значило одно и то же.
 */
import { freshnessOf } from "@/lib/emsp/freshness";

export function mapCountLabel(input: {
  loading: boolean;
  count: number;
  lastOkAt: Date | null;
  now: Date;
  labels: { loading: string; found: string; updatedAgo: string };
}): string {
  const { loading, count, lastOkAt, now, labels } = input;
  if (loading) return labels.loading;
  if (lastOkAt) {
    const age = freshnessOf(lastOkAt, now);
    if (age.stale && age.ageMinutes !== null) {
      return labels.updatedAgo.replace("{minutes}", String(age.ageMinutes));
    }
  }
  return `${count} ${labels.found}`;
}
```

- [ ] **Шаг 4. Тест зелёный**

Run: `NODE_ENV=test ./node_modules/.bin/vitest run src/components/mobile/roaming-map-age.test.ts`
Expected: PASS (4 случая).

- [ ] **Шаг 5. Включить функцию в карту** — в `src/components/mobile/roaming-map.tsx`:

  - в `RoamingMapLabels` добавить `updatedAgo: string`;
  - рядом с `const [loading, setLoading] = useState(false)` завести
    `const [lastOkAt, setLastOkAt] = useState<Date | null>(null)` и
    `const [tick, setTick] = useState(0)`;
  - в `runFetch` после `setLocations(body.locations)` — `setLastOkAt(new Date())`;
  - завести секундную стрелку, чтобы подпись старела сама:

```tsx
  // Возраст написан минутами, поэтому его достаточно пересчитывать раз в
  // полминуты: иначе метка появится только при следующем движении карты.
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, []);
```

  - подпись плашки:

```tsx
          <span
            className="rounded-full bg-card/95 px-3 py-2 text-[12px] text-muted backdrop-blur-sm"
            data-testid="roaming-map-count"
          >
            {mapCountLabel({
              loading,
              count: locations.length,
              lastOkAt,
              now: new Date(),
              labels,
              // tick только заставляет пересчитать подпись
              ...(void tick, {}),
            })}
          </span>
```

  (если линтер не примет `void tick` в объекте — поставить выше
  `const _ = tick;` с комментарием; смысл один: подпись зависит от стрелки.)

- [ ] **Шаг 6. Передать подпись со страницы** — в
  `src/app/[locale]/app/roaming/page.tsx` в объект `labels` добавить:

```ts
    updatedAgo: t("updatedAgo", { minutes: "{minutes}" }),
```

- [ ] **Шаг 7. Проверить типы и правила**

Run: `./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/eslint src/components/mobile/roaming-map.tsx src/components/mobile/roaming-map-age.ts src/app/\[locale\]/app/roaming/page.tsx`
Expected: обе команды без вывода.

- [ ] **Шаг 8. Коммит**

```bash
git add src/components/mobile/roaming-map-age.ts src/components/mobile/roaming-map-age.test.ts src/components/mobile/roaming-map.tsx "src/app/[locale]/app/roaming/page.tsx"
git commit -m "feat(emsp): карта называет возраст последних данных при потере связи"
```

---

## Задача 3: общий помощник фикстур

**Files:**

- Create: `tests/e2e/roaming-driver.ts`

Помощник строит каталог и сеансы под префиксом файла и убирает за собой.
Ничего не утверждает — это фикстура, а не тест.

- [ ] **Шаг 1. Написать помощник**

```ts
// tests/e2e/roaming-driver.ts
//
// Фикстуры восьми экранов водителя (этап 1 единого ТЗ). Один помощник на
// восемь файлов: восемь копий этих строк — это восемь мест, где назавтра
// разойдётся схема.
//
// Всё уникальное в базе берёт префикс файла. `fullyParallel: true` — файлы
// идут одновременно, и общая станция означала бы, что счётчик карты одного
// файла зависит от уборки другого.

import { Prisma, PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { FIXTURE_PASSWORD } from "./env";

/** Тот же хаб, что у кода: `PRIMARY_HUB_ID` в src/lib/emsp/hubs.ts. */
export const HUB = "hubject";

export type RoamingFixture = {
  prefix: string;
  party: { id: string; partyId: string; countryCode: string; name: string };
  driver: { id: string; username: string; password: string };
  other: { id: string; username: string };
};

export function driverNames(prefix: string) {
  return {
    driver: `e2e_${prefix}_driver`,
    other: `e2e_${prefix}_other`,
  };
}

/** Уборка по префиксу — и перед прогоном, и после него. */
export async function wipeRoaming(db: PrismaClient, prefix: string): Promise<void> {
  const names = driverNames(prefix);
  await db.roamingDispute.deleteMany({ where: { session: { sessionId: { startsWith: prefix } } } });
  await db.roamingCdr.deleteMany({ where: { cdrId: { startsWith: prefix } } });
  await db.roamingSession.deleteMany({ where: { sessionId: { startsWith: prefix } } });
  await db.roamingConnector.deleteMany({
    where: { evse: { evseId: { startsWith: `XE*${prefix.toUpperCase()}` } } },
  });
  await db.roamingEvse.deleteMany({ where: { evseId: { startsWith: `XE*${prefix.toUpperCase()}` } } });
  await db.roamingLocation.deleteMany({ where: { locationId: { startsWith: prefix } } });
  await db.roamingTariff.deleteMany({ where: { tariffId: { startsWith: prefix } } });
  await db.roamingParty.deleteMany({ where: { partyId: partyIdOf(prefix) } });
  await db.user.deleteMany({ where: { username: { in: [names.driver, names.other] } } });
}

/**
 * `party_id` OCPI — ровно три знака, и он же входит в уникальный ключ стороны.
 * Берётся из префикса, чтобы два файла не делили одну сторону.
 */
export function partyIdOf(prefix: string): string {
  const letters = prefix.replace(/[^a-z]/g, "").toUpperCase();
  return (letters + "XXX").slice(0, 3);
}

/** Водители и сторона CPO — с этого начинается любой из восьми файлов. */
export async function makeRoamingBase(
  db: PrismaClient,
  prefix: string,
  countryCode = "SK",
): Promise<RoamingFixture> {
  const names = driverNames(prefix);
  const hash = await bcrypt.hash(FIXTURE_PASSWORD, 10);
  const driver = await db.user.upsert({
    where: { username: names.driver },
    update: { passwordHash: hash },
    create: { username: names.driver, passwordHash: hash },
  });
  const other = await db.user.upsert({
    where: { username: names.other },
    update: { passwordHash: hash },
    create: { username: names.other, passwordHash: hash },
  });
  const party = await db.roamingParty.create({
    data: {
      hubId: HUB,
      countryCode,
      partyId: partyIdOf(prefix),
      role: "CPO",
      name: `E2E ${prefix} Network`,
      status: "CONNECTED",
      statusAt: new Date(),
    },
  });
  return {
    prefix,
    party: { id: party.id, partyId: party.partyId, countryCode, name: party.name },
    driver: { id: driver.id, username: names.driver, password: FIXTURE_PASSWORD },
    other: { id: other.id, username: names.other },
  };
}

/** Тариф оператора: энергия по цене за кВт·ч, как присылает CPO. */
export async function makeTariff(
  db: PrismaClient,
  fx: RoamingFixture,
  input: { suffix?: string; price?: number; currency?: string; timeZone?: string } = {},
): Promise<string> {
  const tariffId = `${fx.prefix}-tariff${input.suffix ?? ""}`;
  await db.roamingTariff.create({
    data: {
      hubId: HUB,
      partyRowId: fx.party.id,
      tariffId,
      currency: input.currency ?? "EUR",
      timeZone: input.timeZone ?? "Europe/Bratislava",
      elements: [
        {
          priceComponents: [{ type: "ENERGY", price: input.price ?? 0.45, stepSize: 1 }],
          restrictions: null,
        },
      ],
    },
  });
  return tariffId;
}

/**
 * Станция с точками. `statusAt` задаётся явно: возраст статуса — величина,
 * которую экраны показывают, и «только что» от «час назад» отличается строкой
 * на экране.
 */
export async function makeStation(
  db: PrismaClient,
  fx: RoamingFixture,
  input: {
    suffix: string;
    city?: string;
    lat?: number;
    lng?: number;
    timeZone?: string;
    open24?: boolean;
    evses: {
      suffix: string;
      status?: string;
      statusAt?: Date | null;
      maxPowerKw?: number;
      connectors: {
        connectorId: string;
        standard?: string;
        powerType?: string;
        maxPowerKw?: number;
        tariffIds?: string[];
      }[];
    }[];
  },
): Promise<{ id: string; locationId: string; evseIds: string[] }> {
  const locationId = `${fx.prefix}-loc-${input.suffix}`;
  const location = await db.roamingLocation.create({
    data: {
      hubId: HUB,
      partyRowId: fx.party.id,
      locationId,
      name: `E2E ${fx.prefix} station ${input.suffix}`,
      address: `E2E street ${input.suffix}`,
      city: input.city ?? "Bratislava",
      postalCode: "81101",
      countryCode: fx.party.countryCode,
      latitude: new Prisma.Decimal(input.lat ?? 48.15),
      longitude: new Prisma.Decimal(input.lng ?? 17.11),
      timeZone: input.timeZone ?? "Europe/Bratislava",
      openingHours: input.open24 === false ? null : { twentyfourseven: true },
      photos: [],
    },
  });

  const evseIds: string[] = [];
  for (const evse of input.evses) {
    const evseId = `XE*${fx.prefix.toUpperCase()}*E${evse.suffix}`;
    const row = await db.roamingEvse.create({
      data: {
        hubId: HUB,
        locationRowId: location.id,
        evseId,
        status: evse.status ?? "AVAILABLE",
        statusAt: evse.statusAt === undefined ? new Date() : evse.statusAt,
        maxPowerKw: new Prisma.Decimal(evse.maxPowerKw ?? 22),
        capabilities: [],
      },
    });
    for (const connector of evse.connectors) {
      await db.roamingConnector.create({
        data: {
          evseRowId: row.id,
          connectorId: connector.connectorId,
          standard: connector.standard ?? "IEC_62196_T2",
          format: "SOCKET",
          powerType: connector.powerType ?? "AC_3_PHASE",
          maxPowerKw: new Prisma.Decimal(connector.maxPowerKw ?? 22),
          tariffIds: connector.tariffIds ?? [],
        },
      });
    }
    evseIds.push(evseId);
  }

  return { id: location.id, locationId, evseIds };
}

/** Сеанс водителя. Станция необязательна: сеанс помнит EVSE ID строкой. */
export async function makeSession(
  db: PrismaClient,
  fx: RoamingFixture,
  input: {
    suffix: string;
    userId?: string;
    status?: "STARTING" | "CHARGING" | "STOPPING" | "COMPLETED" | "SETTLED" | "PAYMENT_DUE" | "FAILED";
    evseId?: string;
    evseRowId?: string | null;
    energyKwh?: number;
    runningCost?: number | null;
    holdAmount?: number;
    startedAt?: Date | null;
    lastSeenAt?: Date | null;
    endedAt?: Date | null;
    createdAt?: Date;
    currency?: string;
    quote?: Prisma.InputJsonValue;
  },
): Promise<{ id: string; sessionId: string }> {
  const sessionId = `${fx.prefix}-ses-${input.suffix}`;
  const row = await db.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId,
      partyRowId: fx.party.id,
      evseRowId: input.evseRowId ?? null,
      evseId: input.evseId ?? `XE*${fx.prefix.toUpperCase()}*E0`,
      userId: input.userId ?? fx.driver.id,
      status: input.status ?? "CHARGING",
      currency: input.currency ?? "EUR",
      quote: input.quote ?? { markupTotal: 1.8, total: 11.8 },
      holdAmount: new Prisma.Decimal(input.holdAmount ?? 20),
      energyKwh: new Prisma.Decimal(input.energyKwh ?? 12.5),
      runningCost:
        input.runningCost === null
          ? null
          : new Prisma.Decimal(input.runningCost ?? 10),
      startedAt: input.startedAt === undefined ? new Date() : input.startedAt,
      lastSeenAt: input.lastSeenAt === undefined ? new Date() : input.lastSeenAt,
      endedAt: input.endedAt ?? null,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    },
  });
  return { id: row.id, sessionId };
}

/**
 * Итоговая запись оператора. Разбивка обязательна: чек без неё не собирается
 * вовсе (`ReceiptBreakdownMissingError`) — и это нарочно, по такому чеку спор
 * не разобрать.
 */
export async function makeCdr(
  db: PrismaClient,
  fx: RoamingFixture,
  input: {
    suffix: string;
    sessionRowId: string;
    evseId: string;
    energyKwh?: number;
    cpoTotal?: number;
    vatAmount?: number | null;
    currency?: string;
    startedAt?: Date;
    endedAt?: Date;
  },
): Promise<{ cdrId: string }> {
  const cdrId = `${fx.prefix}-cdr-${input.suffix}`;
  const started = input.startedAt ?? new Date("2026-12-18T09:00:00.000Z");
  const ended = input.endedAt ?? new Date("2026-12-18T10:05:00.000Z");
  await db.roamingCdr.create({
    data: {
      hubId: HUB,
      cdrId,
      sessionRowId: input.sessionRowId,
      evseId: input.evseId,
      currency: input.currency ?? "EUR",
      totalEnergyKwh: new Prisma.Decimal(input.energyKwh ?? 22.5),
      totalTimeSec: 3900,
      totalParkingSec: 0,
      cpoTotal: new Prisma.Decimal(input.cpoTotal ?? 10),
      vatAmount: input.vatAmount === null ? null : new Prisma.Decimal(input.vatAmount ?? 2),
      periods: [],
      breakdown: {
        lines: [
          { type: "ENERGY", quantity: 22.5, unitPrice: 0.45, amount: 10.13 },
        ],
        total: 10.13,
      },
      startedAt: started,
      endedAt: ended,
    },
  });
  return { cdrId };
}
```

- [ ] **Шаг 2. Проверить типы**

Run: `./node_modules/.bin/tsc --noEmit`
Expected: без вывода.

- [ ] **Шаг 3. Коммит**

```bash
git add tests/e2e/roaming-driver.ts
git commit -m "test(emsp): общие фикстуры экранов водителя для браузерных прогонов"
```

---

## Задачи 4–11: по файлу на экран

У всех восьми файлов одна рамка. Приводится один раз; в каждой задаче
меняются только префикс, фикстуры и случаи.

```ts
import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";
import { E2E_BASE_URL, E2E_ROAMING_BASE_URL, ROAMING_SKIP, e2ePrisma } from "./env";
import { makeRoamingBase, wipeRoaming, type RoamingFixture } from "./roaming-driver";

const prisma = e2ePrisma();
const PREFIX = "<свой>";

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL });

let fx: RoamingFixture;

test.beforeAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  fx = await makeRoamingBase(prisma, PREFIX);
  // …станции и сеансы файла
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});
```

Блок со второй сборкой — всегда так:

```ts
test.describe("со станциями в каталоге", () => {
  test.use({ baseURL: E2E_ROAMING_BASE_URL ?? E2E_BASE_URL });
  test.skip(!E2E_ROAMING_BASE_URL, ROAMING_SKIP);
  // …случаи
});
```

### Задача 4: экран 1 — карта станций

**Files:** Create `tests/e2e/roaming-map.mobile.spec.ts`. Префикс `rmap`.

- [ ] **Шаг 1.** Фикстуры: две станции в первом кадре (`lat 48.15, lng 17.11`
  и `48.2, 17.2`), у каждой точка `AVAILABLE` со свежим `statusAt` и разъём с
  тарифом.
- [ ] **Шаг 2.** Случай «без договора с хабом»: вход водителем,
  `/en/app/roaming` → виден `roaming-map` (полотно), `roaming-closed`
  содержит «Roaming through the hub is not connected yet»,
  `roaming-map-empty` — то же слово (не «No stations here»),
  `roaming-map-count` — `0 found`.
- [ ] **Шаг 3.** Случай «ссылки на соседние экраны»: кнопки «Scan the charger»
  и «Charging history» ведут на `/en/app/roaming/scan` и `/en/app/roaming/history`.
- [ ] **Шаг 4.** Блок второй сборки, случай «станции в кадре»:
  `roaming-map-count` содержит `2 found`, `roaming-map-empty` не виден,
  `roaming-closed` не виден.
- [ ] **Шаг 5.** Блок второй сборки, случай «потеря связи»: после загрузки
  `await page.context().setOffline(true)`, движение карты
  (`page.locator('canvas.maplibregl-canvas').hover()` + `page.mouse.wheel(0, -200)`),
  затем ожидание метки: `roaming-map-count` содержит `updated` и `min ago`, а
  счётчик найденных не обнулился (`roaming-map-empty` по-прежнему скрыт).
  Возраст появляется не раньше минуты, поэтому ожидание — `expect(...).toContainText(..., { timeout: 90_000 })`
  и у случая свой `test.setTimeout(150_000)`.
- [ ] **Шаг 6.** Запустить файл, если названа вторая сборка; иначе — только
  проверка типов. Run: `./node_modules/.bin/tsc --noEmit`.
- [ ] **Шаг 7.** Коммит: `test(emsp): браузерный сценарий карты станций`.

### Задача 5: экран 2 — фильтры

**Files:** Create `tests/e2e/roaming-filters.mobile.spec.ts`. Префикс `rflt`.

- [ ] **Шаг 1.** Фикстуры: одна станция с разъёмом `IEC_62196_T2` на 22 кВт и
  тарифом.
- [ ] **Шаг 2.** Случай «лист открывается и уходит в адрес»: нажать
  `roaming-filters` → виден `roaming-filter-sheet`; выбрать мощность «от 50»,
  нажать «Apply» → в адресе `powerMin=50`, на кнопке фильтров счётчик `1`.
- [ ] **Шаг 3.** Случай «сброс»: «Reset» → адрес без параметров фильтра,
  счётчик пропал.
- [ ] **Шаг 4.** Случай «оплата в PLWT закрыта»: в листе виден текст
  «Paying in PLWT is not switched on», переключатель `disabled`.
- [ ] **Шаг 5.** Блок второй сборки: с `?powerMin=150` станция 22 кВт
  отфильтрована — `roaming-map-count` = `0 found`, `roaming-map-empty`
  содержит «No stations here» (а не «not connected yet»); без фильтра —
  `1 found`.
- [ ] **Шаг 6.** `./node_modules/.bin/tsc --noEmit`.
- [ ] **Шаг 7.** Коммит: `test(emsp): браузерный сценарий фильтров карты`.

### Задача 6: экран 3 — карточка станции

**Files:** Create `tests/e2e/roaming-location.mobile.spec.ts`. Префикс `rloc`.

- [ ] **Шаг 1.** Фикстуры: станция с двумя точками — у первой разъём `1` с
  тарифом и `statusAt` 15 минут назад, у второй разъём `1` без тарифа и
  `statusAt: null`.
- [ ] **Шаг 2.** Случай «без договора карточки нет»: `/en/app/roaming/l/<id>`
  отвечает 404 (`page.goto` → `response.status() === 404`), и выдуманный id —
  тоже 404.
- [ ] **Шаг 3.** Блок второй сборки, случай «карточка целиком»: имя станции,
  адрес, «Energy is supplied by E2E rloc Network», «Poolwatt is the
  intermediary», «Opening hours: 24/7».
- [ ] **Шаг 4.** Блок второй сборки, случай «разъём с ценой ведёт на старт»:
  ссылка «from 0.45 EUR / kWh» и её `href` содержит
  `/en/app/roaming/start?evse=`; переход открывает экран 5.
- [ ] **Шаг 5.** Блок второй сборки, случай «разъём без тарифа»: текст
  «The operator did not send a price» виден, и во второй карточке точки нет
  ни одной ссылки на старт.
- [ ] **Шаг 6.** Блок второй сборки, случай «возраст статуса»: у первой точки
  «updated 15 min ago», у второй — «The operator has not reported the status».
- [ ] **Шаг 7.** `./node_modules/.bin/tsc --noEmit`.
- [ ] **Шаг 8.** Коммит: `test(emsp): браузерный сценарий карточки станции`.

### Задача 7: экран 4 — сканер QR

**Files:** Create `tests/e2e/roaming-scan.mobile.spec.ts`. Префикс `rscn`.

- [ ] **Шаг 1.** Фикстуры: станция с одной точкой (её `evseId` — в слитной
  форме для ручного ввода).
- [ ] **Шаг 2.** Случай «без договора»: `/en/app/roaming/scan` открывается,
  виден `roaming-closed`, поле ручного ввода на месте.
- [ ] **Шаг 3.** Случай «контракт водителя отвергнут»: ввести `SK*PWT*C1234`,
  нажать «Submit» → виден текст «This is not a charger code», и запроса к
  каталогу не было (`roaming-scan-unknown` скрыт).
- [ ] **Шаг 4.** Случай «годный код, которого нет в каталоге»: ввести
  `SK*ZZZ*E999` → виден `roaming-scan-unknown` с «There is no such charger in
  the catalogue».
- [ ] **Шаг 5.** Блок второй сборки: ввести `evseId` фикстуры в слитной форме
  (`XEXRSCNE1` → так, как принимает разбор: без звёздочек) → браузер уходит на
  `/en/app/roaming/l/<id>`.
- [ ] **Шаг 6.** `./node_modules/.bin/tsc --noEmit`.
- [ ] **Шаг 7.** Коммит: `test(emsp): браузерный сценарий сканера QR`.

### Задача 8: экран 5 — подтверждение старта

**Files:** Create `tests/e2e/roaming-start.mobile.spec.ts`. Префикс `rstr`.

- [ ] **Шаг 1.** Фикстуры: станция с разъёмом `1` (тариф 0.45 EUR/кВт·ч) и
  разъёмом `2` без тарифа.
- [ ] **Шаг 2.** Случай «без параметров — 404»: `/en/app/roaming/start` →
  статус 404.
- [ ] **Шаг 3.** Случай «без договора»: `?evse=…&connector=1` →
  `roaming-start-closed` содержит «Roaming through the hub is not connected yet».
- [ ] **Шаг 4.** Блок второй сборки, случай «точки нет»:
  `?evse=XE*NOPE*E1&connector=1` → «There is no such charger in the catalogue».
- [ ] **Шаг 5.** Блок второй сборки, случай «разъём без тарифа»:
  `connector=2` → «The operator did not send a price for this connector».
- [ ] **Шаг 6.** Блок второй сборки, случай «полный расчёт»: `connector=1` →
  видны «Operator price», «Poolwatt fee», «Total», «Held on the account», и
  сумма наценки не ноль; кнопка `roaming-start` неактивна (`toBeDisabled`), а
  `roaming-start-closed` объясняет почему («Crypto acquiring is not connected»).
- [ ] **Шаг 7.** Блок второй сборки, случай «выбор объёма»: нажатие «50 kWh»
  меняет адрес (`kwh=50`) и итог растёт против `kwh=10`.
- [ ] **Шаг 8.** `./node_modules/.bin/tsc --noEmit`.
- [ ] **Шаг 9.** Коммит: `test(emsp): браузерный сценарий подтверждения старта`.

### Задача 9: экран 6 — ход зарядки

**Files:** Create `tests/e2e/roaming-live.mobile.spec.ts`. Префикс `rliv`.

- [ ] **Шаг 1.** Фикстуры: станция с точкой; сеанс водителя `CHARGING`
  (12.5 кВт·ч, стоимость 17, удержание 20, `lastSeenAt` 4 минуты назад); сеанс
  второго водителя `CHARGING`; сеанс водителя `COMPLETED` без итоговой записи.
- [ ] **Шаг 2.** Случай «чужой сеанс не существует»: `/en/app/roaming/s/<чужой>`
  → 404.
- [ ] **Шаг 3.** Случай «свой сеанс»: кВт·ч `12.50`, «Time», «Running cost»
  `17.00 EUR`, доля удержания `85%`, полоса красная и видна строка
  «More than 80% of the held amount is used», `roaming-live-stale` содержит
  «updated 4 min ago».
- [ ] **Шаг 4.** Случай «стоп отвечает причиной»: нажать `roaming-stop` →
  `roaming-stop-error` содержит «not connected yet» (гейт закрыт), сеанс в базе
  остался `CHARGING`.
- [ ] **Шаг 5.** Случай «кончилась, итога нет»: у `COMPLETED` сеанса видно
  «Waiting for the operator's final record», кнопки `roaming-stop` нет, ссылки
  на чек нет.
- [ ] **Шаг 6.** Случай «потеря связи не стирает цифру»:
  `setOffline(true)`, подождать два круга опроса (31 с), кВт·ч по-прежнему
  `12.50`, метка возраста на месте.
- [ ] **Шаг 7.** `./node_modules/.bin/tsc --noEmit`.
- [ ] **Шаг 8.** Коммит: `test(emsp): браузерный сценарий хода зарядки`.

### Задача 10: экран 7 — итог и чек

**Files:** Create `tests/e2e/roaming-receipt.mobile.spec.ts`. Префикс `rrcp`.

- [ ] **Шаг 1.** Фикстуры: станция в поясе `Europe/Prague`; сеанс `SETTLED` с
  итоговой записью (22.5 кВт·ч, CPO 10, НДС 2, удержание 20, снимок расчёта с
  `markupTotal: 1.8`); сеанс `COMPLETED` без записи; сеанс второго водителя с
  записью.
- [ ] **Шаг 2.** Случай «итога нет»: `roaming-no-receipt` содержит «There is no
  final record from the operator yet».
- [ ] **Шаг 3.** Случай «чужой чек»: 404.
- [ ] **Шаг 4.** Случай «чек целиком»: в `roaming-receipt` — `22.500 kWh`,
  «Energy is supplied by E2E rrcp Network», «Poolwatt is the intermediary»,
  «Operator price» `10.00 EUR`, «Poolwatt fee» `1.80 EUR`, «Total» `11.80 EUR`,
  «VAT (SK)» `2.00 EUR`, «Charged» и «Returned» — «not yet known», номер записи.
- [ ] **Шаг 5.** Случай «время в поясе станции»: строка «From» содержит время
  по Праге (`10:00` для `09:00Z` зимой), а не UTC.
- [ ] **Шаг 6.** Случай «печать»: ссылка «Print» ведёт на `…/receipt/print`, и
  там тот же `roaming-receipt` с теми же суммами.
- [ ] **Шаг 7.** Случай «спор заводится один раз»: нажать
  `roaming-dispute-open`, заполнить «What is wrong with the amount», нажать
  `roaming-dispute-submit` → `roaming-dispute-sent` содержит номер записи; в
  базе ровно одна строка `RoamingDispute` на сеанс и строка `AuditLog` с
  `roaming.dispute.opened`; после перезагрузки страницы формы нет, а
  `roaming-dispute-status` содержит «The dispute is open».
- [ ] **Шаг 8.** `./node_modules/.bin/tsc --noEmit`.
- [ ] **Шаг 9.** Коммит: `test(emsp): браузерный сценарий чека и спора о сумме`.

### Задача 11: экран 8 — история зарядок

**Files:** Create `tests/e2e/roaming-history.mobile.spec.ts`. Префикс `rhst`.

- [ ] **Шаг 1.** Фикстуры: 22 сеанса водителя (чтобы была вторая страница),
  из них один `SETTLED` с итоговой записью, с разными `createdAt` (от 1 до 22
  дней назад); у второго водителя ни одного.
- [ ] **Шаг 2.** Случай «пусто»: войти вторым водителем →
  `roaming-history-empty` содержит «No charging sessions yet».
- [ ] **Шаг 3.** Случай «строки»: у водителя видно 20 строк, у первой — сумма
  `10.00 EUR`, кВт·ч `12.50`, состояние, и у сеанса с записью — ссылка «Receipt».
- [ ] **Шаг 4.** Случай «ещё»: кнопка «Older» открывает страницу с курсором, и
  на ней оставшиеся 2 строки.
- [ ] **Шаг 5.** Случай «фильтр дат»: `from` за три дня до сегодня → в списке
  только сеансы моложе, кнопки «Older» нет.
- [ ] **Шаг 6.** Случай «выгрузка CSV»: взять `href` у
  `roaming-history-csv`, `page.request.get(href)` → статус 200,
  `content-type` `text/csv; charset=utf-8`, `content-disposition` с именем
  файла, первая строка —
  `started;time_zone;station;operator;evse_id;status;kwh;cost;currency;session_id`,
  и в теле есть `Europe/Bratislava` и `sessionId` фикстуры.
- [ ] **Шаг 7.** `./node_modules/.bin/tsc --noEmit`.
- [ ] **Шаг 8.** Коммит: `test(emsp): браузерный сценарий истории зарядок`.

---

## Задача 12: документы и сторожа

**Files:**

- Modify: `docs/integration/roaming-test-plan.md`
- Modify: `docs/integration/roaming-backlog.md`
- Modify: `CLAUDE.md`
- Modify: `inbox/TZ-STATUS.md` (вне git)

- [ ] **Шаг 1. План тестирования**: восемь файлов и правка карты — в разделы
  покрытия; счёт файлов пересчитать (сторож `roaming-test-plan-doc.test.ts`
  сам поймает расхождение).
- [ ] **Шаг 2. Бэклог**: задача 1.2.2 → `сделано`, сводку пересчитать.
- [ ] **Шаг 3. CLAUDE.md**: в рецепт репетиционного прогона добавить вторую
  сборку с открытым гейтом и `E2E_ROAMING_BASE_URL`, со словами о том, зачем
  она и почему безопасна.
- [ ] **Шаг 4. Прогон сторожей документов**

Run: `POOLWATT_TESTS_NETWORK=1 NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/`
Expected: все файлы зелёные.

- [ ] **Шаг 5. Коммит**

```bash
git add docs/integration CLAUDE.md
git commit -m "docs(emsp): план тестирования, бэклог и рецепт прогона сведены со сценариями экранов"
```

- [ ] **Шаг 6. Отчёт владельцу** по протоколу из трёх частей, с MP3 (RU + SK),
  и честной строкой: сценарии написаны, но здесь не прогнаны — нужна отдельная
  машина.
