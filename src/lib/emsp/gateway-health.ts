// Здоровье шлюза eMSP — задача 1.2.6 бэклога этапа 1 и раздел «Мониторинг»
// документа архитектуры.
//
// **Второго хранилища метрик здесь нет и не будет.** Источник правды один —
// журнал обмена `HubMessage`: транспорт пишет в него до отправки и после
// ответа, включая отказ и разорванное соединение. Отдельная система наблюдения
// сама становится тем, за чем надо наблюдать, и расходится с журналом в первый
// же сбой.
//
// Три решения, которые держит этот файл:
//
//   * **доля неудач считается по ответам (`IN`), а не по отправленному.** У
//     каждой отправки ровно одна строка ответа — удачная или нет; счёт по обеим
//     строкам дал бы вдвое большее число обменов и вдвое меньшую долю неудач;
//   * **пустой час — не успех.** Исходов три, а не два: `ok`, `attention` и
//     `idle`. Час без единого обмена нельзя назвать стопроцентной доступностью;
//     ровно так же честно отвечает проба доступности на пустом журнале;
//   * **у команд два разных числа.** «Ответа не было вовсе» — это процесс,
//     умерший посреди вызова, наша поломка. «Ответ — отказ» — поломка хаба, а
//     команду транспорт не повторяет ни разу (повтор `AuthorizeRemoteStart`
//     начинает вторую зарядку, и платит за неё водитель). Одно число на двоих
//     не сказало бы, к кому идти.

import type { Prisma, PrismaClient } from "@prisma/client";

import { hubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import {
  readStuckSessions,
  readSyncFreshness,
  staleSummary,
  type StaleSummary,
  type StuckSessions,
  type SyncFreshness,
} from "./hub-sync-health";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

const HOUR = 3_600_000;

/** Порог ТЗ: доступность не ниже 99,5 % в месяц. Тот же, что у пробы. */
export const AVAILABILITY_FLOOR = 0.995;

/** Окно, за которое считается доля неудач. ТЗ просит «за час». */
export const FAILURE_WINDOW_MS = HOUR;

/** Сколько обменов модуля `Commands` показывать на странице. */
export const COMMANDS_SHOWN = 20;

/** Окно разбора команд: сутки — дольше любого разумного ожидания ответа. */
export const COMMAND_WINDOW_MS = 24 * HOUR;

/** Строка ответа хаба в том виде, в каком её читает мера доступности. */
export type AnswerRow = {
  module: string;
  direction: string;
  ok: boolean;
  receivedAt: Date;
};

export type ModuleFailures = {
  module: string;
  total: number;
  failed: number;
  share: number;
};

export type FailureSummary = {
  /** `idle` — обменов за окно не было вовсе; доли у такого часа нет. */
  state: "idle" | "ok" | "attention";
  total: number;
  failed: number;
  /** `null` при тишине: ноль соврал бы про стопроцентную доступность. */
  share: number | null;
  modules: ModuleFailures[];
};

/** Доля неудач за окно, по модулям. Худший модуль — первым. */
export function failureByModule(
  rows: readonly AnswerRow[],
  now: Date,
  windowMs: number = FAILURE_WINDOW_MS,
): FailureSummary {
  const since = now.getTime() - windowMs;
  const answers = rows.filter(
    (row) => row.direction === "IN" && row.receivedAt.getTime() >= since,
  );

  if (answers.length === 0) {
    return { state: "idle", total: 0, failed: 0, share: null, modules: [] };
  }

  const byModule = new Map<string, { total: number; failed: number }>();
  for (const row of answers) {
    const cell = byModule.get(row.module) ?? { total: 0, failed: 0 };
    cell.total += 1;
    if (!row.ok) cell.failed += 1;
    byModule.set(row.module, cell);
  }

  const modules = [...byModule]
    .map(([module, cell]) => ({
      module,
      total: cell.total,
      failed: cell.failed,
      share: cell.failed / cell.total,
    }))
    // Худший первым, при равной доле — тот, где обменов больше: там дороже.
    .sort((a, b) => b.share - a.share || b.total - a.total || a.module.localeCompare(b.module));

  const failed = answers.filter((row) => !row.ok).length;
  const share = failed / answers.length;

  return {
    state: share > 1 - AVAILABILITY_FLOOR ? "attention" : "ok",
    total: answers.length,
    failed,
    share,
    modules,
  };
}

/** Отправленная команда — строка `OUT` модуля `Commands`. */
export type CommandSent = {
  correlationId: string | null;
  action: string;
  receivedAt: Date;
};

/** Ответ на команду — строка `IN` того же модуля. */
export type CommandAnswer = CommandSent & {
  ok: boolean;
  error: string | null;
};

export type CommandOutcomes = {
  /** Строка отправки есть, строки ответа нет: исход неизвестен. */
  unanswered: CommandSent[];
  /** Ответ пришёл и он — отказ. Команда не повторяется, разбирает человек. */
  refused: CommandAnswer[];
};

/**
 * Команды, у которых исход неизвестен. Свежие первыми: разбирают последнее.
 *
 * Отправка без `correlationId` попадает в «без ответа» всегда — связать её с
 * ответом не по чему, и молча считать её удачной значит потерять зарядку,
 * которой никто не управляет.
 */
export function commandOutcomes(
  sent: readonly CommandSent[],
  answers: readonly CommandAnswer[],
): CommandOutcomes {
  const answered = new Set(
    answers.filter((row) => row.correlationId).map((row) => row.correlationId as string),
  );

  const newestFirst = <T extends { receivedAt: Date }>(a: T, b: T) =>
    b.receivedAt.getTime() - a.receivedAt.getTime();

  return {
    unanswered: sent
      .filter((row) => !row.correlationId || !answered.has(row.correlationId))
      .sort(newestFirst),
    refused: answers.filter((row) => !row.ok).sort(newestFirst),
  };
}

export type GatewayHealth = {
  hubId: string;
  gateOpen: boolean;
  now: Date;
  failures: FailureSummary;
  freshness: SyncFreshness[];
  stale: StaleSummary;
  stuck: StuckSessions;
  commands: CommandOutcomes;
};

/** Всё здоровье шлюза одним объектом — по журналу и строкам сеансов. */
export async function readGatewayHealth(
  hubId: string,
  now: Date,
  db: Db = prisma,
  env: Env = process.env,
): Promise<GatewayHealth> {
  const [answers, freshness, stuck, sentCommands, answeredCommands] = await Promise.all([
    db.hubMessage.findMany({
      where: { hubId, receivedAt: { gte: new Date(now.getTime() - FAILURE_WINDOW_MS) } },
      select: { module: true, direction: true, ok: true, receivedAt: true },
    }),
    readSyncFreshness(hubId, now, db),
    readStuckSessions(hubId, now, db),
    db.hubMessage.findMany({
      where: {
        hubId,
        module: "Commands",
        direction: "OUT",
        receivedAt: { gte: new Date(now.getTime() - COMMAND_WINDOW_MS) },
      },
      orderBy: { receivedAt: "desc" },
      select: { correlationId: true, action: true, receivedAt: true },
    }),
    db.hubMessage.findMany({
      where: {
        hubId,
        module: "Commands",
        direction: "IN",
        receivedAt: { gte: new Date(now.getTime() - COMMAND_WINDOW_MS) },
      },
      orderBy: { receivedAt: "desc" },
      select: { correlationId: true, action: true, receivedAt: true, ok: true, error: true },
    }),
  ]);

  return {
    hubId,
    gateOpen: hubRoamingOpen(env),
    now,
    failures: failureByModule(answers, now),
    freshness,
    stale: staleSummary(freshness),
    stuck,
    commands: commandOutcomes(sentCommands, answeredCommands),
  };
}

/**
 * Слова строки состояния. Правило «о чём говорить» одно, а язык — разный:
 * скрипты и лог читают по-русски, диспетчерская — на языке оператора, и
 * страница подставляет сюда свои строки интерфейса. Второй такой функции быть
 * не должно: разойдись они, страница и лог рассказывали бы о разном.
 */
export type HealthWords = {
  gateClosed: string;
  idle: string;
  failures: (share: string, worst: string | null) => string;
  stale: (list: string) => string;
  never: (list: string) => string;
  stuckDay: (count: number) => string;
  stuckTwoDays: (count: number) => string;
  unanswered: (count: number) => string;
  refused: (count: number) => string;
  ok: string;
};

/** Слова по умолчанию — для лога воркера и для скриптов команды. */
export const RU_HEALTH_WORDS: HealthWords = {
  gateClosed: "гейт роуминга закрыт — обменов с хабом нет по замыслу",
  idle: "обменов за час не было",
  failures: (share, worst) =>
    `неудач за час ${share} %` + (worst ? `, хуже всего ${worst}` : ""),
  stale: (list) => `устарели: ${list}`,
  never: (list) => `не было ни разу: ${list}`,
  stuckDay: (count) => `сеансов без итога дольше 24 ч: ${count}`,
  stuckTwoDays: (count) => `сеансов без итога дольше 48 ч: ${count}`,
  unanswered: (count) => `команд без ответа: ${count}`,
  refused: (count) => `команд с отказом: ${count}`,
  ok: "шлюз в порядке",
};

/** Одна строка словами — для диспетчерской, для лога и для скриптов. */
export function healthLine(health: GatewayHealth, words: HealthWords = RU_HEALTH_WORDS): string {
  if (!health.gateOpen) return words.gateClosed;

  const parts: string[] = [];

  if (health.failures.state === "idle") {
    parts.push(words.idle);
  } else if (health.failures.state === "attention") {
    const worst = health.failures.modules[0];
    parts.push(
      words.failures(((health.failures.share ?? 0) * 100).toFixed(1), worst?.module ?? null),
    );
  }

  if (health.stale.stale.length > 0) parts.push(words.stale(health.stale.stale.join(", ")));
  if (health.stale.never.length > 0) parts.push(words.never(health.stale.never.join(", ")));

  if (health.stuck.overTwoDays > 0) {
    parts.push(words.stuckTwoDays(health.stuck.overTwoDays));
  } else if (health.stuck.overDay > 0) {
    parts.push(words.stuckDay(health.stuck.overDay));
  }

  if (health.commands.unanswered.length > 0) {
    parts.push(words.unanswered(health.commands.unanswered.length));
  }
  if (health.commands.refused.length > 0) {
    parts.push(words.refused(health.commands.refused.length));
  }

  return parts.length === 0 ? words.ok : parts.join("; ");
}
