# Входящий адрес для хаба — план

Замысел: `docs/superpowers/specs/2026-12-20-hub-inbound-endpoints-design.md`.
Задача бэклога 1.1.8.

## 1. Подлинность и конверт ответа (чистые модули, прогоняются здесь)

- [x] `src/lib/emsp/oicp/inbound-auth.test.ts` — ключ не задан → 404; не тот
      ключ → 404; короткий ключ в настройке → 404; тот ключ, гейт закрыт →
      503; тот ключ, гейт открыт → проход. Сверка не зависит от длины
      предъявленного.
- [x] `src/lib/emsp/oicp/inbound-auth.ts`.
- [x] `src/lib/emsp/oicp/acknowledgement.test.ts` — конверт
      `eRoamingAcknowledgement` (принято / отказ с кодом и пояснением) и
      конверт `eRoamingAuthorizationStart` (Authorized / NotAuthorized, наш
      ProviderID, SessionID).
- [x] `src/lib/emsp/oicp/acknowledgement.ts`.
- [x] Коммит.

## 2. Машина состояний: повтор `End` (чистый модуль)

- [x] Случаи в `session-state.test.ts`: `cableUnplugged` в COMPLETED, SETTLED
      и PAYMENT_DUE ничего не двигает; новых переходов не появилось.
- [x] Правка `ALREADY_DONE`.
- [x] Коммит.

## 3. Тариф точки (ядро, нужен база — здесь не прогоняется)

- [x] `catalogue.test.ts` (**не прогнаны**, нужна база): один тариф на все разъёмы → он; разные тарифы →
      `TariffAmbiguousError`; снятый разъём не считается; тарифа нет →
      `TariffUnknownError`.
- [x] `readTariffForEvse` в `src/lib/emsp/catalogue.ts`.
- [x] Коммит.

## 4. Приём трёх сообщений (`src/lib/emsp/oicp/inbound.ts`)

- [x] `inbound.test.ts` (чистые, прогнаны) и `inbound-store.test.ts` (с базой,
      **не прогнаны**): уведомление двигает сеанс; поздний Progress не двигает
      чисел; повтор End не ошибка; неизвестный сеанс — отказ; итог кладётся и
      возвращает требуемое действие; итог без тарифа — отказ с повтором;
      авторизация по карте отвечает NotAuthorized с причиной.
- [x] `inbound.ts`: три функции приёма, каждая возвращает «что ответить» и
      «что записать в журнал».
- [x] Коммит.

## 5. Три маршрута

- [x] `src/app/api/roaming/oicp/[key]/charging-notification/route.ts`
- [x] `src/app/api/roaming/oicp/[key]/charge-detail-record/route.ts`
- [x] `src/app/api/roaming/oicp/[key]/authorize-start/route.ts`
- [x] Общая обвязка `inbound-route.ts`: ключ → гейт → разбор → журнал.
- [x] `hub-inbound-routes.test.ts` — по случаю на каждый код ответа.
- [x] Коммит.

## 6. Документы и сторожа

- [x] `docs/integration/oicp-module-spec.md` — разделы Sessions, CDRs и
      Tokens: «как ходит сегодня» переписать, адреса приёма назвать.
- [x] `docs/integration/emsp-gateway-architecture.md` — сервисы, секреты
      (`HUB_INBOUND_KEY`), «чего ещё нет» (остаётся mTLS, уходит адрес).
- [x] `docs/integration/roaming-sequences.md` — «чего ещё нет».
- [x] `docs/integration/roaming-test-plan.md` — случай 8 и покрытие.
- [x] `docs/integration/roaming-backlog.md` — 1.1.8 сделано, сводка.
- [x] Сторожа в `src/lib/ops/` зелёные.
- [x] CLAUDE.md — переменная окружения и адрес приёма.
- [x] Коммит.

## 7. Проверка

- [x] `tsc --noEmit`, eslint по новым файлам.
- [x] Чистые тесты шлюза зелёные (36 файлов, 445 случаев); мутации на ключ,
      порядок отказов, поздний Progress, код ответа и заголовки журнала — семь
      штук, все валят прогон (седьмую пришлось усилить: перечень заголовков
      проверялся на запросе, где лишних заголовков и не было).
- [x] Сборка и перезапуск `poolwatt-web`; 404 на выдуманный ключ у всех трёх
      адресов, и через nginx тоже; 405 на GET; сайт жив, все четыре процесса
      online.
- [ ] Отчёт владельцу, MP3 RU + SK.
