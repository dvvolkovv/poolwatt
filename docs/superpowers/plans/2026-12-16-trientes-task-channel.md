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

- [ ] `parseTaskHeader(bytes)` разбирает строки `ключ: значение` до первой
      пустой строки и возвращает либо шапку, либо причину отказа.
- [ ] Отказы: нет `poolwatt-task: 1`; повтор ключа; `id` не из `[0-9A-Za-z-]`
      или длиннее 64; `issued`/`expires` не ISO UTC; срок больше 24 ч;
      `timeout-min` не число или больше 240; `session` не `new` и не
      `resume:<id>`; `deploy` не `—` и не `push+restart <имена>`.
- [ ] Тесты на каждую причину.

### 2. Подпись — `src/lib/task-channel/signature.ts`

- [ ] `verifyTaskSignature({ bytes, signaturePath, allowedSigners })` зовёт
      `ssh-keygen -Y verify -f … -I trientes -n poolwatt-task -s …` и подаёт
      байты задания на stdin. Своей проверки подписи нет и не будет.
- [ ] Тесты на настоящих ключах во временном каталоге: верная подпись; чужой
      ключ; не то пространство имён; правка после подписи.

### 3. Журнал повторов — `src/lib/task-channel/seen.ts`

- [ ] `var/task-channel/seen.jsonl`: `wasSeen(id|nonce)`, `remember(entry)`.
- [ ] Запись через временный файл и `mv`.

### 4. Приём — `src/lib/task-channel/intake.ts`

- [ ] `readTaskPair(dir, id)` читает файл задания **один раз** в память;
      и подпись, и шапка разбираются из этих же байтов.
- [ ] `acceptTask(...)` собирает все отказы раздела 2 в один ответ
      `{ state: "accepted" | "refused", reason }`.
- [ ] Тест «подмена файла между проверкой и разбором не влияет»: байты одни.

### 5. Права — `src/lib/task-channel/grants.ts`

- [ ] `grantsOf(header)`: `owner-yes: —` → узкий набор; иначе ровно то, что
      названо словами («выкладка», «боевые секреты», «боевая база»,
      «зависимости», «миграции», «вход и роли»).
- [ ] `disallowedTools(grants)` — список запретов раздела 3, в коде, не в тексте.
- [ ] `preamble(header)` — неизменная преамбула.
- [ ] Тест: слова «owner-yes: да» в теле задания при `—` в шапке ничего не дают.

### 6. Сборка и перенос — `build.ts`, `staging.ts`

- [ ] `buildCommands(...)`: `env -i HOME=<mktemp -d> TMPDIR=<он же>
      PATH=/usr/bin:/bin NEXT_TELEMETRY_DISABLED=1`, `git -c
      core.hooksPath=/dev/null -c core.fsmonitor=false`, `npm ci`, `npm run build`.
- [ ] `envBuildFrom(names)`: настоящие только `NEXT_PUBLIC_*`, остальные
      `build-stub`.
- [ ] `inspectStaging(dir)`: символическая ссылка, жёсткая ссылка, путь с «..».
- [ ] Тесты на каждый случай, включая ссылку на `~dv/.ssh`.

### 7. Сторож выкладки — `deploy-guard.ts`

- [ ] `needsManualFor(files, grants)` по списку раздела 6: всегда вручную —
      `bot/`, `ecosystem.config.js`, `scripts/`, `.github/`, файлы канала,
      `.npmrc`, `.yarnrc*`, `.nvmrc`, `.node-version`, `.env*`; по названному
      праву — `package.json`/`package-lock.json`, `prisma/`, вход и роли.
- [ ] `allowedRestarts(header)`: только `poolwatt-web`, `poolwatt-worker`,
      `poolwatt-realtime`; `poolwatt-bot` — никогда.

### 8. Состояния и отчёт — `status.ts`

- [ ] Переходы `accepted → queued → running → done | refused | timeout |
      failed | cancelled | needs-manual`.
- [ ] `outbox/<id>.status.json` и `outbox/<id>.md` пишутся через временный файл
      и `mv`; `outbox/` в `.gitignore`, права 600.

### 9. Наблюдатель — `bot/task-channel.ts` + `bot/index.ts`

- [ ] Опрос `inbox/tasks/` раз в 30 с, только полная пара.
- [ ] Общий замок на весь бот вместо замка «на пользователя».
- [ ] Запуск `sudo -u pwtask` claude в клоне pwtask, ключ сессии `task:<id>`.
- [ ] Тайм-аут: SIGTERM, через 30 с SIGKILL.
- [ ] После сессии — убить процессы pwtask и проверить `pgrep`.
- [ ] Команды `/cancel_task <id>` и `/channel on|off|status`.
- [ ] Уведомления владельцу; недоступный Telegram работу не останавливает.

### 10. Проба (раздел 8)

- [ ] Не начинается, пока владелец не откроет `sudo -u pwtask` и не заведёт
      отдельную авторизацию claude для `pwtask`.
