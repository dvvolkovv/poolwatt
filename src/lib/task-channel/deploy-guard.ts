// Сторож выкладки — раздел 6 дополнения (ред. 6) от 2026-12-16.
//
// Задание может принести верный патч, сойтись деревом со сборкой и всё равно не
// пойти на сайт. Причина простая: есть файлы, правку которых нельзя выкладывать
// автоматически ни при каком праве, потому что ими задание чинило бы ту самую
// проверку, которая его сдерживает.
//
// Два списка. Первый — всегда вручную, даже с owner-yes: свой канал, бота,
// скрипты, сборочные настройки и окружение. Второй — вручную, пока в шапке не
// названо нужное слово: зависимости, миграции, вход и роли.

import type { TaskGrants } from "./grants";

/** Почему выкладка не идёт сама. Пусто — идёт. */
export type ManualReason = { path: string; why: string };

/**
 * Файлы самого канала. Это и есть «свой канал ты через задание не правишь»:
 * задание, которое меняет проверку подписи или список запретов, следующим
 * заданием не сдерживается ничем.
 */
export const CHANNEL_PATHS = [
  "src/lib/task-channel/",
  "bot/task-channel.ts",
  "docs/superpowers/plans/2026-12-16-trientes-task-channel.md",
];

/** Всегда вручную — список раздела 6 дословно. */
const ALWAYS: Array<[RegExp, string]> = [
  [/^bot\//, "bot/ — бота задание не правит"],
  [/^ecosystem\.config\.js$/, "ecosystem.config.js — описание процессов"],
  [/^scripts\//, "scripts/ — служебные скрипты"],
  [/^\.github\//, ".github/ — конвейер"],
  [/^\.npmrc$/, ".npmrc — настройки установки"],
  [/^\.yarnrc/, ".yarnrc* — настройки установки"],
  [/^\.nvmrc$/, ".nvmrc — версия Node"],
  [/^\.node-version$/, ".node-version — версия Node"],
  [/(^|\/)\.env($|\.)/, ".env* — окружение и секреты"],
];

/** Вручную, пока право не названо словом в подписанной шапке. */
const BY_GRANT: Array<[RegExp, keyof TaskGrants, string]> = [
  [/^package(-lock)?\.json$/, "dependencies", "package.json — нужно слово «зависимости»"],
  [/^prisma\//, "migrations", "prisma/ — нужно слово «миграции»"],
  [/^middleware\.ts$/, "authAndRoles", "middleware — нужно «вход и роли»"],
  [/^src\/middleware\.ts$/, "authAndRoles", "middleware — нужно «вход и роли»"],
  [/^src\/lib\/auth\.ts$/, "authAndRoles", "src/lib/auth.ts — нужно «вход и роли»"],
  [/^src\/lib\/account-state\//, "authAndRoles", "account-state — нужно «вход и роли»"],
  [/^src\/lib\/authz\//, "authAndRoles", "проверки ролей — нужно «вход и роли»"],
  [/^src\/lib\/roles?\//, "authAndRoles", "проверки ролей — нужно «вход и роли»"],
];

/**
 * Что в этом патче нельзя выложить само.
 *
 * Пути — от корня репозитория, как их печатает `git diff --name-only`. Пустой
 * ответ значит «выкладка идёт»; непустой — needs-manual, и каждая строка
 * объясняет человеку, почему.
 */
export function needsManualFor(files: string[], grants: TaskGrants): ManualReason[] {
  const reasons: ManualReason[] = [];
  for (const raw of files) {
    const path = raw.replace(/^\.\//, "");

    if (CHANNEL_PATHS.some((p) => path === p || path.startsWith(p))) {
      reasons.push({ path, why: "файл канала — свой канал задание не правит" });
      continue;
    }

    const always = ALWAYS.find(([re]) => re.test(path));
    if (always) {
      reasons.push({ path, why: always[1] });
      continue;
    }

    const byGrant = BY_GRANT.find(([re]) => re.test(path));
    if (byGrant && !grants[byGrant[1]]) {
      reasons.push({ path, why: byGrant[2] });
    }
  }
  return reasons;
}

/** Нужен ли `prisma migrate deploy` после `am` — и его делает dv, не задание. */
export function migrationsTouched(files: string[]): boolean {
  return files.some((f) => f.replace(/^\.\//, "").startsWith("prisma/migrations/"));
}
