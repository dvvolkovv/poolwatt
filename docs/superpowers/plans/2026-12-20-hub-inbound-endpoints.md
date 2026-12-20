# Входящий адрес для хаба — план

Замысел: `docs/superpowers/specs/2026-12-20-hub-inbound-endpoints-design.md`.
Задача бэклога 1.1.8.

## 1. Подлинность и конверт ответа (чистые модули, прогоняются здесь)

- [ ] `src/lib/emsp/oicp/inbound-auth.test.ts` — ключ не задан → 404; не тот
      ключ → 404; короткий ключ в настройке → 404; тот ключ, гейт закрыт →
      503; тот ключ, гейт открыт → проход. Сверка не зависит от длины
      предъявленного.
- [ ] `src/lib/emsp/oicp/inbound-auth.ts`.
- [ ] `src/lib/emsp/oicp/acknowledgement.test.ts` — конверт
      `eRoamingAcknowledgement` (принято / отказ с кодом и пояснением) и
      конверт `eRoamingAuthorizationStart` (Authorized / NotAuthorized, наш
      ProviderID, SessionID).
- [ ] `src/lib/emsp/oicp/acknowledgement.ts`.
- [ ] Коммит.

## 2. Машина состояний: повтор `End` (чистый модуль)

- [ ] Случаи в `session-state.test.ts`: `cableUnplugged` в COMPLETED, SETTLED
      и PAYMENT_DUE ничего не двигает; новых переходов не появилось.
- [ ] Правка `ALREADY_DONE`.
- [ ] Коммит.

## 3. Тариф точки (ядро, нужен база — здесь не прогоняется)

- [ ] `catalogue.test.ts`: один тариф на все разъёмы → он; разные тарифы →
      `TariffAmbiguousError`; снятый разъём не считается; тарифа нет →
      `TariffUnknownError`.
- [ ] `readTariffForEvse` в `src/lib/emsp/catalogue.ts`.
- [ ] Коммит.

## 4. Приём трёх сообщений (`src/lib/emsp/oicp/inbound.ts`)

- [ ] `inbound.test.ts`: уведомление двигает сеанс; поздний Progress не
      двигает чисел; повтор End не ошибка; неизвестный сеанс — отказ; итог
      кладётся и возвращает требуемое действие; итог без тарифа — отказ с
      повтором; авторизация по карте отвечает NotAuthorized с причиной.
- [ ] `inbound.ts`: три функции приёма, каждая возвращает «что ответить» и
      «что записать в журнал».
- [ ] Коммит.

## 5. Три маршрута

- [ ] `src/app/api/roaming/oicp/[key]/charging-notification/route.ts`
- [ ] `src/app/api/roaming/oicp/[key]/charge-detail-record/route.ts`
- [ ] `src/app/api/roaming/oicp/[key]/authorize-start/route.ts`
- [ ] Общая обвязка `inbound-route.ts`: ключ → гейт → разбор → журнал.
- [ ] `hub-inbound-routes.test.ts` — по случаю на каждый код ответа.
- [ ] Коммит.

## 6. Документы и сторожа

- [ ] `docs/integration/oicp-module-spec.md` — разделы Sessions, CDRs и
      Tokens: «как ходит сегодня» переписать, адреса приёма назвать.
- [ ] `docs/integration/emsp-gateway-architecture.md` — сервисы, секреты
      (`HUB_INBOUND_KEY`), «чего ещё нет» (остаётся mTLS, уходит адрес).
- [ ] `docs/integration/roaming-sequences.md` — «чего ещё нет».
- [ ] `docs/integration/roaming-test-plan.md` — случай 8 и покрытие.
- [ ] `docs/integration/roaming-backlog.md` — 1.1.8 сделано, сводка.
- [ ] Сторожа в `src/lib/ops/` зелёные.
- [ ] CLAUDE.md — переменная окружения и адрес приёма.
- [ ] Коммит.

## 7. Проверка

- [ ] `tsc --noEmit`, eslint по новым файлам.
- [ ] Чистые тесты шлюза зелёные; мутации на ключ и на порядок отказов.
- [ ] Сборка и перезапуск `poolwatt-web`; 404 на выдуманный ключ.
- [ ] Отчёт владельцу, MP3 RU + SK.
