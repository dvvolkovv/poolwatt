# Админка сверки и мониторинг шлюза eMSP — план

Замысел: `docs/superpowers/specs/2026-12-20-roaming-admin-monitoring-design.md`.
Задачи бэклога 1.2.5 и 1.2.6.

## Шаг 1. Здоровье шлюза — чистые правила

- [x] `gateway-health.test.ts`: доля неудач по модулям считается по `IN`;
      пустой час — `idle`, а не успех; порог 99,5 % даёт `attention`;
      команда без строки `IN` и команда с `ok = false` — разные числа;
      `healthLine` называет то, что не в порядке, поимённо.
- [x] `src/lib/emsp/gateway-health.ts` — чистые функции.
- [x] Запросы `readGatewayHealth` + `gateway-health-store.test.ts` (база).

## Шаг 2. Расхождения за период

- [x] `reconciliation-csv.test.ts`: шапка, экранирование, строка без сеанса,
      границы периода в каждой строке.
- [x] `src/lib/emsp/reconciliation-view.ts` — чтение периодов и разбор по
      сеансам; `renderReconciliationCsv`.
- [x] `reconciliation-view.test.ts` (база): перечень, разбор, `MISSING_OURS`
      без сеанса.

## Шаг 3. Страницы

- [x] `/admin/emsp/page.tsx` — мониторинг с честными пустыми состояниями.
- [x] `/admin/emsp/reconciliation/page.tsx` — периоды и разбор по `?period=`.
- [x] Действия: сверить период по перечню, закрыть период — обе со строкой
      `AdminAuditLog`.
- [x] Маршрут выгрузки `/api/admin/roaming/reconciliation/[id]/export`.
- [x] Раздел в меню админки и в `ADMIN_SECTIONS`; строка состояния на `/admin`.
- [x] Строки интерфейса: `en.json` и `ru.json` руками, остальные 28 —
      `scripts/translate-messages.ts`.

## Шаг 4. Документы и проверка

- [x] Архитектура: раздел «Мониторинг» называет страницу и модуль.
- [x] План тестирования: новые файлы покрытия.
- [x] Бэклог: 1.2.5 и 1.2.6 → сделано, сводка пересчитана.
- [x] `tsc --noEmit`, eslint, сторожа документов, чистые тесты шлюза.
- [x] Мутации: сломать каждое правило по очереди и убедиться, что прогон красный.
