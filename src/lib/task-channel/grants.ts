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
 * Права из подписанной шапки.
 *
 * `owner-yes: —` — узкий набор, и никакие слова в теле задания его не
 * расширяют: сюда вообще не передаётся тело.
 */
export function grantsOf(header: TaskHeader): TaskGrants {
  if (!header.ownerYes) return { ...NO_GRANTS };
  const grants: TaskGrants = { ...NO_GRANTS, words: header.ownerYes };
  for (const [key, re] of WORDS) {
    if (re.test(header.ownerYes)) grants[key] = true;
  }
  return grants;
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
    "Edit(~/.ssh/**)",
    "Write(~/.ssh/**)",
    "Edit(~/.config/poolwatt-channel/**)",
    "Write(~/.config/poolwatt-channel/**)",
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
  ].join(" ");
}
