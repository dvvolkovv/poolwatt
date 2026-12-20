@AGENTS.md

# Poolwatt — Claude playbook

Poolwatt is the energy-market sibling of
[trientes](https://github.com/dvvolkovv/trientes). The architecture is
deliberately the same shape (Next.js 16 + Prisma + Redis + grammy bot + PM2
under nginx) so patterns learned in either project transfer directly.

## Active assignment: the TZ

The owner wants the whole TZ delivered. It is the default job: "продолжай",
"дальше", "делай остальное" mean the TZ, not some other plan with open boxes.

- Requirements: `inbox/Poolwatt__ТЗ_на_биржу_листинг_и_платежную_систему.md`
  (54 sections, 55 user stories), limits in the two legal plans next to it.
- Progress: `inbox/TZ-STATUS.md`. It is the only source of truth: read it first,
  update it last. Both stay out of git, because the repo is public: do not copy
  TZ text into commits, docs or code beyond section and story numbers.

Every run:

1. Take the first block in the tracker that is neither finished nor waiting for
   the owner. One block per run, or a part of one that can be finished — the
   one the owner gave the go-ahead for in answer to the question of part 3 of
   the report protocol below. A bare "продолжай" / "дальше" is that go-ahead
   for the block the last report named.
2. Follow the skills: brainstorming → spec → writing-plans → TDD →
   verification-before-completion. When brainstorming needs the owner, send one
   message with numbered questions and a recommendation for each, write them to
   the tracker, and move on to the next unblocked block.
3. Commit after every green step. A run is killed at `CLAUDE_TIMEOUT_MS` and
   leaves behind whatever was not committed.
4. A story is done when every acceptance criterion in the TZ is met through what
   a person of that role really uses (a page, a notification, a file), checked on
   a running build. An endpoint without a page is "частично".
5. Never stand in for the outside world in production: no invented IBANs, cards,
   KYC results, prices or licences. Build such features behind a switch in
   `src/lib/exchange/gates.ts` that is closed by default, mark the story
   "ждёт владельца" and say what is needed. Only the owner opens a switch.
6. Anything that moves money or energy: `Idempotency-Key`, one transaction, an
   AuditLog entry, and a test for the concurrent case.
7. Tests only against the throwaway database (see Known gotchas), and the whole
   suite with e2e before a deploy. `src/test-setup.ts` enforces it since
   2026-12-16 (ревью 7b): a test that touches the database fails before its
   first query unless `DATABASE_URL` names `poolwatt_test` exactly
   (`DATABASE_URL=…/poolwatt_test ./node_modules/.bin/vitest run`) — vitest
   pulls `.env.local` in, and on the server that is the production database.
   **Not on the production server:** there `poolwatt_test` lives in the same
   Postgres as production, next to the production Redis and broker, and a
   database run is only for a separate box. Without `POOLWATT_TESTS_NETWORK=1`
   (from the shell only — a line in `.env*` does not count) the keys of outside
   services (OpenAI, Resend, Telegram, …) are taken out of the test
   environment, Redis and MQTT always get dead addresses, `fetch` is refused
   altogether, loopback included, and `dotenv` loads nothing.
8. Tick the boxes of a plan as you go.
9. Finish with a report in the three parts of the report protocol below — what
   is done from the TZ and how it was checked, what is left, and the question
   about the next block (may I, and what for) — then stop and wait for the
   answer. Audio reports are not committed (`*.mp3` is ignored).

## How to report to the owner

**Everything you say to the owner is in Russian. Always, without exception.**
The owner repeated this on 2026-11-26: never report in English — not a status
line, not a summary, not a one-word answer, not a commit explanation in chat.
Every message in the conversation and every Telegram reply is Russian text (plus
the two audio files, RU + SK). Code, commit messages, file names and skill
output stay as they are; the words addressed to the owner do not.

The owner asked for this explicitly (2026-11-24): keep going through the queue
one task at a time, and **report after every finished task**, not only at the
end of the run.

### The report protocol (set by the owner on 2026-11-28)

Every report to the owner has exactly these three parts, in this order, and
**never skips the third**:

1. **Что сделано из ТЗ.** Which TZ section / story number, and what a person of
   that role can now actually do. Plain words, as if over the phone.
2. **Что осталось сделать — и к чему ты приступаешь.** What is still open in
   the tracker after this task, how much of it, and roughly how long. Name what
   waits for the owner separately from what is ours to do, and say out loud
   which block you are taking next. The owner said on 2026-12-09 that this is
   the part he listens for most: never compress it to a phrase, never leave the
   "next" unnamed.
3. **Вопрос владельцу — обязательный.** Name the next block and ask two things
   in one breath:
   - **можно ли это делать** — a direct request for the go-ahead, and
   - **для чего это нужно сделать** — the purpose, stated by Claude, not asked
     of the owner: what breaks or stays unfinished in the TZ if this block is
     not done, and who feels it.

   Then **stop and wait for the answer.** A question asked while already
   starting the next block is theatre. The answers that unblock are the usual
   ones — "продолжай", "дальше", "делай" — and they mean the named block.

Shape of the report:

- Plain words, no tables, no jargon, no code. Short: a few sentences per
  finished task.
- Russian text always, plus the two audio files (RU + SK), as the bot-response
  rules below require. English is never acceptable, in any part.
- The question of part 3 goes into the audio too — it is the point of the
  report, not a postscript.

**Every report ships as MP3 — repeated by the owner on 2026-12-09.** Not only
the Telegram ones: any report in any session, including this conversation, is
spoken audio plus the Russian text. Two files always (RU, and the `-sk`
sibling), made in one run:

```bash
echo "<полный текст отчёта>" | npx tsx scripts/status-report-audio.ts - status-report --send
```

**`--send` is part of the recipe, not an option.** Without it both MP3s stay
on the server as files, and a file in `/home/dv/poolwatt/` is not a report:
the owner listens in Telegram and never opens folders. The flag posts both
files through `@poolwattbot` to the chats the bot has actually talked in
(`var/telegram-chats.json`, written by a middleware in `bot/index.ts`), and
only then to the raw ids in `BOT_ALLOWED_USER_IDS`. The order matters: the
whitelist holds **user** ids, and `sendAudio` to a user who has never opened
a private chat with the bot answers `chat not found` — on 2026-12-09 all four
whitelisted ids answered exactly that while the owner was mid-conversation.
`--send-only` re-sends the two existing MP3s without paying for synthesis
again. `var/` is gitignored, so the chat list never reaches the public repo.

The audio carries the **whole** report, all three parts word for word — what
was done, what is left, what comes next, and the question. An MP3 that only
summarises the work done, or that drops the remaining-work part, does not count
as a report: the owner listens rather than reads, so anything missing from the
audio never reached him. And every spoken word is Russian; Claude keeps slipping
into English, and the owner has had to say so again.

**Never shorten a report because it is going to be spoken.** The owner said on
2026-12-09 that he was not getting the full volume of information, and the
cause was in the code, not in the wording: `synthesizeVoice` cut every voice
reply at 600 characters, so each Telegram report was its first ~30 seconds and
the owner never heard part 2 or part 3 at all. Since then there is no limit
anywhere in the audio path — a long text is read in ~3500-character chunks on
paragraph boundaries and arrives as several voice messages captioned «2 из 3»,
and the Slovak translation is made chunk by chunk, so the Slovak file is a
translation and not a summary. Two consequences for every run:

- A full report is expected to be minutes of audio, several voice messages
  long. That is correct, not a mistake to trim.
- If audio ever arrives cut off again, look first at `bot/tts.ts` and
  `bot/index.ts` (`sendVoiceParts`) — a reintroduced character limit, not the
  report text, is the likely cause. The guard is
  `bot/__tests__/tts-full-report.test.ts`.
- If a block is blocked on the owner (a closed gate in `gates.ts`, a missing
  licence, a provider), say so in part 2 and ask in part 3 about the first
  block that is **not** blocked.

Other Claude sessions deploy from this directory too. Before `git add -A`, look
at `git status` and leave alone what you did not change.

## Domain cheat sheet (trientes → Poolwatt)

| trientes                 | Poolwatt                                              |
| ------------------------ | ---------------------------------------------------- |
| Coin                     | Producer (a household with a renewable powerbank)    |
| CoinSnapshot             | ProducerSnapshot (SoC, 24h kWh, price, weather)      |
| GlobalStats              | GridStats                                            |
| Exchange                 | Hub (aggregator / microgrid / utility partner)       |
| Market / trading pair    | Offer (kWh × price × window)                         |
| Buyer-side trade         | Contract                                             |
| CoinRequest              | ProducerRequest (household applies to be listed)     |
| Watchlist                | Watchlist (favorite producers) + HubWatchlist        |
| Fear & Greed Index       | Green Index (% of renewable kWh in the last 24h)     |
| Price USD per coin       | Price USD per kWh                                    |
| Market cap               | Lifetime kWh delivered                               |
| 24h volume               | 24h kWh delivered                                    |

When introducing a new feature, first check whether a sibling pattern exists in
the upstream trientes repo — it almost always does, and porting saves time.

## Live state (as of 2026-05-24)

| Component               | Status                                                  |
| ----------------------- | ------------------------------------------------------- |
| Server                  | `dv@77.221.159.163` — hostname `powerbank.ptr.network`  |
| OS                      | Ubuntu 24.04+, Node v22.22.2, npm 10.9.7, pm2 7.0.1     |
| Canonical checkout      | `/home/dv/poolwatt/` (push originates here, not laptop) |
| GitHub origin           | `git@github.com:dvvolkovv/poolwatt.git` (public)        |
| Telegram bot            | `@poolwattbot` — live under PM2 process `poolwatt-bot`  |
| PM2 processes           | `poolwatt-web`, `poolwatt-worker`, `poolwatt-realtime`, `poolwatt-bot` — all four in `ecosystem.config.js` |
| Phase                   | 1 — landing renders mock data; no DB yet                |

## Deploy & push — "the server IS production"

Same model as the reference trientes: the `/home/dv/poolwatt/` checkout on the
box **is** the live production box, not a clone. No separate deploy step over
the wire; processes serve straight from this directory via PM2.

```bash
# From the laptop: edit code locally, then sync + commit + push in one round-trip.
# CRITICAL: --exclude='.env*' — the server's .env.local has runtime secrets
# (bot whitelist, auth tokens, OAuth-related config) that DO NOT exist on the
# laptop. Without these excludes, --delete will nuke them.
rsync -az --delete \
  --exclude='node_modules' --exclude='.next' \
  --exclude='.env' --exclude='.env.local' --exclude='.env.local.bak' \
  --exclude='var' --exclude='inbox' \
  -e "ssh -i ~/.ssh/id_ed25519" \
  ~/poolwatt/ dv@77.221.159.163:/home/dv/poolwatt/

ssh dv@77.221.159.163 'cd ~/poolwatt && \
  git add -A && \
  git commit -m "..." && \
  git push'
```

The recipe ends with the report to the owner, not with a bot restart. Web,
worker and realtime restart as described in "Common ops"; `poolwatt-bot` only
after the code has been reviewed, only through `scripts/restart-bot.ts`, and
never from a channel task — see "Правила бота" below.

**Never push from the laptop.** The laptop's keys aren't registered with the
`dvvolkovv` GitHub account. The server's dedicated push key is
`/home/dv/.ssh/id_ed25519_github` with a matching `Host github.com` block in
`/home/dv/.ssh/config`.

## SSH

From laptop to server, always use the user's primary key:
```bash
ssh -i ~/.ssh/id_ed25519 dv@77.221.159.163
```
There is also `~/.ssh/id_ed25519_poolwatt` left over from a one-time
provisioning attempt — **don't use it**, it's not installed on the server.

## Taler ID login

Sign-in and registration with Taler ID (OpenID Connect) next to nickname +
password. Design: `docs/superpowers/specs/2026-11-24-talerid-login-design.md`.

- Code: `src/lib/talerid/` (provider, linking rules), wired in `src/lib/auth.ts`.
  No PrismaAdapter; no provider tokens are stored.
- Keys: `TALERID_CLIENT_ID`, `TALERID_CLIENT_SECRET` in `.env.local`. The client
  is managed at https://talerid.io/developers/, redirect URI
  `https://poolwatt.com/api/auth/callback/talerid`.
- `User.passwordHash` is nullable: accounts created through Taler ID have none.
- Accounts are never linked by email, only from settings by the signed-in user.
  Accounts hold exchange wallets, so keep it that way.
- nginx redirects `www.poolwatt.com` to the apex. Without it a flow started on
  www loses its state cookie, because callbacks always go to `NEXTAUTH_URL`.

## Common ops

```bash
ssh dv@77.221.159.163 'pm2 status'
ssh dv@77.221.159.163 'pm2 logs poolwatt-bot --lines 50 --nostream'

# poolwatt-bot — only after code review, never from a channel task, and only
# this way (AuditLog bot.restart.requested before pm2, bot.restarted after,
# both with --by and --why; the bot checks pm2's restart count against them
# when it starts and tells the owner about a restart without a row).
# Never `pm2 restart poolwatt-bot` by hand.
ssh dv@77.221.159.163 'cd ~/poolwatt && ./node_modules/.bin/tsx scripts/restart-bot.ts \
  --by "<кто перезапускает>" --why "<основание: чьё ревью, какой коммит>"'

# After lib changes that the worker imports — restart the worker too,
# else tsx serves stale lib (worker pins source at boot).
ssh dv@77.221.159.163 'pm2 restart poolwatt-worker'

# After ANY change to a Next.js page / layout / server action /
# component / i18n message — REBUILD before restarting the web
# process. `npm start` is `next start` (serves pre-built `.next/`),
# so `pm2 restart poolwatt-web` alone serves stale code. Curl smoke
# checks may pass by coincidence (mock and DB data overlap).
ssh dv@77.221.159.163 'cd ~/poolwatt && npm run build && pm2 restart poolwatt-web'

# §15 WebSocket channels run in their own process (Next.js serves no
# upgrades). nginx proxies /ws to 127.0.0.1:3101; the process only fans out
# what the web process publishes on Redis, so restart it after changes to
# src/lib/exchange/realtime.ts.
ssh dv@77.221.159.163 'pm2 restart poolwatt-realtime'
ssh dv@77.221.159.163 'curl -s http://127.0.0.1:3101/health'
```


## iOS builds (via the Mac at home)

This server cannot build iOS apps (Linux). For iOS work, drive the Mac at
home through a reverse SSH tunnel that the Mac holds open (LaunchDaemon
`com.poolwatt.tunnel.powerbank` on the Mac forwards `127.0.0.1:2222` here
to mac:22). A `~/bin/mac-ios` wrapper SSHes back through that tunnel and
invokes a fastlane lane on the Mac:

```bash
/home/dv/bin/mac-ios --lane build_sim            # ~2 min — simulator smoke + unit tests
/home/dv/bin/mac-ios --lane release_testflight   # ~5 min — signed IPA → TestFlight
```

Both commands block until the lane finishes and inherit its exit code. On
success, `release_testflight` returns immediately after upload — TestFlight
processing (5–15 min) happens server-side at Apple. The user sees the build
in their TestFlight app once Apple finishes processing.

**A processed build is not yet an installable one.** `upload_to_testflight`
answers nothing about export compliance, so a build lands as
`processingState=VALID` but `internalBuildState=MISSING_EXPORT_COMPLIANCE`,
and then *no* tester can install it — the invitation endpoint refuses with
`NO_INSTALLABLE_BUILDS` and TestFlight shows the tester an empty app list.
Build 1.0 (4) sat like that from 2026-11-25 until 2026-11-26. `Info.plist` in
the iOS repo now carries `ITSAppUsesNonExemptEncryption = false` (the shell
only speaks HTTPS through the system stack), which answers it at upload time.
After any upload, check the state rather than trusting `VALID`:

```bash
# on the Mac, with ~/.poolwatt-ios-secrets/credentials.env sourced
bundle exec ruby -e 'require "spaceship"; …'   # GET /v1/builds?include=buildBetaDetail
```

Ready means `internalBuildState=IN_BETA_TESTING`. Testers live in the
`Internal` group (`hasAccessToAllBuilds=true`, so every build reaches them);
adding one is a POST to `v1/betaTesters` with a `betaGroups` relationship, and
the invitation mail is a separate POST to `v1/betaTesterInvitations`.

If `mac-ios` returns SSH-level errors (`Connection refused`, `timeout`),
the reverse tunnel is down. Ask the user to check
`~/Library/Logs/poolwatt-tunnel-powerbank.log` on the Mac.

Source of truth: the iOS project lives in `/Users/aleksandrswiss/poolwatt-ios/`
on the Mac (separate repo). Since 2026-11-25 it is a **Capacitor shell** over
`https://poolwatt.com/app`, not a SwiftUI app — the old single-screen SwiftUI
producer list is still in that repo's history on `main`, the shell lives on
`capacitor-shell`. Consequences:

- `ios/App/App.xcodeproj` is committed source now (it carries the build
  settings and the build number fastlane increments); the xcodegen
  `project.yml` flow is gone.
- Both lanes run `npx cap sync ios` first. A change to the web app needs no
  iOS build at all — the shell loads the live site.
- `bin/build` on the Mac pins `/opt/homebrew/opt/ruby/bin` onto PATH. `bash
  -lc`, which `mac-ios` uses, otherwise resolves Apple's system Ruby 2.6,
  which cannot run a modern bundler — the whole pipeline was dead from a
  Homebrew Ruby upgrade until this was pinned.


## Android builds (on this server)

Unlike iOS, Android builds run directly on this Linux server — no Mac
involvement. A Capacitor app at `~/poolwatt-android/` wraps the live
`https://poolwatt.com` website in a WebView. The build produces a
debug-signed APK that is published to the existing nginx hostname.

```bash
/home/dv/bin/android-build                # build + publish (default)
/home/dv/bin/android-build --no-publish   # build only, no copy to /downloads/
```

The script prints the latest and versioned download URLs on success. On
failure it prints the last Gradle stderr — pass straight to Telegram.

Always invoke with the absolute path. The bot's `claude -p` is
non-interactive and does not load `~/.profile`, so `~/bin` is not on
PATH (same lesson as `mac-ios` in the iOS section above).

Downloads land at:
- `https://poolwatt.com/downloads/poolwatt.apk` — always latest
- `https://poolwatt.com/downloads/poolwatt-build-<N>.apk` — versioned
- `https://poolwatt.com/downloads/` — autoindex listing all builds

Builds keep on disk the newest 20 versioned APKs (~80 MB ceiling since
each APK is ~4 MB).

The script runs `npx cap sync android` before gradle. Until 2026-11-25 it did
not, so a changed `capacitor.config.json` or `www/` never reached the APK:
gradle reported every task `UP-TO-DATE` and published the previous shell. If an
APK ever behaves like an older build, check that the sync step is still there.

Source of truth: `~/poolwatt-android/` (its own git repo on this server).
Spec + plan in this repo at `docs/superpowers/specs/2026-05-25-android-build-pipeline-design.md`
and `docs/superpowers/plans/2026-05-25-android-build-pipeline.md`.

## Канал заданий Trientes

Задание приходит подписанным файлом по ssh в `inbox/tasks/` парой
`<id>.task.md` + `<id>.task.md.sig`, и Telegram в этом пути не участвует.
Наблюдатель живёт внутри процесса `poolwatt-bot` (`bot/task-channel.ts`),
отдельного процесса pm2 у канала нет и не будет. Порядок решений — в
`src/lib/task-channel/`, вся логика покрыта тестами; на живом pwtask ничего из
раздела 4 и 6 ещё не выполнялось.

Три вещи, которые легко забыть:

- **Права даёт только подписанная шапка.** `owner-yes` в шапке — договор;
  те же слова в тексте задания не значат ничего, и на это есть тест
  (`grants.test.ts`). Если правка «починит» это — канал перестанет быть
  каналом.
- **Файл задания читается один раз.** И подпись, и шапка, и текст берутся из
  одних байтов. Второе чтение с диска — это окно, в которое файл подменяют
  после проверки подписи.
- **Свой канал задание не правит.** `src/lib/task-channel/`, `bot/`,
  `ecosystem.config.js`, `scripts/`, `.github/`, `.env*`, `.npmrc`, `.nvmrc`
  всегда needs-manual, даже с `owner-yes`. Список — `deploy-guard.ts`.

Управление: `/channel on|off|status` и `/cancel_task <id>` для своих.
Выключатель лежит файлом в `var/task-channel/`, чтобы переживать
`pm2 restart`. Журнал повторов — `var/task-channel/seen.jsonl`. Отчёты —
`outbox/<id>.status.json` и `outbox/<id>.md`, 600, в `.gitignore`.
Доверенный ключ — `~/.config/poolwatt-channel/allowed_signers`, 600, вне
репозитория.

**Пробу раздела 8 сами не начинаем** — решение владельца от 2026-12-16: её
запускают задания, которые пришлёт команда Trientes. Писать задания себе самим
нельзя: это проверяло бы наш же замысел нашими же руками.

Чего не хватает (шаги владельца): отдельная авторизация claude для pwtask
(каталога `~/.claude` у него нет вовсе, `ANTHROPIC_API_KEY` в окружении тоже
нет — claude запустится и работать откажется) и отдельная роль Postgres для
репетиционной базы задания (входить в кластер могут только `poolwatt` и
`postgres`). Право `sudo -u pwtask` владелец уже выдал: `sudo -l` показывает
`(pwtask) NOPASSWD: ALL`, а `sudo -n -u pwtask /usr/bin/claude --version` из
пустого окружения отвечает версией.

## Правила бота

Ред. 7 § 8, решение владельца от 2026-12-16; правило перезапуска — решение
владельца от 2026-12-17.

- **`poolwatt-bot` перезапускается только после ревью кода, только скриптом
  `scripts/restart-bot.ts` и никогда — из задания канала Trientes.** Правка в
  `bot/`, которая «требует» перезапуска, сначала коммитится и проходит ревью;
  в отчёте пишем «боту нужен перезапуск», и до ревью бот не трогаем. Сессия
  claude по ходу своей работы бот не перезапускает. Путь один:
  `scripts/restart-bot.ts --by … --why …`, где `--by` — кто перезапускает, а
  `--why` — основание: чьё ревью и какой коммит. Скрипт пишет строку
  `bot.restart.requested` в AuditLog (кто, основание, от какого пользователя
  ОС, сколько рестартов было у pm2), зовёт `pm2 restart` и пишет
  `bot.restarted` — с теми же «кто» и «основание», удался ли и сколько
  рестартов стало. Бот при старте
  сверяет счётчик pm2 с этими строками (`bot/restart-check.ts`): рестарт без
  строки — сбой или чужие руки, и владелец получает об этом строку в
  Telegram. От pwtask скрипт отказывает. Повод: 16.12 в
  08:49:49 бота перезапустили из сессии claude, и в журналах не осталось ни
  кто, ни зачем. `poolwatt-web`, `poolwatt-worker` и `poolwatt-realtime` —
  как прежде, по «Common ops».

  Практика команды (не слово владельца): ревью — не автором правки; у нас
  ревьюер dex-53. Это только ужесточает правило владельца; скажет владелец
  иначе — строку уберём.
- **Отзыв входа claude у pwtask — не трогая вход бота.** Вход бота живёт в
  `/home/dv/.claude/`, вход заданий канала — в `/home/pwtask/.claude/`, и они
  не связаны. Владелец отзывает только второй:
  `sudo -n -u pwtask /usr/bin/claude auth logout`; если вход был ключом
  (`ANTHROPIC_API_KEY` в окружении pwtask), — отозвать этот ключ в консоли
  Anthropic. `/home/dv/.claude/` при этом не трогать: без него бот перестаёт
  отвечать.
- **id задания канала — без ведущего «-»:** `/^[0-9A-Za-z][0-9A-Za-z-]{0,63}$/`
  (уточнение ред. 6 § 2: id идёт в `mv`, `test` и `md5sum`, и «-x» там читается
  как ключ). Так написан `TASK_ID_RE` в `src/lib/task-channel/archive.ts`;
  `ID_RE` в `header.ts` пока шире (ведущий «-» пропускает) — правка канала,
  делается не из задания, а отдельно с разрешения владельца.

## Журналы входов и действий

Ред. 7. Код — `src/lib/audit/`.

- `LoginEvent` — каждая попытка входа (форма, `/v1/auth/login`, Taler ID) и
  каждый отказ в сверке сеанса (не чаще строки в минуту на учётку, версию
  токена и причину). Ни пароля, ни кода, ни введённой строки: учётка есть — её
  id и снимок ника; нет — «<вид ника>» или «<не ник>» и длина (ревью 7b; три
  первых знака оказались началом пароля). Без внешнего ключа на User. `/v1` —
  «ok» только после выписки токена. 180 дней, уборка — воркер
  (`runLoginEventPurge`, пачками по времени базы).
- `AdminAuditLog` — каждое действие с правом ADMIN (действия админки,
  изменяющие `/v1/admin`, админские скрипты с подписью
  «script:<имя>@<пользователь ОС>»). Сторож — `admin-guard.test.ts`. Скрипты
  пишут строку в той же транзакции, что и изменение. Действия админки зовут
  сервисы без параметра транзакции, поэтому там `recordAdminActionOrLog` после
  действия и до писем: сбой записи — в лог, письмо уходит. Открытый долг
  «атомарность»: сервисам нужен параметр tx.
- `AuditLog` с `ip` — роль, блокировка, пароль, 2FA, почта, токены и ключи
  (`writeAccessAudit`). «До» и «после» — белым списком `AUDIT_FIELDS`.
- Журналы только дописываются: в коде — сторож `append-only.test.ts`, в базе
  (решение владельца 2026-12-17) — триггеры миграции
  `20261216160000_login_and_admin_journals`: `AuditLog` и `AdminAuditLog` не
  правятся, не удаляются и не очищаются TRUNCATE; `LoginEvent` удаляется только
  старше 180 дней (уборка воркера). Исключение — только база `poolwatt_test`,
  где тесты убирают за собой. Строка `AdminAuditLog` без `actorId` — только с
  подписью `script:…` (CHECK). Просмотр —
  `/admin/journal` (права — в самой странице и в каждой функции чтения
  `journal.ts`, до 50 страниц, курсор); для команды Trientes —
  `./node_modules/.bin/tsx scripts/audit-tail.ts [N]` (логины тремя знаками,
  адреса /24).
- Адрес клиента — `client-address.ts`: сокет-петля ⇒ последний элемент
  X-Forwarded-For (его дописывает nginx), иначе адрес сокета. Держится на
  `next start -H 127.0.0.1` (сторож `app-port.test.ts`) и на
  `$proxy_add_x_forwarded_for` в обоих `location` nginx, которые проксируют
  сайт. CDN или прокси впереди nginx нет; если появится — правило менять.
  Сверено 16.12 dex-16 (ss, nginx): `:3000` слушает только 127.0.0.1; в
  `/etc/nginx/sites-enabled/poolwatt.com` у `location /ws` и `location /` —
  `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`,
  `/downloads/` nginx отдаёт сам. Импортировать `client-address` можно только
  журналам и входу (сторож `client-address-imports.test.ts`).

## Known gotchas

- **`npm install` in this shell drops devDependencies.** The shell `claude`
  runs in exports `NODE_ENV=production`, so plain `npm install <pkg>` prunes
  vitest, playwright and the rest, and the next test run dies with
  `Cannot find module 'vitest/config'`. Always
  `NODE_ENV=development npm install …`, and run a plain
  `NODE_ENV=development npm install` to repair a tree that was already pruned.

- **MQTT telemetry.** A local mosquitto on `127.0.0.1:1883` carries §4/US-03
  readings; config in `/etc/mosquitto/conf.d/poolwatt.conf`, switched on for
  the worker by `MQTT_URL` in `.env.local`. The broker is transport only — the
  asset identity is the telemetry key inside each message
  (`src/lib/exchange/mqtt-telemetry.ts`), so anonymous local publishing is
  safe. Smoke test:

  ```bash
  mosquitto_pub -h 127.0.0.1 -t "poolwatt/v1/assets/<assetId>/readings" \
    -m '{"key":"pwt_…","intervalStart":"2026-11-24T14:45:00.000Z","energyKwh":4.125}'
  tail -5 /home/dv/.pm2/logs/poolwatt-worker-out.log
  ```

  Exposing it to real inverters needs TLS on 8883 and per-asset broker
  credentials — the owner's call, not ours.

- **`next start` listens on `*:3000` by default, and it fabricates
  `x-forwarded-for`.** Two separate traps, both found on 2026-12-15 while
  building the PLWT oracle API (`/api/internal/plwt`, reachable from
  127.0.0.1 only).

  First: the web process used to bind every interface, so a request straight
  from the internet to :3000 bypassed nginx entirely and arrived **without**
  any proxy headers — the exact shape a "came from localhost" rule trusts.
  `start` is now `next start -H 127.0.0.1`; `poolwatt-realtime` already bound
  to loopback. Check with `ss -ltn | grep 3000` after any change to the start
  script, and never write a rule that grants rights to a request merely
  because it looks local.

  Second: Next sets `x-forwarded-for ??= socket.remoteAddress` on every
  request (`node_modules/next/dist/server/base-server.js`). So "the header is
  present ⇒ it came through nginx" is false — the header is always present.
  Distinguish by **value**: the address must be a loopback one. nginx uses
  `$proxy_add_x_forwarded_for`, which always appends the real client address,
  so a forged header can never yield a bare loopback value. The one place
  allowed to read these headers is `src/lib/plwt/oracle-auth.ts`, and
  `src/lib/plwt/localhost-trust.test.ts` fails if any other file starts.

- **Входящий адрес хаба закрыт тайной в самом адресе.** С 2026-12-20 у шлюза
  eMSP есть три маршрута приёма от Hubject —
  `POST /api/roaming/oicp/<ключ>/charging-notification`, `/charge-detail-record`
  и `/authorize-start`. В OICP у входящих вызовов нет ни заголовка авторизации,
  ни токена в теле: подлинность держится на клиентском сертификате mTLS,
  которого до онбординга нет. Поэтому ключ живёт в `HUB_INBOUND_KEY` (не короче
  32 знаков) и сверяется из `src/lib/emsp/oicp/inbound-auth.ts`. **Переменная не
  задана — все три маршрута отвечают 404**, и это по умолчанию: адрес, о
  котором никому не сказано, не подтверждает, что он есть. Порядок отказов —
  404 (не тот ключ) → 503 (гейт `HUB_ROAMING` закрыт) → 200 с `Result: false`
  (поняли, но не берём: для хаба 4xx значит «у них сломалось», и он повторяет
  вечно). Заголовки `X-SSL-Client-*` не читает никто и читать их нельзя, пока
  nginx не начнёт ставить их сам на обоих `location`, — иначе назваться хабом
  сможет кто угодно (тот же урок, что с `x-forwarded-for` выше).

- **A PM2 process can carry a stale environment forever.** `poolwatt-web`
  was started by hand long ago in a shell that had `NEXTAUTH_SECRET=CHANGE_ME`,
  and Next.js never overrides a variable that already exists in
  `process.env` — so for months the web process signed with `CHANGE_ME`
  while `.env.local` said otherwise. Nothing broke only because Auth.js v5
  prefers `AUTH_SECRET`, which was absent from that environment and therefore
  came from the file. It surfaced when the realtime process started refusing
  every ticket. All four apps are now defined in `ecosystem.config.js`;
  start them from there (`pm2 start ecosystem.config.js --only <name>`) and
  check with `pm2 env <id>` when two processes disagree about a secret.
  `poolwatt-bot` still holds the stale value — harmless, it signs nothing,
  and restarting the bot kills the `claude -p` run that is doing the work.

- **Redis is now a running dependency.** `redis-server` on
  `127.0.0.1:6379` (local only, `protected-mode yes`) carries the §15
  realtime bus: the web process `PUBLISH`es, `poolwatt-realtime`
  subscribes to `poolwatt:rt:*` and fans out to browsers. Nothing is
  stored, so a Redis restart costs at most one missed tick.

- **dotenv + `.env.local`.** Standalone Node entrypoints (`bot/`, `worker/`)
  must explicitly load both files; `import "dotenv/config"` only loads
  `.env`. See `bot/config.ts` for the canonical pair-load pattern. Next.js
  itself handles `.env.local` automatically.
- **Scripts with the database load `.env.local` themselves.** On the server
  `DATABASE_URL` lives only in `.env.local`, and Prisma on its own reads only
  `.env` — so `./node_modules/.bin/tsx scripts/restart-bot.ts …` died on
  2026-12-17 with «Environment variable not found: DATABASE_URL». Every
  `scripts/*.ts` that touches the database has `import "./load-env";` as its
  FIRST import (ESM runs imports in order, so the env is there before
  `@/lib/prisma` builds the client). `scripts/load-env.ts` loads `.env.local`
  then `.env` with NO `override`: the shell beats both files — unlike
  `bot/config.ts` — so a `DATABASE_URL` from the shell always wins.
  Exception on purpose: `scripts/seed.ts` writes to the database and loads
  NO env file — without `DATABASE_URL` in the shell it fails rather than
  reaching production (dex-03, 2026-12-17). Guard: `src/lib/ops/scripts-env.test.ts`
  (list `NO_ENV`).

- **macOS tar attributes.** `tar -czf` on macOS embeds `LIBARCHIVE.xattr.*`
  attributes and `._*` AppleDouble files. When extracting on Linux you'll see
  warnings (harmless) and a clutter of `._*` files in every directory
  (`find . -name '._*' -type f -delete` to clean). Use rsync instead of tar
  for deploys to skip both issues entirely.

- **Phase 1 reads no DB.** `src/lib/snapshot.ts` returns mock data from
  `src/lib/producers.ts`. Don't add Prisma calls until Phase 2 lands — the
  shape is intentional so the landing demo runs without infra.

- **rsync --delete also eats `var/` and `inbox/`.** `var/listing-docs/` holds
  the KYB documents producers uploaded (ТЗ §4, US-01) and `inbox/` holds the
  TZ and the progress tracker. Both are gitignored and exist only on the
  server, so a sync from a laptop without `--exclude='var' --exclude='inbox'`
  destroys them — and the documents are not recoverable from git. The recipe
  in the deploy section has both excludes.

- **rsync --delete eats `.env.local`.** The laptop checkout has no
  `.env.local` (gitignored, secrets live only on the server). Without
  `--exclude='.env.local'` in the rsync recipe, every sync **wipes** the
  server's secrets — including `BOT_ALLOWED_USER_IDS` for the bot.
  Symptom: bot starts with `whitelist=(empty)` after a sync. Fix: always
  use the rsync recipe in the deploy section above; it includes the
  necessary excludes.

- **Bot is a Claude-runner.** `bot/index.ts` spawns `claude -p` on the
  server for any free-form text from whitelisted Telegram users
  (`BOT_ALLOWED_USER_IDS`). Auth is via `claude auth login` on the
  server — credentials live in `~/.claude/` under user `dv`. Sessions
  must be persisted across restarts (e.g. to a JSON file or Redis) so
  that conversation context survives `pm2 restart poolwatt-bot`. The `superpowers` plugin (`obra/superpowers`) is installed
  at user scope, so the bot's spawned claude has TDD/debugging/etc.
  skills available.

- **e2e больше не запускается без окружения — и это нарочно.** С 2026-12-16
  у адреса сборки, базы прогона и пароля фикстур нет значений по умолчанию:
  `globalSetup` отказывается начинать прогон, пока не названы
  `E2E_DATABASE_URL`, `PUBLIC_BASE_URL` и `E2E_PASSWORD`. Повод был не
  теоретический: прогон по умолчанию смотрел на `https://poolwatt.com` и на
  боевую `DATABASE_URL`, поэтому заводил в боевой базе живых сотрудников с
  паролем `Pass1234` из публичного репозитория. Сторож на всё дерево —
  `src/lib/testing/e2e-fixture-hygiene.test.ts`; единственный файл, которому
  положено знать имена переменных, — `tests/e2e/env.ts`.

  Репетиционная сборка на отдельной базе, как гоняли проверку пункта 6.
  **Не на боевом сервере** (ревью 7b, 16.12): `poolwatt_test` там в одном
  Postgres с боевой базой, рядом боевые Redis и брокер, — рецепт для отдельной
  машины:

  ```bash
  cd ~/poolwatt
  TESTDB="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' \
    | sed 's|/poolwatt?|/poolwatt_test?|')"
  DATABASE_URL="$TESTDB" NEXTAUTH_URL="http://127.0.0.1:3002" \
    npx next start -H 127.0.0.1 -p 3002 &          # вторая сборка, та же .next
  # Третья сборка — с открытым гейтом роуминга, только для экранов 1–5 этапа 1.
  DATABASE_URL="$TESTDB" NEXTAUTH_URL="http://127.0.0.1:3003" \
    HUB_ROAMING=open EMSP_PROVIDER_ID=SK-PWT \
    HUB_OICP_URL=http://127.0.0.1:1/oicp HUB_OICP_TOKEN=e2e-not-a-real-token \
    npx next start -H 127.0.0.1 -p 3003 &
  E2E_DATABASE_URL="$TESTDB" PUBLIC_BASE_URL="http://127.0.0.1:3002" \
    E2E_ROAMING_BASE_URL="http://127.0.0.1:3003" \
    E2E_PASSWORD="e2eRun$(openssl rand -hex 6)1" npx playwright test --workers=2
  ```

  **Зачем третья сборка и почему она безопасна.** Экраны 1–5 роуминга без
  `hubRoamingOpen` данных не имеют вовсе: карта отдаёт пустой список, карточка
  станции — 404, сканер — «такой зарядки у нас нет». Это их честные пустые
  состояния, и проверяются они на обычной сборке (порт 3002); вид тех же
  экранов со станциями проверить без открытого гейта нельзя. Открытый гейт сам
  по себе наружу не ходит: выгрузки каталога делает воркер, которого в прогоне
  нет, а старт сеанса упирается в `acquiring()` раньше, чем в адаптер хаба.
  Адрес хаба в этой сборке — петля на закрытый порт, и `SK-PWT` — только форма,
  которую требует гейт: настоящий ID провайдера даёт Министерство экономики СР,
  и в боевое окружение эта строка не попадает. Без
  `E2E_ROAMING_BASE_URL` прогон идёт как прежде, а случаи, которым нужна третья
  сборка, помечаются пропущенными с причиной (`ROAMING_SKIP` в
  `tests/e2e/env.ts`).

  **Девять случаев на репетиционной сборке пройти не могут — и это не поломка.**
  Найдено 2026-12-16 первым полным прогоном на отдельном порту: 371 прошёл, 9
  упали, 15 остались непройденными за ними в файлах с последовательным режимом.
  Причина у всех девяти — не код, а адрес:

  - шесть ждут живого канала (`wallet-live`, `main-screen`, `station-console`,
    `mobile-wallet`, `mobile-charge`, `mobile-transfer`): `/ws` проксирует
    nginx только на `poolwatt.com`, а на `127.0.0.1:3002` этого пути нет —
    запрос получает 307 от Next, и страница честно пишет «нет связи»;
  - `site-menu` просит `/downloads/poolwatt.apk`: его отдаёт nginx из
    `/var/www/poolwatt-downloads/`, на порту сборки там 404;
  - два `talerid-login` упираются в сам talerid.io: он отвечает 400 на
    `redirect_uri` вида `http://127.0.0.1:3002/...`, не зарегистрированный в
    клиенте.

  Проверять их надо иначе (через nginx или с проксированием `/ws` и
  `/downloads` на порт прогона), а не считать прогон красным. Чего делать
  нельзя — гонять их по боевому адресу: именно так в боевой базе и заводились
  живые фикстуры.

  `playwright.config.ts` переводит на `E2E_DATABASE_URL` ещё и
  `process.env.DATABASE_URL`: тесты зовут службы сайта (`mintToken`,
  `beginEnrolment`), а те ходят в базу общим клиентом `@/lib/prisma`. Без этой
  строки фикстура ложится в базу прогона, а её второй фактор — в боевую.

- **Сеанс браузера сверяется с базой на каждом запросе.** С 2026-12-16 колбэк
  `jwt` зовёт `refreshSessionToken` (`src/lib/account-state/`): учётка читается
  из базы, `tokenVersion` сверяется с тем, что в токене, роль и ник берутся
  свежими. Отказ — `null`, и Auth.js чистит куку сеанса. Поэтому блокировка
  (`scripts/block-account.ts`), смена пароля и смена роли
  (`scripts/grant-admin.ts`) действуют на следующем же запросе, а не через 30
  суток. Удалять строки `Session` бессмысленно: при стратегии `jwt` Auth.js в
  эту таблицу не пишет вовсе. Цена — один запрос в базу на каждый запрос,
  который зовёт `auth()`; решение владельца.

- **Playwright uses system Chrome, not bundled chromium.** Ubuntu
  26.04 ("resolute") is too new for Playwright 1.60.0's chromium
  binary matrix, so `npx playwright install chromium` fails on the
  server. We use system Google Chrome (`channel: "chrome"` in
  `playwright.config.ts`), installed via the official .deb. To run
  e2e: `ssh dv@77.221.159.163 'cd ~/poolwatt && npm run test:e2e'`.
  Tests need `poolwatt-web` (the Next.js app on :3000) to be online —
  `pm2 status` to verify before running. Once Playwright ships a
  ubuntu26 chromium build, drop `channel: "chrome"` to switch back
  to bundled chromium.

- **`npx vitest run` hits the live database unless you override it.** The
  integration tests write and delete rows (`src/lib/snapshot.test.ts`,
  `src/lib/talerid/resolve-user.test.ts`), and two things conspire to point
  them at production: the shell `claude` runs in already exports the
  production `DATABASE_URL`, and `vitest.config.ts` calls `loadEnv(mode, cwd,
  "")` — with an empty prefix vite copies all of `process.env` *over* the
  `.env*` values, so a clone without env files does not help. Always pass the
  throwaway database explicitly (shell env wins, which is exactly what we
  want here):

  ```bash
  cd ~/poolwatt
  DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' \
    | sed 's|/poolwatt?|/poolwatt_test?|')" npx vitest run
  ```

  The same shell also exports `NODE_ENV=production`, and vite copies it over
  too, so gates that refuse to open in production (`ibansOpen`) stay shut and
  two cases in `gates-flow.test.ts` / `exchange-flow.test.ts` fail for reasons
  that have nothing to do with the code. Pass `NODE_ENV=test` alongside the
  database:

  ```bash
  cd ~/poolwatt
  NODE_ENV=test DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local \
    | tr -d '"' | sed 's|/poolwatt?|/poolwatt_test?|')" npx vitest run
  ```

  `poolwatt_test` lives on the same local cluster, same role. Recreate it
  with `createdb poolwatt_test`, then `npx prisma migrate deploy` and
  `npx tsx scripts/seed.ts` under the same override — unseeded, the four
  `snapshot.test.ts` cases fail. Prisma's own dotenv never overrides an
  existing variable, so the override works for the CLI too.
  `scripts/seed.ts` deliberately does NOT load `.env.local` (unlike the
  admin scripts, see «Scripts with the database…»): without `DATABASE_URL`
  in the shell it fails instead of writing to the production database. The two
  `bot/__tests__/tts-bilingual.test.ts` cases call OpenAI for real and need a
  working `OPENAI_API_KEY`.

  **Потоковые тесты требуют `POOLWATT_TESTS_NETWORK=1`.** Без него Redis и
  MQTT получают мёртвые адреса (`127.0.0.1:1`), и 74 случая в 19 файлах
  (`charge-session-flow`, `gates-flow`, `commission-ledger`, `work-order-service`
  и остальные, кто публикует в шину §15) падают не по существу, а по таймауту
  в 5 секунд — `ioredis` молча пробует переподключиться. Проверено 2026-12-18:
  те же файлы с `POOLWATT_TESTS_NETWORK=1` проходят за секунду, весь прогон —
  253 файла, 3119 случаев, зелёный. Поэтому полный прогон на отдельной машине
  делается так:

  ```bash
  cd ~/poolwatt
  POOLWATT_TESTS_NETWORK=1 NODE_ENV=test \
    DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env.local | tr -d '"' \
    | sed 's|/poolwatt?|/poolwatt_test?|')" ./node_modules/.bin/vitest run
  ```

  The Playwright suite is different: it runs against the live `poolwatt-web`
  and the live database on purpose, and cleans up the rows it creates.

## Bot response mode

When responding via Telegram, **always send the answer as a voice/audio
message** in addition to the text reply. This applies to all inputs (text and
voice), not only voice-initiated conversations. The user interacts with Claude
through the Telegram bot and prefers audio delivery.

**Bilingual audio — always two files.** Every audio reply / status report
must be delivered as **two** MP3 files: one in Russian and one in Slovak.
The Russian file keeps the base name (e.g. `status-report.mp3`); the Slovak
sibling gets a `-sk` suffix (`status-report-sk.mp3`). For ad-hoc status
reports use `scripts/status-report-audio.ts` — it takes Russian text on
stdin or as a file path and produces **both** MP3s in one run (RU original
+ SK auto-translated via `translateToSlovak` in `bot/tts.ts`):

```bash
echo "Привет — это короткий отчёт." | \
  npx tsx scripts/status-report-audio.ts -
# → status-report.mp3 + status-report-sk.mp3
```

Telegram bot replies already emit two voice messages per reply (RU then SK)
in `bot/index.ts` — wired via `synthesizeVoice()` + `translateToSlovak()`.
Slovak TTS quirk for `gpt-4o-mini-tts`: spell `@` as `zavináč` and `.` as
`bodka` inside email addresses and dotted identifiers (e.g. `Auth.js` →
`Auth bodka js`), otherwise the model reads them in Latin pronunciation.
The translation prompt in `translateToSlovak` already enforces this.

## Design specs

When writing design specs, send the full text as a message in the conversation
(not just commit to a file). The user reads specs inline, not by opening files.

## Roadmap

See [README.md](README.md#roadmap). Currently in Phase 1 (scaffold + landing
+ bot stub). Phase 2 adds real Prisma migrations, the grid worker, and
Auth.js wiring.

## Telegram file uploads → `inbox/`

Documents sent to `@poolwattbot` are saved by the `message:document` handler
in `bot/index.ts` to `~/poolwatt/inbox/` (gitignored). The bot **does not**
run Claude on upload — a multi-file send arrives as several separate Telegram
messages, and auto-prompting per file would trip `runner.isActive` and drop
everything after the first. The user uploads, then says what to do in a text
message; look in `inbox/` at that point.

Before this handler existed, uploads were silently discarded: grammy had no
`message:document` route, so Telegram delivered the file and nothing consumed
it. If a user ever says "посмотри файл, который я отправил" and `inbox/` is
empty, check that this handler is still registered.
