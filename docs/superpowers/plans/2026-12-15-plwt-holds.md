# Оплата зарядки в PLWT удержанием Trientes — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans
> to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** водитель платит за зарядку токеном PLWT из своего кошелька Trientes;
сайт учитывает удержание, ведёт сеанс, выдаёт чек — и в сеть не ходит.

**Architecture:** отдельная модель `PlwtChargeSession` (водителю не нужна
учётная запись), служебный API `/api/internal/plwt` только для оракула с
127.0.0.1, гейт `plwtHoldsOpen` закрыт по умолчанию, терминал персонала на
странице пункта, живой канал `plwt.<sessionId>`.

**Tech Stack:** Next.js 16 App Router, Prisma 5, Postgres, Redis (§15),
`@noble/hashes` (blake2b-256), vitest, Playwright.

Проект: `docs/superpowers/specs/2026-12-15-plwt-holds-design.md`.
Поручение: `inbox/2026-12-15-poolwatt-bot-task-plwt-holds.md` (вне git).

Везде ниже тесты запускаются так (CLAUDE.md, «Known gotchas»):

```bash
cd ~/poolwatt
NODE_ENV=test DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local \
  | tr -d '"' | sed 's|/poolwatt?|/poolwatt_test?|')" npx vitest run <путь>
```

---

### Task 1: код сессии, sessionRef и QR

**Files:**
- Create: `src/lib/plwt/session-ref.ts`
- Create: `src/lib/plwt/session-ref.test.ts`
- Modify: `package.json` (прямая зависимость `@noble/hashes`)

- [x] **Step 1: прямая зависимость**

```bash
cd ~/poolwatt && NODE_ENV=development npm install @noble/hashes
```

- [ ] **Step 2: падающий тест с векторами поручения**

`src/lib/plwt/session-ref.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { newSessionCode, sessionRef, plwtQr } from "./session-ref";

describe("sessionRef", () => {
  it("совпадает с векторами команды Trientes", () => {
    expect(sessionRef("A7K2-0915")).toBe(
      "0x7771c093a29b7644724474084f0a8c61687adeb126a74976964ac57e65f0401f",
    );
    expect(sessionRef("rehearsal-1")).toBe(
      "0x4cabbc8d5b3d59b5202dfd404861bb4ad2ef0c4d06c74bc6d27f3166620f5e26",
    );
  });
});

describe("newSessionCode", () => {
  it("16 знаков [A-Za-z0-9]", () => {
    for (let i = 0; i < 50; i += 1) {
      expect(newSessionCode()).toMatch(/^[A-Za-z0-9]{16}$/);
    }
  });

  it("не повторяется", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newSessionCode()));
    expect(seen.size).toBe(200);
  });
});

describe("plwtQr", () => {
  it("ровно четыре параметра в порядке поручения", () => {
    expect(plwtQr({ station: "tr5Abc", code: "A7K2", kwh: 20 })).toBe(
      "trientes:plwt?instance=1&station=tr5Abc&session=A7K2&kwh=20",
    );
  });

  it("кВт·ч до трёх знаков, без хвостовых нулей", () => {
    expect(plwtQr({ station: "tr1", code: "c", kwh: 2.5 })).toContain("kwh=2.5");
    expect(plwtQr({ station: "tr1", code: "c", kwh: 2.125 })).toContain("kwh=2.125");
  });
});
```

- [ ] **Step 3: запустить — должен падать**

Ожидание: `Cannot find module './session-ref'`.

- [ ] **Step 4: реализация**

`src/lib/plwt/session-ref.ts` — алфавит `A-Za-z0-9`, `crypto.randomInt`,
blake2b-256 от `plwt:1:<код>` через `@noble/hashes/blake2.js`, сборка QR
вручную (не `URLSearchParams`: порядок параметров задан поручением и кошелёк
отклоняет лишние).

- [ ] **Step 5: тест зелёный, коммит**

```bash
git add package.json package-lock.json src/lib/plwt/
git commit -m "feat(plwt): код сессии, sessionRef и QR кошелька Trientes"
```

---

### Task 2: гейт `plwtHoldsOpen`

**Files:**
- Modify: `src/lib/exchange/gates.ts`
- Modify: `src/lib/exchange/gates.test.ts`

- [ ] **Step 1: падающий тест**

```ts
describe("plwtHoldsOpen", () => {
  const full = {
    PLWT_HOLDS: "open",
    PLWT_STATION_ADDRESS: "tr5Abc",
    PLWT_ORACLE_TOKEN_SHA256: "a".repeat(64),
  };
  it("закрыт по умолчанию", () => expect(plwtHoldsOpen({})).toBe(false));
  it("открыт только при всех трёх", () => {
    expect(plwtHoldsOpen(full)).toBe(true);
    expect(plwtHoldsOpen({ ...full, PLWT_HOLDS: "" })).toBe(false);
    expect(plwtHoldsOpen({ ...full, PLWT_STATION_ADDRESS: "" })).toBe(false);
    expect(plwtHoldsOpen({ ...full, PLWT_ORACLE_TOKEN_SHA256: "" })).toBe(false);
  });
});
```

- [ ] **Step 2: реализация** — `plwtHoldsOpen(env)` и
  `assertPlwtHoldsOpen(env)` рядом с `coopPayoutContractOpen`, с таким же
  комментарием «что значит закрыто».

- [ ] **Step 3: тесты, коммит**

```bash
git commit -am "feat(plwt): гейт PLWT_HOLDS, закрытый по умолчанию"
```

---

### Task 3: модель `PlwtChargeSession`

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/<timestamp>_plwt_charge_session/migration.sql`

- [ ] **Step 1: enum и две модели**

```prisma
enum PlwtSessionStatus {
  AWAITING_HOLD
  EXPIRED_UNPAID
  ACTIVE
  FINISHING
  SETTLED
}

model PlwtChargeSession {
  id          String @id @default(cuid())
  pointId     String
  point       AcceptancePoint @relation(fields: [pointId], references: [id], onDelete: Cascade)
  connectorId String
  connector   PointConnector  @relation(fields: [connectorId], references: [id], onDelete: Cascade)

  code       String @unique
  sessionRef String @unique

  requestedKwh Decimal @db.Decimal(18, 3)
  plannedKwh   Decimal @default(0) @db.Decimal(18, 3)
  deliveredKwh Decimal @default(0) @db.Decimal(18, 3)

  status PlwtSessionStatus @default(AWAITING_HOLD)

  createdAt    DateTime  @default(now())
  payExpiresAt DateTime
  startedAt    DateTime?
  lastMeterAt  DateTime?
  endedAt      DateTime?

  holdId         String?
  payer          String?
  heldUnits      BigInt    @default(0)
  capturedUnits  BigInt    @default(0)
  refundedUnits  BigInt    @default(0)
  holdExpiresAt  DateTime?

  openBlock   BigInt?
  openTx      String?
  closeBlock  BigInt?
  closeTx     String?
  closeReason String?

  simulated       Boolean @default(false)
  idempotencyKey  String? @unique
  createdByUserId String?

  ticks PlwtSessionTick[]

  @@index([status, payExpiresAt])
  @@index([pointId, status])
  @@index([status, lastMeterAt])
}

model PlwtSessionTick {
  id        String            @id @default(cuid())
  sessionId String
  session   PlwtChargeSession @relation(fields: [sessionId], references: [id], onDelete: Cascade)
  at        DateTime          @default(now())
  kwhTotal  Decimal           @db.Decimal(18, 3)
  powerKw   Decimal?          @db.Decimal(8, 2)

  @@index([sessionId, at])
}
```

Обратные связи: `plwtSessions PlwtChargeSession[]` в `AcceptancePoint` и
`PointConnector`.

- [ ] **Step 2: миграция против тестовой базы**

```bash
cd ~/poolwatt
DATABASE_URL="…/poolwatt_test?…" npx prisma migrate dev --name plwt_charge_session
```

- [ ] **Step 3: коммит**

```bash
git add prisma/ && git commit -m "feat(plwt): таблица сеансов PLWT и показаний имитатора"
```

---

### Task 4: доступ оракула

**Files:**
- Create: `src/lib/plwt/oracle-auth.ts`
- Create: `src/lib/plwt/oracle-auth.test.ts`

- [ ] **Step 1: падающий тест** — четыре случая раздела 5.0:

```ts
const TOKEN = "f".repeat(64);
const env = {
  PLWT_HOLDS: "open",
  PLWT_STATION_ADDRESS: "tr5Abc",
  PLWT_ORACLE_TOKEN_SHA256: createHash("sha256").update(TOKEN).digest("hex"),
};

it("снаружи через nginx — 403 даже с верным токеном", () => {
  expect(
    checkOracleRequest(
      new Headers({ "x-forwarded-for": "1.2.3.4", authorization: `Bearer ${TOKEN}` }),
      env,
    ),
  ).toEqual({ ok: false, status: 403, error: expect.any(String) });
});

it("X-Real-IP тоже 403", …);
it("локально без токена — 401", …);
it("неверный токен той же длины — 401", …);
it("верный токен локально — ok", () =>
  expect(checkOracleRequest(new Headers({ authorization: `Bearer ${TOKEN}` }), env))
    .toEqual({ ok: true }));
it("закрытый гейт — 503 раньше токена", () =>
  expect(checkOracleRequest(new Headers(), {}).status).toBe(503));
```

- [ ] **Step 2: реализация** `checkOracleRequest(headers, env)`:
  1) `x-forwarded-for`/`x-real-ip` → 403; 2) `!plwtHoldsOpen(env)` → 503;
  3) sha256 + `timingSafeEqual` по 32 байта → 401; иначе `{ ok: true }`.

- [ ] **Step 3: тест-сторож** `src/lib/plwt/localhost-trust.test.ts`:
  обойти `src/**/*.ts(x)`, падать, если `x-forwarded-for` или `x-real-ip`
  читает кто-то кроме `src/lib/plwt/oracle-auth.ts`.

- [ ] **Step 4: тесты, коммит**

```bash
git add src/lib/plwt/ && git commit -m "feat(plwt): доступ оракула — только 127.0.0.1 и только по токену"
```

---

### Task 5: сервис — создание и список

**Files:**
- Create: `src/lib/plwt/hold-service.ts`
- Create: `src/lib/plwt/__fixtures__/plwt-point.ts`
- Create: `src/lib/plwt/hold-service.test.ts`

- [ ] **Step 1: фикстура пункта** — сеть, пункт, один разъём 22 кВт, зона;
  `wipePlwtPoint(prefix)` чистит за собой, как `__fixtures__/charge-point.ts`.

- [ ] **Step 2: падающие тесты** `createSession`: план 0 и статус
  `AWAITING_HOLD`; `payExpiresAt` = создание + 10 мин; `requestedKwh` ниже
  `PLWT_MIN_KWH` и выше 50 — отказ; чужой разъём (другого пункта) — отказ;
  `simulated = true` только когда `pointId === PLWT_SIM_POINT_ID`;
  `listSessions` возвращает `awaiting` и `live` по отдельности.

- [ ] **Step 3: реализация** `createSession`, `listSessions`, `sessionView`.
  Код сессии проверяется на уникальность в транзакции; `AuditLog` на
  создание.

- [ ] **Step 4: тесты, коммит**

```bash
git commit -am "feat(plwt): создание сеанса PLWT и список для оракула"
```

---

### Task 6: удержание и гонка

**Files:**
- Modify: `src/lib/plwt/hold-service.ts`
- Create: `src/lib/plwt/hold-race.test.ts`

- [ ] **Step 1: падающие тесты** `acceptHold`:
  принято → `ACTIVE`, `plannedKwh = min(requestedKwh, heldUnits/1000)`;
  второй вызов → `not-awaiting`; после `payExpiresAt` → `pay-expired`;
  `amountUnits < PLWT_MIN_KWH*1000` → `below-min`.

- [ ] **Step 2: конкурентный тест** — два `acceptHold` с разными `holdId`
  запускаются `Promise.all`; ровно один `accepted: true`, второй
  `not-awaiting`; в базе `holdId` первого.

- [ ] **Step 3: реализация** — `SELECT … FOR UPDATE` на строке сессии внутри
  `prisma.$transaction`, `AuditLog`, после коммита — событие в канал.

- [ ] **Step 4: тесты, коммит**

```bash
git commit -am "feat(plwt): приём удержания под блокировкой строки"
```

---

### Task 7: списания, остановка, расчёт, имитатор

**Files:**
- Modify: `src/lib/plwt/hold-service.ts`
- Modify: `src/lib/plwt/hold-service.test.ts`

- [ ] **Step 1: падающие тесты**
  `recordCaptured` растёт, меньшее — ошибка `captured-not-growing`;
  `requestStop` → `FINISHING`, повтор отвечает тем же;
  `settleSession` → `SETTLED`, `endedAt`, `refundedUnits`, чек собирается;
  `simMeter` — 403 при пустом `PLWT_SIM_POINT_ID`, 403 на не-имитации,
  `powerKw` выше мощности разъёма — отказ, `kwhTotal` не больше, чем было —
  отказ, выше `plannedKwh` — срезается планом и сеанс уходит в `FINISHING`.

- [ ] **Step 2: реализация** — каждая операция в своей транзакции под
  `FOR UPDATE`, `AuditLog` в той же транзакции, события в канал после
  коммита.

- [ ] **Step 3: тесты, коммит**

```bash
git commit -am "feat(plwt): списания, остановка, расчёт и имитатор зарядника"
```

---

### Task 8: чек §46

**Files:**
- Create: `src/lib/plwt/receipt.ts`
- Create: `src/lib/plwt/receipt.test.ts`
- Create: `src/app/[locale]/plwt/[code]/page.tsx`

- [ ] **Step 1: падающий тест** — чек рассчитанного сеанса содержит пункт,
  разъём, начало и конец, кВт·ч, списано PLWT, возвращено PLWT, блок и
  транзакцию закрытия; денежных полей нет вовсе; у имитации — признак
  `simulated: true`. Нерассчитанный сеанс чека не даёт.

- [ ] **Step 2: реализация** `buildPlwtReceipt(session)` и
  `readPlwtReceiptByCode(code)`.

- [ ] **Step 3: страница** `/{locale}/plwt/[code]` — открыта без входа, по
  коду; «Имитация зарядки» крупно, когда `simulated`.

- [ ] **Step 4: тесты, коммит**

```bash
git add src/lib/plwt src/app/\[locale\]/plwt
git commit -m "feat(plwt): чек §46 в кВт·ч и PLWT и страница чека по коду"
```

---

### Task 9: служебный API

**Files:**
- Create: `src/app/api/internal/plwt/sessions/route.ts`
- Create: `src/app/api/internal/plwt/sessions/[id]/hold/route.ts`
- Create: `src/app/api/internal/plwt/sessions/[id]/captured/route.ts`
- Create: `src/app/api/internal/plwt/sessions/[id]/stop/route.ts`
- Create: `src/app/api/internal/plwt/sessions/[id]/settled/route.ts`
- Create: `src/app/api/internal/plwt/sessions/[id]/sim-meter/route.ts`
- Create: `src/lib/plwt/route-helpers.ts`
- Create: `src/lib/plwt/api.test.ts`

- [ ] **Step 1: падающий тест** — маршруты вызываются как функции с
  `new NextRequest(...)`: 403 с `x-forwarded-for`, 401 без токена и с
  неверным, 400 без `Idempotency-Key`, 200 с верным токеном, 409 с телами из
  раздела 5.2.

- [ ] **Step 2: реализация** — `withOracle(request, run)` в
  `route-helpers.ts`: проверка доступа, разбор тела через zod, `idempotent()`
  из `src/lib/exchange/api.ts` с `userKey: "plwt-oracle"`.

- [ ] **Step 3: тесты, коммит**

```bash
git add src/app/api/internal src/lib/plwt
git commit -m "feat(plwt): служебный API оракула /api/internal/plwt"
```

---

### Task 10: живой канал

**Files:**
- Modify: `src/lib/exchange/realtime.ts`
- Modify: `src/lib/exchange/realtime.test.ts`
- Modify: `src/app/api/v1/realtime/ticket/route.ts`
- Create: `src/lib/plwt/notify.ts`

- [ ] **Step 1: падающий тест** — `isKnownChannel("plwt.abc")` истинно,
  `isPublicChannel("plwt.abc")` ложно, `plwtChannel(id)` даёт `plwt.<id>`.

- [ ] **Step 2: реализация** — седьмой вид в регулярке, `plwtChannel`,
  `notifyPlwtSession` в `src/lib/plwt/notify.ts`.

- [ ] **Step 3: билет** — в маршруте билета канал `plwt.<id>` выдаётся,
  только если `maySeePoint` для пункта этой сессии истинно.

- [ ] **Step 4: тесты, коммит**

```bash
git commit -am "feat(plwt): живой канал сеанса PLWT для терминала"
```

---

### Task 11: терминал станции

**Files:**
- Create: `src/app/[locale]/me/charger-operator/[id]/points/[pointId]/plwt-actions.ts`
- Create: `src/app/[locale]/me/charger-operator/[id]/points/[pointId]/plwt-actions.test.ts`
- Create: `src/components/plwt/plwt-terminal.tsx`
- Modify: `src/app/[locale]/me/charger-operator/[id]/points/[pointId]/page.tsx`
- Modify: `messages/en.json`, `messages/ru.json`

- [ ] **Step 1: падающий тест прав** — `createPlwtSessionAction` без входа
  отказывает; сотрудник чужого пункта отказывает; персонал этого пункта
  создаёт; `stopPlwtSessionAction` те же три случая.

- [ ] **Step 2: реализация действий** — `maySeePoint`, затем сервис.

- [ ] **Step 3: клиентский компонент** — выбор разъёма и кВт·ч (от
  `PLWT_MIN_KWH` до 50), «Создать сессию», QR (`qrcode`), код текстом,
  обратный отсчёт, четыре состояния хода через `useChannel`, кнопка
  «Остановить зарядку», «Имитация зарядки» при `simulated`. При закрытом
  гейте — одна строка «оплата PLWT ещё не подключена» и ничего больше.

- [ ] **Step 4: словари** — ключи в `en.json` и `ru.json`, затем
  `npx tsx scripts/translate-messages.ts` для остальных языков.

- [ ] **Step 5: тесты, сборка, коммит**

```bash
npm run build
git add -A src messages && git commit -m "feat(plwt): терминал станции — сессия, QR и ход зарядки"
```

---

### Task 12: воркер — просрочки

**Files:**
- Modify: `src/lib/plwt/hold-service.ts`
- Modify: `src/lib/plwt/hold-service.test.ts`
- Modify: `worker/index.ts`

- [ ] **Step 1: падающий тест** — `expireUnpaidSessions(now)` переводит
  `AWAITING_HOLD` с истёкшим `payExpiresAt` в `EXPIRED_UNPAID` и не трогает
  те, у кого удержание принято; `stallPlwtSessions(now)` переводит `ACTIVE`
  без показаний 15 минут в `FINISHING`.

- [ ] **Step 2: реализация** и вызов обеих раз в минуту в `worker/index.ts`
  рядом с `expireStaleSessions`.

- [ ] **Step 3: тесты, коммит**

```bash
git commit -am "feat(plwt): воркер закрывает неоплаченные и застывшие сеансы"
```

---

### Task 13: Next слушает только 127.0.0.1

**Files:**
- Modify: `package.json`

- [ ] **Step 1:** `"start": "next start -H 127.0.0.1"`.
- [ ] **Step 2:** перезапуск процесса и живая проверка:

```bash
ss -ltnp | grep 3000            # ожидание: 127.0.0.1:3000
curl -m 5 http://77.221.159.163:3000/  # ожидание: отказ соединения
curl -s -o /dev/null -w '%{http_code}' https://poolwatt.com/en  # 200
```

- [ ] **Step 3: коммит**

```bash
git commit -am "fix(web): next слушает только 127.0.0.1 — служебный API оракула"
```

---

### Task 14: тестовый пункт и окружение

**Files:**
- Create: `scripts/seed-plwt-test-point.ts`

- [ ] **Step 1:** скрипт заводит «PoolWatt Test (имитация)» с одним разъёмом
  22 кВт, идемпотентно по имени, и печатает id.
- [ ] **Step 2:** прогнать на боевой базе, записать id в `.env.local` как
  `PLWT_SIM_POINT_ID`, добавить `PLWT_MIN_KWH=2`. Гейт не открывать.
- [ ] **Step 3: коммит** (только скрипт; `.env.local` в git не идёт).

---

### Task 15: каталог API и реестр

**Files:**
- Modify: `docs/integration/api-catalogue.md`
- Modify: `inbox/TZ-STATUS.md` (вне git)

- [ ] **Step 1:** раздел про `/api/internal/plwt` — шесть методов, доступ,
  коды ответов, и прямо сказано, что это не публичный API.
- [ ] **Step 2:** в реестре отметить, что P1–P3 идут этим путём, вопросы 1,
  2, 4, 5, 8, 10 закрыты, и что гейт ждёт владельца.
- [ ] **Step 3: коммит** каталога.

---

### Task 16: проверка целиком

- [ ] **Step 1:** весь юнит-набор зелёный.
- [ ] **Step 2:** `npm run build`, перезапуск `poolwatt-web`,
  `poolwatt-worker`, `poolwatt-realtime`.
- [ ] **Step 3:** на боевой сборке — терминал честно говорит «не
  подключено», `curl` служебного API локально отвечает 503.
- [ ] **Step 4:** репетиция на `127.0.0.1:3002` против `poolwatt_test` с
  одноразовым токеном: awaiting → hold → sim-meter → captured → stop →
  settled, чек открывается по коду.
- [ ] **Step 5:** отчёт владельцу по протоколу из CLAUDE.md, отдельной
  строкой id тестового пункта и что `.env.local` ждёт хеш токена.
