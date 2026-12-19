# Каталог роуминговых станций и журнал сообщений хаба — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** дать этапу 1 память: восемь таблиц роуминга, приём каталога станций и
тарифов, идемпотентный приём сеансов и CDR и журнал сообщений хаба на 10 лет.

**Architecture:** модели Prisma + три модуля в `src/lib/emsp/` поверх них.
`hub-journal.ts` пишет сообщения (затирая секреты), `catalogue.ts` принимает
станции и тарифы (полная синхронизация и дельты), `session-store.ts` хранит
сеансы и CDR с идемпотентностью на уникальных индексах базы. Все пути записи
зовут `assertHubRoamingOpen`.

**Tech Stack:** Prisma + Postgres, vitest, `writeAudit` из
`src/lib/exchange/audit.ts`, `parseCpoTariff` поверх типов `src/lib/emsp/tariff.ts`.

Спецификация: `docs/superpowers/specs/2026-12-19-emsp-catalogue-design.md`.

Тесты гоняются так:

```bash
cd ~/poolwatt && NODE_ENV=test \
  DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' \
  | sed 's|/poolwatt?|/poolwatt_test?|')" ./node_modules/.bin/vitest run src/lib/emsp
```

---

## Файлы

- Изменить: `prisma/schema.prisma` — восемь моделей, enum `RoamingSessionStatus`,
  обратная связь `hubRoamingSessions` у `User`.
- Создать: `prisma/migrations/20261219120000_emsp_roaming_catalogue/migration.sql`.
- Создать: `src/lib/emsp/hub-journal.ts` — `recordHubMessage`, `redactSecrets`,
  `HUB_MESSAGE_RETENTION_YEARS`, `HUB_MESSAGE_MAX_BYTES`.
- Создать: `src/lib/emsp/hub-journal.test.ts`.
- Создать: `src/lib/emsp/catalogue.ts` — `parseCpoTariff`, `upsertTariff`,
  `upsertLocation`, `syncLocations`, `applyEvseStatus`, `readTariffForConnector`.
- Создать: `src/lib/emsp/catalogue.test.ts`.
- Создать: `src/lib/emsp/session-store.ts` — `openSession`, `updateSession`,
  `ingestCdr`.
- Создать: `src/lib/emsp/session-store.test.ts`.

---

### Задача 1: схема и миграция

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261219120000_emsp_roaming_catalogue/migration.sql`

- [x] **Шаг 1: модели в конец `prisma/schema.prisma`**

Восемь моделей по спецификации. Ключевые ограничения: `@@unique([hubId, partyKey])`
у стороны, `@@unique([hubId, locationId])`, `@@unique([hubId, evseId])`,
`@@unique([evseId, connectorId])`, `@@unique([hubId, tariffId])`,
`@@unique([hubId, sessionId])`, `@@unique([hubId, cdrId])`. У `RoamingSession`
статус — enum `RoamingSessionStatus` с семью состояниями `session-state.ts`.
У `HubMessage` — `retainUntil DateTime`, `payload Json`, `truncated Boolean`,
`bodyHash String?`.

- [x] **Шаг 2: обратная связь у `User`**

```prisma
  hubRoamingSessions     RoamingSession[]        @relation("HubRoamingDriver")
```

- [x] **Шаг 3: миграция руками** (как все миграции этого репозитория) и
      `npx prisma format && npx prisma validate && npx prisma generate`.

- [x] **Шаг 4: применить к `poolwatt_test` и убедиться, что `migrate status` чист**

```bash
DATABASE_URL="…/poolwatt_test?…" npx prisma migrate deploy
```

- [x] **Шаг 5: коммит** `feat(emsp): таблицы каталога роуминга и журнала хаба`

---

### Задача 2: журнал сообщений хаба

**Files:**
- Create: `src/lib/emsp/hub-journal.ts`
- Test: `src/lib/emsp/hub-journal.test.ts`

- [x] **Шаг 1: падающие тесты** — затирание секретов, обрезка по размеру,
      срок хранения 10 лет, запись в базу при открытом гейте, отказ при закрытом.

```ts
it("затирает токен хаба в заголовках и теле", () => {
  const out = redactSecrets({
    headers: { Authorization: "Bearer abc", "X-Request-Id": "r-1" },
    body: { token: "t", data: { client_secret: "s", evseId: "SK*PWT*E1" } },
  });
  expect(JSON.stringify(out)).not.toContain("abc");
  expect(JSON.stringify(out)).not.toContain("s");
  expect(JSON.stringify(out)).toContain("SK*PWT*E1");
  expect(JSON.stringify(out)).toContain("r-1");
});

it("большое тело кладёт срезом с хешем", () => {
  const big = { records: Array.from({ length: 5000 }, (_, i) => ({ i })) };
  const out = capturePayload(big);
  expect(out.truncated).toBe(true);
  expect(out.bodyHash).toHaveLength(64);
  expect(JSON.stringify(out.payload).length).toBeLessThanOrEqual(HUB_MESSAGE_MAX_BYTES + 512);
});
```

- [x] **Шаг 2: прогон — красный.** `vitest run src/lib/emsp/hub-journal.test.ts`
- [x] **Шаг 3: реализация** `src/lib/emsp/hub-journal.ts`.
- [x] **Шаг 4: прогон — зелёный.**
- [x] **Шаг 5: коммит** `feat(emsp): журнал сообщений хаба на 10 лет`

---

### Задача 3: приём каталога

**Files:**
- Create: `src/lib/emsp/catalogue.ts`
- Test: `src/lib/emsp/catalogue.test.ts`

- [x] **Шаг 1: падающие тесты**

Чистые: `parseCpoTariff` принимает тариф формы OCPI и отказывает на валюте не
ISO, на пустых элементах, на неизвестном типе составляющей, на часовом поясе,
которого нет.

С базой: `upsertLocation` заводит станцию с EVSE и разъёмами и второй раз не
удваивает; `syncLocations` ставит `removedAt` тем, кого в полной выгрузке нет,
и снимает её, если станция вернулась; `applyEvseStatus` двигает статус и
`statusAt`; `readTariffForConnector` отдаёт разобранный тариф движка, а при
отсутствии тарифа бросает `TariffUnknownError`; при закрытом гейте каждая из
функций бросает `FeatureClosedError` и строк не пишет.

- [x] **Шаг 2: прогон — красный.**
- [x] **Шаг 3: реализация.**
- [x] **Шаг 4: прогон — зелёный.**
- [x] **Шаг 5: коммит** `feat(emsp): приём каталога станций и тарифов`

---

### Задача 4: сеансы и CDR

**Files:**
- Create: `src/lib/emsp/session-store.ts`
- Test: `src/lib/emsp/session-store.test.ts`

- [x] **Шаг 1: падающие тесты**

- `openSession` дважды с одним `sessionId` — одна строка, ответ тот же.
- `updateSession` двигает кВт·ч и состояние; переход считает машина состояний,
  недопустимый переход отвергается.
- `ingestCdr` пишет CDR, переводит сеанс в `COMPLETED`, пишет
  `roaming.cdr.received` в `AuditLog` — всё в одной транзакции.
- Повтор того же CDR с той же суммой — вторая строка не появляется, `AuditLog`
  не растёт, ответ `{ duplicate: true }`.
- Повтор того же CDR с другой суммой — первая запись цела, в `AuditLog`
  `roaming.cdr.conflict`.
- Одновременная доставка одного CDR двумя запросами (`Promise.all`) — ровно
  одна строка и ровно одна запись `roaming.cdr.received` (правило 6 playbook).
- Закрытый гейт — `FeatureClosedError`, строк нет.

- [x] **Шаг 2: прогон — красный.**
- [x] **Шаг 3: реализация.**
- [x] **Шаг 4: прогон — зелёный.**
- [x] **Шаг 5: коммит** `feat(emsp): идемпотентный приём сеансов и CDR`

---

### Задача 5: сторожа и проверка

**Files:**
- Modify: `src/lib/emsp/session-store.test.ts` (сверка перечней)
- Test: прогон целиком

- [x] **Шаг 1:** тест «перечень enum `RoamingSessionStatus` совпадает с типом
      `RoamingSessionState`».
- [x] **Шаг 2:** тест «ни один `purge*` воркера не трогает `HubMessage`»
      (поиск по `worker/index.ts` и `src/lib/**` на `hubMessage.delete`).
- [x] **Шаг 3:** `tsc --noEmit`, eslint по новым файлам, весь прогон vitest.
- [x] **Шаг 4:** обновить `inbox/TZ-STATUS.md` (вне git).
- [x] **Шаг 5: коммит** `docs(emsp): план каталога закрыт`
