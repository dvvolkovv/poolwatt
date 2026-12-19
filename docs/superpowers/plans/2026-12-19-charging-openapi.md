# OpenAPI приложения — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** сдать второй результат этапа 1 — описание контракта «приложение ↔
бэкенд Poolwatt» со всеми методами, схемами, кодами ошибок и примерами, с
честной отметкой построенного и задуманного и со сторожем против расхождения.

**Architecture:** документ JSON в `docs/integration/`, сторожевой тест обходом
маршрутов, маршрут, который его отдаёт.

**Tech Stack:** OpenAPI 3.1, Next.js route handler, vitest.

Спецификация: `docs/superpowers/specs/2026-12-19-charging-openapi-design.md`.

---

### Задача 1. Документ

- [ ] **Шаг 1.** `docs/integration/charging-openapi.json`: `info`, `servers`,
  `tags`, общий конверт ответа, схемы сущностей, коды ошибок, все двенадцать
  методов ТЗ с `x-poolwatt-status` и примерами у построенных.
- [ ] **Шаг 2.** `node -e "JSON.parse(...)"` — документ разбирается.
- [ ] **Шаг 3.** Коммит.

### Задача 2. Сторож расхождения

- [ ] **Шаг 1.** Тест `src/lib/ops/charging-openapi.test.ts`: документ
  разбирается; каждый маршрут `src/app/api/v1/charging/**/route.ts` описан;
  каждый `built` путь существует файлом; у каждого `planned` заполнено
  `x-poolwatt-blocked-by`; у каждого `built` есть пример ответа; версия OpenAPI
  — 3.1.
- [ ] **Шаг 2.** Прогнать, убедиться, что падает (теста нет → файла нет).
- [ ] **Шаг 3.** Довести документ до зелёного.
- [ ] **Шаг 4.** Коммит.

### Задача 3. Маршрут, который отдаёт документ

- [ ] **Шаг 1.** Тест: `GET /v1/charging/openapi` отвечает 200 и тем же
  `openapi: "3.1.0"`; заголовок `content-type` — `application/json`.
- [ ] **Шаг 2.** Прогнать, убедиться, что падает.
- [ ] **Шаг 3.** `src/app/api/v1/charging/openapi/route.ts` — читает файл с
  диска, кэширует в памяти процесса.
- [ ] **Шаг 4.** Прогнать, зелено. **Шаг 5.** Коммит.

### Задача 4. Перечень API и проверка целиком

- [ ] **Шаг 1.** Ссылка на документ в `docs/integration/api-catalogue.md`.
- [ ] **Шаг 2.** Весь прогон, `tsc`, eslint.
- [ ] **Шаг 3.** Сборка, перезапуск веба, `curl` по адресу документа.
- [ ] **Шаг 4.** Реестр, коммит, push.
