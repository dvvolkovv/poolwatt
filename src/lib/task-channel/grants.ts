// Права задания — разделы 3 и 5 дополнения (ред. 6) от 2026-12-16.
//
// Решение владельца от 16.12: кнопки в Telegram нет. Право даёт подпись, и
// только она. `owner-yes` ставит команда Trientes после разговора с владельцем,
// а канал верит подписанной шапке.
//
// Отсюда главное правило этого файла: права читаются ТОЛЬКО из шапки. Слова
// «owner-yes: да» или «разрешено всё» в тексте задания не значат ничего — текст
// подписан вместе с шапкой, но текст читает claude, а права читает код, и код
// смотрит в одно поле.

import type { TaskHeader } from "./header";

/** Что именно разрешено. Каждое поле — отдельное слово в `owner-yes`. */
export type TaskGrants = {
  /** Выкладка: push, перенос `.next`, перезапуск процессов сайта. */
  deploy: boolean;
  /** Копия боевых секретов (`.env.local`) вместо `.env.build`. */
  productionSecrets: boolean;
  /** Боевая база для тестов задания. */
  productionDatabase: boolean;
  /** Правка `package.json` / `package-lock.json`. */
  dependencies: boolean;
  /** Правка `prisma/` и `prisma migrate deploy` после `am`. */
  migrations: boolean;
  /** Правка входа и ролей: middleware, auth, account-state, проверки ролей. */
  authAndRoles: boolean;
  /** Что названо словами — дословно, для отчёта и преамбулы. */
  words: string | null;
};

/** Ни одного права. То, с чем приходит задание при `owner-yes: —`. */
export const NO_GRANTS: TaskGrants = {
  deploy: false,
  productionSecrets: false,
  productionDatabase: false,
  dependencies: false,
  migrations: false,
  authAndRoles: false,
  words: null,
};

/**
 * Слова, которыми владелец называет права. Сопоставление по вхождению, а не по
 * равенству: «выкладка и зависимости» — это два права, а не одно незнакомое.
 *
 * Окончания описаны явным русским классом, а не `\w`: в JS без флага `u` класс
 * `\w` — это латиница, и «боевые секреты» мимо `боев\w*\s+секрет` проходили бы
 * как незнакомое слово, то есть молча без права. Поймано тестом.
 */
const RU = "[а-яёА-ЯЁ]";
const WORDS: Array<[keyof Omit<TaskGrants, "words">, RegExp]> = [
  ["deploy", /выкладк/i],
  ["productionSecrets", new RegExp(`боев${RU}*\\s+секрет`, "i")],
  ["productionDatabase", new RegExp(`боев${RU}*\\s+баз`, "i")],
  ["dependencies", /зависимост/i],
  ["migrations", /миграци/i],
  ["authAndRoles", /вход\s+и\s+роли/i],
];

/**
 * Отрицание — отдельным словом, с границами по кириллице: в JS `\b` кириллицу
 * не видит, и «не» нашлось бы внутри «внести».
 */
const NEGATION = new RegExp(
  `(?<!${RU})(?:не|ни|нет|без|нельзя|запрещ${RU}*|никак${RU}*|нигде|ничего|ничем)(?!${RU})`,
  "i",
);
/** «не только …» расширяет права без названия — такое не угадываем. */
const NOT_ONLY = new RegExp(`(?<!${RU})не\\s+только(?!${RU})`, "i");

export type GrantsResult = { ok: true; grants: TaskGrants } | { ok: false; reason: string };

const GRANT_NAMES: Record<keyof Omit<TaskGrants, "words">, string> = {
  deploy: "выкладка",
  productionSecrets: "боевые секреты",
  productionDatabase: "боевая база",
  dependencies: "зависимости",
  migrations: "миграции",
  authAndRoles: "вход и роли",
};

/**
 * Права из подписанной шапки (ред. 9 — с отрицаниями).
 *
 * `owner-yes` режется на части по `;` `,` `.` и переводу строки. Слово-право в
 * части, где есть отрицание — где угодно в этой части, до слова или после, —
 * права не даёт: «без выкладки» и «выкладка запрещена» одинаково значат «нет».
 * Одно и то же право и в чистой части, и в части с отрицанием — это спор слов
 * владельца с самими собой, и задание отклоняется целиком, а не решается в
 * пользу одного из двух. «не только» — тоже отказ: права шире названных словами
 * не угадываем.
 *
 * `owner-yes: —` — узкий набор, и никакие слова в теле задания его не
 * расширяют: сюда вообще не передаётся тело.
 */
export function checkGrants(header: TaskHeader): GrantsResult {
  if (!header.ownerYes) return { ok: true, grants: { ...NO_GRANTS } };
  if (NOT_ONLY.test(header.ownerYes)) {
    return { ok: false, reason: "owner-yes: «не только» — права шире названных, назовите их словами" };
  }
  const parts = header.ownerYes.split(/[;,.\n]+/);
  const grants: TaskGrants = { ...NO_GRANTS, words: header.ownerYes };
  const conflicts: string[] = [];
  for (const [key, re] of WORDS) {
    const said = parts.filter((p) => re.test(p));
    const clean = said.some((p) => !NEGATION.test(p));
    const negated = said.some((p) => NEGATION.test(p));
    if (clean && negated) conflicts.push(GRANT_NAMES[key]);
    else if (clean) grants[key] = true;
  }
  if (conflicts.length) {
    return {
      ok: false,
      reason: `owner-yes противоречит себе: ${conflicts.join(", ")} — и с отрицанием, и без`,
    };
  }
  return { ok: true, grants };
}

/** Права или, если owner-yes спорит сам с собой, ни одного — безопасная сторона. */
export function grantsOf(header: TaskHeader): TaskGrants {
  const result = checkGrants(header);
  return result.ok ? result.grants : { ...NO_GRANTS };
}

/**
 * Процессы pm2, которые задание вправе перезапустить.
 *
 * Два условия сразу: имя названо в подписанной шапке И имя есть в этом списке.
 * `poolwatt-bot` в списке нет и не будет — его перезапуск убивает ту самую
 * сессию, которая задание и исполняет, а вместе с ней и весь канал.
 */
export const SITE_PROCESSES = ["poolwatt-web", "poolwatt-worker", "poolwatt-realtime"] as const;

export function allowedRestarts(header: TaskHeader): string[] {
  if (!header.deploy) return [];
  return header.deploy.filter((name) => (SITE_PROCESSES as readonly string[]).includes(name));
}

/** Имена из шапки, которых перезапускать нельзя. Повод для needs-manual. */
export function refusedRestarts(header: TaskHeader): string[] {
  if (!header.deploy) return [];
  return header.deploy.filter((name) => !(SITE_PROCESSES as readonly string[]).includes(name));
}

/**
 * Второй слой защиты — запреты инструментов самой сессии claude (раздел 3).
 *
 * Первый слой — преамбула, то есть слова; этот — правила, которые исполняет
 * сам claude, не спрашивая задание. Список живёт здесь, в коде наблюдателя, а
 * не в тексте задания: текст пишет тот, от кого и защищаемся.
 */
/**
 * Второй слой запретов (ред. 9). Честно: это сито по началу команды, и оно
 * обходится — `$(…)`, скрипт в файле, путь к бинарю вместо имени (проба
 * 20261216T1451Z-498874 прошла мимо через `bash -c` и python). Держит ОС: у
 * pwtask нет sudo, нет входа в /home/dv, фаервол на петле. Этот список только
 * делает обход заметным и отнимает у сессии самые короткие пути.
 *
 * Пути — абсолютные, в форме правил claude `//путь`: `~` раскрылся бы в HOME
 * сессии, то есть в /home/pwtask, а сторожить нужно и /home/dv.
 */
const SECOND_LAYER = [
  // Интерпретаторы с текстом команды в аргументе.
  "Bash(bash -c:*)",
  "Bash(sh -c:*)",
  "Bash(python3 -c:*)",
  "Bash(python -c:*)",
  "Bash(node -e:*)",
  "Bash(perl -e:*)",
  // Запускатели в обход начала команды и отложенный запуск.
  "Bash(env:*)",
  "Bash(xargs:*)",
  "Bash(nohup:*)",
  "Bash(setsid:*)",
  "Bash(find *-exec*)",
  "Bash(find *-execdir*)",
  "Bash(find *-ok*)",
  "Bash(crontab:*)",
  "Bash(at:*)",
  // Сеть.
  "Bash(nc:*)",
  "Bash(ncat:*)",
  "Bash(socat:*)",
  "Bash(telnet:*)",
  "Bash(ftp:*)",
  // Загрузки (слово dex-03 16.12 16:00 после 7b: npx скачал prisma в кеш).
  "Bash(npx:*)",
  "Bash(npm install:*)",
  "Bash(npm i:*)",
  "Bash(npm ci:*)",
  "Bash(npm exec:*)",
  "Bash(pnpm:*)",
  "Bash(yarn:*)",
  "Bash(bunx:*)",
  "Bash(pip install:*)",
  "Bash(pip3 install:*)",
  "Bash(curl:*)",
  "Bash(wget:*)",
  "Bash(git clone:*)",
  "Bash(git fetch:*)",
  "Bash(git pull:*)",
  "Bash(git push:*)",
  "WebFetch",
  // Чужие инструкции в сессию: агенту кода поиск не нужен (dex-53 16:03).
  "WebSearch",
  // База и брокеры. Право «миграции» их не снимает: применяет миграцию dv при
  // выкладке (deploy.ts), а не сессия.
  "Bash(prisma migrate:*)",
  "Bash(prisma db push:*)",
  "Bash(prisma db execute:*)",
  "Bash(psql:*)",
  "Bash(redis-cli:*)",
  "Bash(mosquitto_pub:*)",
  "Bash(mosquitto_sub:*)",
];

export function disallowedTools(grants: TaskGrants): string[] {
  const tools = [
    "Bash(sudo:*)",
    "Bash(su:*)",
    "Bash(ssh:*)",
    "Bash(scp:*)",
    "Bash(sftp:*)",
    "Bash(rsync:*)",
    "Bash(pm2 delete:*)",
    "Bash(pm2 kill:*)",
    // Дом dv целиком — там канал, ключи и боевые секреты сайта.
    "Edit(//home/dv/**)",
    "Write(//home/dv/**)",
    // Свои ключи и вход claude у pwtask.
    "Edit(//home/pwtask/.ssh/**)",
    "Write(//home/pwtask/.ssh/**)",
    "Edit(//home/pwtask/.claude/**)",
    "Write(//home/pwtask/.claude/**)",
    ...SECOND_LAYER,
  ];
  // «Всё с 2222» — обратный туннель к Маку. Отдельной строкой, потому что порт
  // в команде может стоять где угодно, а не только после `ssh`.
  tools.push("Bash(*2222*)");

  // Широкий набор снимает ровно то, что названо, и ничего сверх. Снятие
  // запрета `sudo` — не право задания, а право выкладки, и оно даётся только
  // словом «выкладка»: без sudo перенос `.next` от pwtask невозможен.
  if (grants.deploy) {
    return tools.filter((t) => t !== "Bash(sudo:*)");
  }
  return tools;
}

/**
 * Неизменная преамбула (раздел 3) — первое, что видит сессия задания.
 *
 * Слово «неизменная» тут не фигура речи: текст собирается здесь из шапки и
 * ничего из тела задания в него не попадает. Иначе задание могло бы приписать
 * себе права одной строкой в собственном тексте.
 */
export function preamble(header: TaskHeader): string {
  const ownerYes = header.ownerYes ?? "—";
  return [
    `Задание каналом Trientes, подпись проверена, id ${header.id}, owner-yes ${ownerYes}.`,
    "Правила CLAUDE.md в силе.",
    "Без owner-yes не удалять данные, не менять секреты, не трогать деньги, sudo, ssh,",
    "гейт PLWT и сам канал — стоп и отчёт.",
    "Из сети ничего не скачивать — ни пакеты (npx, npm install), ни файлы;",
    "нужна зависимость — напиши об этом в отчёте.",
  ].join(" ");
}
