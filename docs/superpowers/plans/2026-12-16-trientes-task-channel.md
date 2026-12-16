# Канал заданий команды Trientes

Дополнение к поручению PLWT (ред. 6) от 2026-12-16, разделы 1–9. Задание
приходит подписанным файлом по ssh, без Telegram; Telegram остаётся каналом
уведомлений и отчётов, но работа канала от него не зависит.

Решение владельца, на которое опирается весь замысел: доверие даёт **подпись**,
а не кнопка. Права задания берутся только из подписанной шапки, и слова в тексте
задания их не расширяют.

## Что уже проверено (раздел 1)

- [x] `pwtask`: uid 1001, gid 1001, оболочка `/usr/sbin/nologin`, пароль заперт
      (`passwd -S` → `L`), каталога `~/.ssh` нет вовсе, `/home/pwtask` — 700
      `pwtask:pwtask`.
- [x] Прав sudo у `pwtask` нет: «User pwtask is not allowed to run sudo».
- [x] `pwtask` есть в `/etc/cron.deny` и в `/etc/at.deny`.
- [x] linger выключен: `/var/lib/systemd/linger/pwtask` нет.
- [x] nginx из `~dv` не читает ничего: во всей развёрнутой конфигурации нет ни
      одного пути под `/home`, единственный `alias` — `/var/www/poolwatt-downloads/`.
      Поэтому `x` у прочих снят: `/home/dv` → 750.
- [x] `~dv/.pm2`, `~dv/poolwatt/.git` и `~dv/poolwatt/.env*` — без прав для
      прочих; `.env.local` — 600.
- [x] `~/.config/poolwatt-channel/allowed_signers` создан, 600, отпечаток сошёлся:
      `SHA256:bTMfS063zSkqTROJq3HvxBxXyKxf2Neg43sezqsiokY`.
- [ ] **Шаг владельца.** `sudo -u pwtask` у `dv` не работает: в `/etc/sudoers`
      строка `dv ALL=NOPASSWD: ALL` без списка Runas, то есть разрешён только
      `root`. Без неё обмен dv ↔ pwtask невозможен, и проба раздела 8 не
      начинается.
- [ ] **Шаг владельца.** Отдельная авторизация claude для `pwtask`.

## Задачи

### 1. Шапка задания — `src/lib/task-channel/header.ts`

- [x] `parseTaskHeader(bytes)` разбирает строки `ключ: значение` до первой
      пустой строки и возвращает либо шапку, либо причину отказа.
- [x] Отказы: нет `poolwatt-task: 1`; повтор ключа; `id` не из `[0-9A-Za-z-]`
      или длиннее 64; `issued`/`expires` не ISO UTC; срок больше 24 ч;
      `timeout-min` не число или больше 240; `session` не `new` и не
      `resume:<id>`; `deploy` не `—` и не `push+restart <имена>`.
- [x] Тесты на каждую причину.

### 2. Подпись — `src/lib/task-channel/signature.ts`

- [x] `verifyTaskSignature({ bytes, signaturePath, allowedSigners })` зовёт
      `ssh-keygen -Y verify -f … -I trientes -n poolwatt-task -s …` и подаёт
      байты задания на stdin. Своей проверки подписи нет и не будет.
- [x] Тесты на настоящих ключах во временном каталоге: верная подпись; чужой
      ключ; не то пространство имён; правка после подписи.

### 3. Журнал повторов — `src/lib/task-channel/seen.ts`

- [x] `var/task-channel/seen.jsonl`: `wasSeen(id|nonce)`, `remember(entry)`.
- [x] Запись через временный файл и `mv`.

### 4. Приём — `src/lib/task-channel/intake.ts`

- [x] `readTaskPair(dir, id)` читает файл задания **один раз** в память;
      и подпись, и шапка разбираются из этих же байтов.
- [x] `acceptTask(...)` собирает все отказы раздела 2 в один ответ
      `{ state: "accepted" | "refused", reason }`.
- [x] Тест «подмена файла между проверкой и разбором не влияет»: байты одни.

### 5. Права — `src/lib/task-channel/grants.ts`

- [x] `grantsOf(header)`: `owner-yes: —` → узкий набор; иначе ровно то, что
      названо словами («выкладка», «боевые секреты», «боевая база»,
      «зависимости», «миграции», «вход и роли»).
- [x] `disallowedTools(grants)` — список запретов раздела 3, в коде, не в тексте.
- [x] `preamble(header)` — неизменная преамбула.
- [x] Тест: слова «owner-yes: да» в теле задания при `—` в шапке ничего не дают.

### 6. Сборка и перенос — `build.ts`, `staging.ts`

- [x] `buildCommands(...)`: `env -i HOME=<mktemp -d> TMPDIR=<он же>
      PATH=/usr/bin:/bin NEXT_TELEMETRY_DISABLED=1`, `git -c
      core.hooksPath=/dev/null -c core.fsmonitor=false`, `npm ci`, `npm run build`.
- [x] `envBuildFrom(names)`: настоящие только `NEXT_PUBLIC_*`, остальные
      `build-stub`.
- [x] `inspectStaging(dir)`: символическая ссылка, жёсткая ссылка, путь с «..».
- [x] Тесты на каждый случай, включая ссылку на `~dv/.ssh`.

### 7. Сторож выкладки — `deploy-guard.ts`

- [x] `needsManualFor(files, grants)` по списку раздела 6: всегда вручную —
      `bot/`, `ecosystem.config.js`, `scripts/`, `.github/`, файлы канала,
      `.npmrc`, `.yarnrc*`, `.nvmrc`, `.node-version`, `.env*`; по названному
      праву — `package.json`/`package-lock.json`, `prisma/`, вход и роли.
- [x] `allowedRestarts(header)`: только `poolwatt-web`, `poolwatt-worker`,
      `poolwatt-realtime`; `poolwatt-bot` — никогда.

### 8. Состояния и отчёт — `status.ts`

- [x] Переходы `accepted → queued → running → done | refused | timeout |
      failed | cancelled | needs-manual`.
- [x] `outbox/<id>.status.json` и `outbox/<id>.md` пишутся через временный файл
      и `mv`; `outbox/` в `.gitignore`, права 600.

### 9. Наблюдатель — `bot/task-channel.ts` + `bot/index.ts`

- [x] Опрос `inbox/tasks/` раз в 30 с, только полная пара.
- [x] Общий замок на весь бот вместо замка «на пользователя».
- [x] Запуск `sudo -u pwtask` claude в клоне pwtask, ключ сессии `task:<id>`.
- [x] Тайм-аут: SIGTERM, через 30 с SIGKILL.
- [x] После сессии — убить процессы pwtask и проверить `pgrep`.
- [x] Команды `/cancel_task <id>` и `/channel on|off|status`.
- [x] Уведомления владельцу; недоступный Telegram работу не останавливает.

### 10. Проба (раздел 8)

- [ ] **Сами не начинаем.** Решение владельца от 2026-12-16: пробу запускают
      задания, которые пришлёт команда Trientes, а не мы. Писать задания себе
      самим нельзя — это проверяло бы наш же замысел нашими же руками. Плюс к
      этому проба всё равно невозможна, пока закрыт `sudo -u pwtask` и пока у
      `pwtask` нет своей авторизации claude.

## Что осталось владельцу

- [ ] **`sudo -u pwtask` у dv.** В `/etc/sudoers` строка
      `dv ALL=NOPASSWD: ALL` — без списка Runas, то есть разрешён только `root`.
      Нужна строка вида `dv ALL=(pwtask) NOPASSWD: ALL`. Сам не правлю: sudo и
      пользователи системы — шаг владельца. Без неё обмен dv ↔ pwtask не идёт,
      и проба раздела 8 не начинается.
- [ ] **Отдельная авторизация claude для pwtask.** Сейчас claude бота
      авторизован входом в аккаунт: учётные данные лежат файлом в `~dv/.claude`
      (600), ключа API в окружении нет. Для pwtask нужен **свой** вход или
      **свой** ключ API с пределом расходов, который можно отозвать, не трогая
      бота. Свои учётные данные pwtask не передаю.
- [ ] **Отдельная роль Postgres** для репетиционной базы задания без доступа к
      боевой. Пока её нет, тесты с базой в задании не идут.
- [ ] **Перезапуск `poolwatt-bot`** — канал включится только после него. Сам не
      перезапускаю: этот прогон и есть сессия бота, перезапуск её убьёт.

## Что сделано, но не прогонялось на живом

Раздел 4 (передача bundle, сборка в чистом каталоге) и раздел 6 (выкладка)
написаны и проверены тестами на заглушках. На настоящем pwtask ни один из них
не выполнялся ни разу: `sudo -u pwtask` закрыт. Шаг после сессии у наблюдателя
поэтому необязателен — задание доходит до конца сессии, и дальше канал честно
встаёт, показывая состояние, а не молча.
