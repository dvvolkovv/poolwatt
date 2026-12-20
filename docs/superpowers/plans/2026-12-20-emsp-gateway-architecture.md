# Архитектура шлюза eMSP: документ и сторож — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сдать результат 1 этапа 1 единого ТЗ — документ «Архитектура
собственного шлюза eMSP», описывающий построенное (стек, сервисы, данные,
очереди, секреты, развёртывание, мониторинг) и честно называющий
непостроенное, со сторожем против расхождения документа с кодом.

**Architecture:** Документ — один файл `docs/integration/emsp-gateway-architecture.md`
по-русски, девять разделов. Сторож — `src/lib/ops/emsp-gateway-doc.test.ts`:
разбирает документ как текст и сверяет с деревом в обе стороны (процессы pm2,
пути исходников, переменные окружения с указанием читателя, модули OICP,
причины у каждой строки «чего нет»). Правок рабочего кода и миграций нет.

**Tech Stack:** Markdown, vitest, `node:fs`, `OICP_MODULES` из
`src/lib/emsp/oicp/endpoints.ts`, `ecosystem.config.js`.

Спецификация: `docs/superpowers/specs/2026-12-20-emsp-gateway-architecture-design.md`.

---

## Файлы

- Создать: `docs/integration/emsp-gateway-architecture.md` — сам документ.
- Создать: `src/lib/ops/emsp-gateway-doc.test.ts` — сторож расхождения.
- Изменить: `docs/integration/api-catalogue.md` — ссылка на документ.
- Читать (не менять): `ecosystem.config.js`, `src/lib/emsp/**`,
  `prisma/schema.prisma`, `worker/index.ts`.

Соглашения разбора, на которых держится сторож (документ обязан их соблюдать):

- Заголовки разделов второго уровня — ровно девять, точными словами из Task 1.
- Имена процессов pm2 встречаются в тексте в обратных кавычках: `` `poolwatt-web` ``.
- Пути исходников — в обратных кавычках, без ведущего `/`, содержат `/`.
- Таблица секретов — в разделе «Хранилище секретов», строки вида
  `| \`VAR\` | назначение | кто читает | ... |`, где «кто читает» — либо путь
  файла в обратных кавычках, либо `—`.
- Таблица модулей OICP — в разделе «Сервисы», первая ячейка каждой строки —
  ключ модуля в обратных кавычках.
- Раздел «Чего ещё нет» — список `- **<что>** — <причина>`.

---

### Task 1: Сторож разделов, процессов pm2 и путей

**Files:**
- Create: `src/lib/ops/emsp-gateway-doc.test.ts`
- Create: `docs/integration/emsp-gateway-architecture.md`

- [x] **Step 1: Написать падающий тест**

Создать `src/lib/ops/emsp-gateway-doc.test.ts`:

```ts
// Сторож против расхождения документа архитектуры шлюза с деревом — этап 1
// единого ТЗ, результат 1.
//
// Документ описывает построенное. Разойдись он с кодом — ему всё равно
// поверят: по нему будут читать шлюз Hubject на сертификации, команда
// Trientes и тот, кто сядет за шлюз после нас. Поэтому сверка идёт в обе
// стороны.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const DOC_PATH = join(ROOT, "docs/integration/emsp-gateway-architecture.md");

const doc = readFileSync(DOC_PATH, "utf8");

/** Всё, что документ заключил в обратные кавычки. */
function ticked(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
}

const SECTIONS = [
  "Рамки и место шлюза",
  "Стек: почему сами, а не на библиотеке",
  "Сервисы",
  "Данные",
  "Очереди и расписание",
  "Хранилище секретов",
  "Развёртывание",
  "Мониторинг",
  "Чего ещё нет",
] as const;

describe("документ архитектуры шлюза eMSP", () => {
  it("состоит из девяти разделов ТЗ", () => {
    const headings = [...doc.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
    expect(headings).toEqual([...SECTIONS]);
  });

  it("называет ровно те процессы pm2, что заведены в ecosystem.config.js", () => {
    const config = readFileSync(join(ROOT, "ecosystem.config.js"), "utf8");
    const configured = new Set(
      [...config.matchAll(/name:\s*"([^"]+)"/g)].map((m) => m[1]),
    );
    const named = new Set(ticked(doc).filter((t) => t.startsWith("poolwatt-")));

    expect([...named].sort()).toEqual([...configured].sort());
  });

  it("не ссылается ни на один путь, которого нет на диске", () => {
    const paths = ticked(doc).filter((t) =>
      /^[a-z0-9_.-]+\/[A-Za-z0-9_.\[\]/-]*$/.test(t),
    );
    expect(paths.length).toBeGreaterThan(10);

    const missing = paths.filter((p) => !existsSync(join(ROOT, p)));
    expect(missing).toEqual([]);
  });
});
```

- [x] **Step 2: Прогнать и убедиться, что падает**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts
```
Expected: FAIL — `ENOENT ... docs/integration/emsp-gateway-architecture.md`.

- [x] **Step 3: Написать первые три раздела документа**

Создать `docs/integration/emsp-gateway-architecture.md` с заголовком, девятью
заголовками `##` из `SECTIONS` (остальные шесть пока пустые — их наполняют
следующие задачи) и наполненными первыми тремя.

Раздел **«Рамки и место шлюза»**: четыре стороны обмена (приложение, бэкенд
Poolwatt, роуминговый хаб, CPO), правило ТЗ «приложение не обращается к хабу
напрямую» и чем оно обеспечено: к хабу ходит только `src/lib/emsp/oicp/client.ts`,
у него единственный вход `postToHub`, и адрес хаба берётся из окружения
сервера, которого у клиента нет.

Раздел **«Стек: почему сами, а не на библиотеке»**: Node 22 + TypeScript +
Next.js 16 + Prisma + Postgres + Redis; решение писать адаптер самим и три
причины из спецификации (`ocpi-python` — про OCPI, а MVP на OICP 2.3; второй
рантайм стоит дороже библиотеки; свои семь модулей уже написаны).

Раздел **«Сервисы»**: таблица четырёх процессов pm2 (`poolwatt-web`,
`poolwatt-worker`, `poolwatt-realtime`, `poolwatt-bot`) с колонкой «что из
шлюза здесь живёт»; граница «ядро / адаптер» по каталогам с перечнем файлов
(`src/lib/emsp/catalogue.ts`, `src/lib/emsp/tariff.ts`,
`src/lib/emsp/session-state.ts`, `src/lib/emsp/markup.ts`,
`src/lib/emsp/hub-journal.ts`, `src/lib/emsp/oicp/client.ts`,
`src/lib/emsp/oicp/sync.ts`, `src/lib/emsp/oicp/commands.ts`,
`src/lib/emsp/oicp/notifications.ts`, `src/lib/emsp/oicp/cdr.ts`,
`src/lib/emsp/oicp/tokens.ts`, `src/lib/emsp/oicp/endpoints.ts`); восемь
экранов водителя в `src/app/[locale]/app/roaming/page.tsx` и соседях.

- [x] **Step 4: Прогнать — три случая зелёные**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts
```
Expected: PASS, 3 passed.

- [x] **Step 5: Коммит**

```bash
git add docs/integration/emsp-gateway-architecture.md src/lib/ops/emsp-gateway-doc.test.ts
git commit -m "docs(emsp): остов документа архитектуры шлюза и сторож разделов"
```

---

### Task 2: Данные и расписание

**Files:**
- Modify: `docs/integration/emsp-gateway-architecture.md`
- Modify: `src/lib/ops/emsp-gateway-doc.test.ts`

- [x] **Step 1: Написать падающий тест**

Добавить в `describe` файла `src/lib/ops/emsp-gateway-doc.test.ts`:

```ts
  it("называет все таблицы шлюза, какие есть в схеме", () => {
    const schema = readFileSync(join(ROOT, "prisma/schema.prisma"), "utf8");
    const models = [...schema.matchAll(/^model (Roaming\w+|HubMessage|MarkupRule)\s/gm)]
      .map((m) => m[1])
      .filter((m) => m !== "RoamingAgreement" && m !== "RoamingSettlement");

    const missing = models.filter((m) => !doc.includes(m));
    expect(missing).toEqual([]);
  });
```

`RoamingAgreement` и `RoamingSettlement` исключены нарочно: это взаимозачёт
зон §16, а не шлюз этапа 1.

- [x] **Step 2: Прогнать и убедиться, что падает**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts -t "таблицы"
```
Expected: FAIL — список непомянутых моделей непуст.

- [x] **Step 3: Написать разделы «Данные» и «Очереди и расписание»**

Раздел **«Данные»** — таблица: модель, что хранит, чем идентифицируется,
где идемпотентность. Содержание (сверено по `prisma/schema.prisma`):

| Модель | Что | Ключ |
| --- | --- | --- |
| `RoamingParty` | стороны обмена (CPO), их статус у хаба | пара «страна — party_id» |
| `RoamingLocation`, `RoamingEvse`, `RoamingConnector` | каталог станций | чужой EVSE ID |
| `RoamingTariff` | тарифы CPO для расчёта до старта | id тарифа у стороны |
| `MarkupRule` | наценка Poolwatt, версии не правятся | — |
| `RoamingSession` | сеанс, снимок расчёта, холд | `@@unique([hubId, sessionId])` |
| `RoamingCdr` | итог CPO — единственное основание списания | `@@unique([hubId, cdrId])` |
| `RoamingDispute` | спор по сумме | сеанс |
| `HubMessage` | журнал обмена, хранение 10 лет | — |

Сказать прямо: идемпотентность держится двумя уникальными индексами в
Postgres (`hubId + sessionId`, `hubId + cdrId`) — ровно то, что требует ТЗ
(«идемпотентность по `session_id` и `cdr_id`»), и держится она базой, а не
доставкой.

Раздел **«Очереди и расписание»**: брокера нет; расписание — интервалы внутри
`worker/index.ts` (минутное окно закрывает сеансы, которым станция ничего не
прислала — `expireStaleSessions`); живые обновления — Redis pub/sub §15
(`src/lib/exchange/realtime.ts`, префикс `poolwatt:rt:`); три условия, при
которых брокер становится нужен (выгрузки не влезают в минутное окно; второй
бокс; уведомления хаба приходят быстрее, чем обрабатываются). Сказать прямо:
суточные выгрузки (`pullCatalogue`, `pullPricing`) написаны, но в расписании
воркера их нет — см. раздел «Чего ещё нет».

- [x] **Step 4: Прогнать — четыре случая зелёные**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts
```
Expected: PASS, 4 passed.

- [x] **Step 5: Коммит**

```bash
git add docs/integration/emsp-gateway-architecture.md src/lib/ops/emsp-gateway-doc.test.ts
git commit -m "docs(emsp): данные и расписание шлюза, сторож таблиц"
```

---

### Task 3: Секреты — таблица с указанием читателя

**Files:**
- Modify: `docs/integration/emsp-gateway-architecture.md`
- Modify: `src/lib/ops/emsp-gateway-doc.test.ts`

- [x] **Step 1: Написать падающий тест**

Добавить в `src/lib/ops/emsp-gateway-doc.test.ts` — сперва разбор таблицы
(рядом с `ticked`, до `describe`):

```ts
/** Строки таблицы секретов: переменная и файл, который её читает. */
function secretRows(): { name: string; reader: string | null }[] {
  const section = doc.split("\n## Хранилище секретов\n")[1]?.split("\n## ")[0] ?? "";
  const out: { name: string; reader: string | null }[] = [];
  for (const line of section.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 5) continue;
    const name = cells[1].replace(/`/g, "");
    if (!/^[A-Z][A-Z0-9_]{2,}$/.test(name)) continue;
    const reader = cells[3].replace(/`/g, "").trim();
    out.push({ name, reader: reader === "—" ? null : reader });
  }
  return out;
}
```

и случаи:

```ts
  it("в таблице секретов у каждой переменной назван читатель, и он её читает", () => {
    const rows = secretRows();
    expect(rows.length).toBeGreaterThan(3);

    for (const row of rows) {
      if (!row.reader) continue;
      expect(existsSync(join(ROOT, row.reader)), `${row.reader} не существует`).toBe(true);
      const source = readFileSync(join(ROOT, row.reader), "utf8");
      expect(source.includes(row.name), `${row.reader} не читает ${row.name}`).toBe(true);
    }
  });

  it("транспорт к хабу не предъявляет аутентификации — пока так, так и написано", () => {
    const client = readFileSync(join(ROOT, "src/lib/emsp/oicp/client.ts"), "utf8");
    // Появится mTLS или заголовок с токеном — этот случай упадёт, и раздел
    // «Чего ещё нет» придётся переписать. Так и задумано.
    expect(client).not.toMatch(/HUB_OICP_TOKEN|authorization|\bcert\b|pfx/i);
    expect(doc).toContain("аутентификации к хабу");
  });
```

- [x] **Step 2: Прогнать и убедиться, что падает**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts -t "секретов"
```
Expected: FAIL — раздела в документе ещё нет, `rows.length` равен 0.

- [x] **Step 3: Написать раздел «Хранилище секретов»**

Таблица с колонками «Переменная | Что это | Кто читает | Состояние»:

| Переменная | Что это | Кто читает | Состояние |
| --- | --- | --- | --- |
| `HUB_ROAMING` | гейт разговора с хабом; `open` открывает | `src/lib/exchange/gates.ts` | закрыт |
| `HUB_OICP_URL` | адрес узла Hubject, только TLS и только известный хост | `src/lib/emsp/oicp/endpoints.ts` | задаётся при онбординге |
| `HUB_OICP_TOKEN` | требование гейта; **транспорт его не читает** | `src/lib/exchange/gates.ts` | см. «Чего ещё нет» |
| `EMSP_PROVIDER_ID` | ID провайдера в форме `SK-PWT` | `src/lib/emsp/oicp/endpoints.ts` | ждёт IDRO |
| `DATABASE_URL` | Postgres шлюза | `src/lib/prisma.ts` | работает |
| `REDIS_URL` | шина §15 | `src/lib/redis.ts` | работает |

Прозой: всё это живёт в `.env.local` на боксе, права 600, файл в
`.gitignore` и в исключениях rsync — без исключения синхронизация с ноутбука
стирает секреты бокса. Клиентский сертификат mTLS, который выдаст Hubject,
ляжет на бокс файлом, а в окружение пойдёт путь к нему, не содержимое:
содержимое видно в `pm2 env` и в дампе процесса. Учётные данные затираются
в журнале хаба — журнал на десять лет не должен стать хранилищем секретов на
десять лет (`src/lib/emsp/hub-journal.ts`).

Проверить перед записью, что колонка «Кто читает» не соврала:

```bash
cd ~/poolwatt && for v in HUB_ROAMING HUB_OICP_URL HUB_OICP_TOKEN EMSP_PROVIDER_ID; do
  echo "== $v"; grep -rln "$v" --include=*.ts src/ worker/ realtime/ bot/ | grep -v test | head
done
```

- [x] **Step 4: Прогнать — шесть случаев зелёные**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts
```
Expected: PASS, 6 passed.

- [x] **Step 5: Коммит**

```bash
git add docs/integration/emsp-gateway-architecture.md src/lib/ops/emsp-gateway-doc.test.ts
git commit -m "docs(emsp): хранилище секретов шлюза, сторож читателей переменных"
```

---

### Task 4: Модули OICP, развёртывание и мониторинг

**Files:**
- Modify: `docs/integration/emsp-gateway-architecture.md`
- Modify: `src/lib/ops/emsp-gateway-doc.test.ts`

- [x] **Step 1: Написать падающий тест**

Добавить импорт в начало файла сторожа:

```ts
import { OICP_MODULES } from "@/lib/emsp/oicp/endpoints";
```

и случай:

```ts
  it("перечисляет ровно те модули OICP, что есть у адаптера", () => {
    const named = new Set(
      ticked(doc).filter((t) => (OICP_MODULES as readonly string[]).includes(t)),
    );
    expect([...named].sort()).toEqual([...OICP_MODULES].sort());
  });
```

- [x] **Step 2: Прогнать и убедиться, что падает**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts -t "модули OICP"
```
Expected: FAIL — найдено меньше семи модулей.

- [x] **Step 3: Дописать таблицу модулей и два раздела**

В раздел «Сервисы» — таблица семи адресов адаптера (ключ, модуль перечня ТЗ,
push или pull, частота): `pullEvseData`, `pullEvseStatus`,
`pullPricingProductData`, `pullEvsePricing`, `authorizeRemoteStart`,
`authorizeRemoteStop`, `pushAuthenticationData`. Сказать, какие модули перечня
ТЗ ими закрыты (Locations, Tariffs, Commands, Tokens) и какие в OICP
отсутствуют как модули (Versions и Credentials — адреса фиксированы, стороны
сверяются сертификатом).

Раздел **«Развёртывание»**: этот checkout и есть бой; `ecosystem.config.js`;
порядок — `npm run build`, затем `pm2 restart poolwatt-web`; отдельно
`pm2 restart poolwatt-worker` после правок библиотек, которые воркер
импортирует (tsx пришпиливает исходники при старте, и половина шлюза живёт
именно в библиотеках); `poolwatt-bot` — только по правилу ревью, скриптом
`scripts/restart-bot.ts`; nginx впереди, `/ws` на `poolwatt-realtime`.
Гейты: `src/lib/exchange/gates.ts`, закрытый `HUB_ROAMING` означает, что
разговора с хабом нет вовсе — ни одной выгрузки, ни одной команды.

Раздел **«Мониторинг»**: наблюдаемые величины берутся из `HubMessage`, потому
что транспорт пишет туда до и после каждого обмена, включая неудачу:

- доля `ok = false` за час по модулям — отказ хаба виден раньше жалобы водителя;
- возраст последней удачной `pullEvseData` и `pullEvsePricing` — каталог
  старше суток означает цены, которых CPO уже не держит;
- обмены модуля `Commands` без ответа — «исход неизвестен», их разбирают люди:
  транспорт не повторяет команду ни разу, потому что повтор начинает вторую
  зарядку, и платит за неё водитель;
- сеансы в `COMPLETED` без CDR дольше 24 и 48 часов — пороги ТЗ.

Плюс: `/admin/journal` для действий админки, `scripts/audit-tail.ts` для
команды Trientes, `curl http://127.0.0.1:3101/health` у realtime,
`pm2 logs poolwatt-worker`. Отдельной системы метрик у проекта нет, и ради
шлюза её заводить не предлагается: пока источник правды один — журнал.

- [x] **Step 4: Прогнать — семь случаев зелёные**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts
```
Expected: PASS, 7 passed.

- [x] **Step 5: Коммит**

```bash
git add docs/integration/emsp-gateway-architecture.md src/lib/ops/emsp-gateway-doc.test.ts
git commit -m "docs(emsp): модули OICP, развёртывание и мониторинг шлюза"
```

---

### Task 5: «Чего ещё нет» — с причиной у каждой строки

**Files:**
- Modify: `docs/integration/emsp-gateway-architecture.md`
- Modify: `src/lib/ops/emsp-gateway-doc.test.ts`

- [x] **Step 1: Написать падающий тест**

Добавить случай:

```ts
  it("у каждой строки «чего ещё нет» названа причина", () => {
    const section = doc.split("\n## Чего ещё нет\n")[1]?.split("\n## ")[0] ?? "";
    const items = section.split("\n").filter((l) => l.startsWith("- **"));
    expect(items.length).toBeGreaterThanOrEqual(5);

    for (const item of items) {
      const reason = item.split("** — ")[1] ?? "";
      expect(reason.length, `без причины: ${item}`).toBeGreaterThan(20);
    }
  });
```

- [x] **Step 2: Прогнать и убедиться, что падает**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts -t "чего ещё нет"
```
Expected: FAIL — `items.length` равен 0.

- [x] **Step 3: Написать раздел «Чего ещё нет»**

Пять строк, каждая формой `- **<что>** — <причина>`:

- **Аутентификации к хабу нет** — OICP 2.3 держится на клиентском сертификате
  mTLS, а сертификат выдаёт Hubject при онбординге; `HUB_OICP_TOKEN` требуется
  гейтом, но транспорт его не читает. Пока гейт закрыт, ходить некуда, и это
  не дыра; после договора это первая работа.
- **Суточных выгрузок нет в расписании** — `pullCatalogue` и `pullPricing`
  написаны и покрыты тестами, но воркер их не зовёт: звать некуда, пока гейт
  закрыт, а расписание, которое каждые сутки ломится в закрытый гейт, только
  засорит журнал.
- **Входящего адреса для уведомлений хаба нет** — разбор
  `eRoamingChargingNotification` написан (`src/lib/emsp/oicp/notifications.ts`),
  но маршрута, на который хаб их шлёт, нет: адрес согласуется при онбординге
  вместе с сертификатом, которым хаб подписывает запрос.
- **Живого канала сеанса в роуминге нет** — список каналов §15
  (`src/lib/exchange/realtime.ts`) строки `roaming.<id>` не знает, и правильно:
  публиковать в него нечего, пока не приходят уведомления хаба. Экран сеанса
  живёт опросом.
- **Адаптера OCPI нет** — второй хаб и прямые CPO идут после запуска; ядро к
  нему готово (протокол знает только `src/lib/emsp/oicp/`), и это проверяется
  тем, что каталог ядра не импортирует ни одного файла адаптера.

- [x] **Step 4: Прогнать — восемь случаев зелёные**

Run:
```bash
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/emsp-gateway-doc.test.ts
```
Expected: PASS, 8 passed.

- [x] **Step 5: Коммит**

```bash
git add docs/integration/emsp-gateway-architecture.md src/lib/ops/emsp-gateway-doc.test.ts
git commit -m "docs(emsp): чего у шлюза ещё нет и чем это держится"
```

---

### Task 6: Ссылка из перечня API и полная проверка

**Files:**
- Modify: `docs/integration/api-catalogue.md`
- Modify: `inbox/TZ-STATUS.md` (вне git)

- [x] **Step 1: Поставить ссылку**

В `docs/integration/api-catalogue.md`, в тот же абзац части 1, где уже стоит
ссылка на `charging-openapi.json`, добавить предложение со ссылкой на
`emsp-gateway-architecture.md` — «как устроен сам шлюз, который отвечает на
эти методы». Раздел не дублировать.

- [x] **Step 2: Прогнать весь сторожевой файл и типы**

Run:
```bash
cd ~/poolwatt && ./node_modules/.bin/tsc --noEmit
cd ~/poolwatt && NODE_ENV=test ./node_modules/.bin/vitest run src/lib/ops/
```
Expected: `tsc` без вывода; все случаи `src/lib/ops/` зелёные.

- [ ] **Step 3: Прогнать всё дерево на отдельной базе** — не сделано нарочно: прогон с базой на боевом боксе запрещён (CLAUDE.md, ревью 7b). Документ и сторож базы не касаются; проверено `src/lib/ops/` без базы.

Run (на боксе база прогона живёт рядом с боевой — прогон с базой делается
только тогда, когда это допустимо по CLAUDE.md; без базы запускается
сторожевой файл и `src/lib/ops/`):
```bash
cd ~/poolwatt && POOLWATT_TESTS_NETWORK=1 NODE_ENV=test \
  DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' \
  | sed 's|/poolwatt?|/poolwatt_test?|')" ./node_modules/.bin/vitest run
```
Expected: зелёный прогон, файлов на один больше прежнего.

- [x] **Step 4: Коммит**

```bash
git add docs/integration/api-catalogue.md
git commit -m "docs(api): ссылка на документ архитектуры шлюза в перечне API"
```

- [x] **Step 5: Запись в трекер и отчёт**

Дописать в `inbox/TZ-STATUS.md` раздел о результате 1 — что сдано, чем
проверено, что осталось по этапу 1 — и отчитаться владельцу тремя частями
протокола, аудио RU + SK через `scripts/status-report-audio.ts … --send`.

---

## Самопроверка плана

- **Покрытие спецификации.** Девять разделов документа — Task 1 (1–3),
  Task 2 (4–5), Task 3 (6), Task 4 (3 дополнен, 7–8), Task 5 (9). Пять
  проверок сторожа из спецификации: разделы и процессы — Task 1, пути —
  Task 1, переменные с читателем — Task 3, модули OICP — Task 4, причины —
  Task 5. Ссылка из перечня API — Task 6.
- **Заглушек нет:** каждый шаг несёт либо готовый код, либо точное
  содержание раздела и команду проверки.
- **Согласованность имён:** `ticked`, `secretRows`, `SECTIONS`, `DOC_PATH`,
  `OICP_MODULES` — одни и те же во всех задачах; имя файла документа одно
  (`docs/integration/emsp-gateway-architecture.md`).
