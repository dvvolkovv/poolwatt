/**
 * Таблица наценок — хранилище решения владельца от 2026-12-19 и то, чем правят
 * её экономисты.
 *
 * Два правила службы.
 *
 * **Правило с теми же условиями переиздаётся, а не правится.** Новая версия
 * закрывает прежнюю датой, обе остаются: наценка — часть цены, которую
 * водитель видел, когда соглашался, и задним числом она не меняется. «Те же
 * условия» — это та же пятёрка: страна, зона, сеть, род станции и вилка цены;
 * правило «Чехия» прежнее правило «Словакия» не трогает.
 *
 * **Проверки стоят до записи.** Перевёрнутая вилка цены («от 0,50 до 0,20») не
 * отбирает ничего и молча не работала бы; неизвестный род станции не совпадёт
 * ни с одним сеансом. Такие правила экономист заводит по опечатке, и узнать об
 * этом он должен на форме, а не через месяц по недосчитанной выручке.
 */

import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/exchange/audit";
import { num } from "@/lib/exchange/decimal";

import type { MarkupRuleRow } from "./markup-rule";

type Db = typeof prisma;
type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];

/** Правило не принято: причина пишется экономисту словами. */
export class MarkupRuleRejectedError extends Error {}

/** Роды станций, какие знает каталог: иной не совпадёт ни с одним сеансом. */
export const STATION_KINDS = ["AC_1_PHASE", "AC_3_PHASE", "DC"] as const;

export type MarkupRuleInput = {
  name: string;
  countryCode?: string | null;
  zoneCode?: string | null;
  operatorKey?: string | null;
  stationKind?: string | null;
  cpoPriceFrom?: number | null;
  cpoPriceTo?: number | null;
  percent?: number;
  perKwh?: number;
  perSession?: number;
  priority?: number;
  authoredBy: string;
  note?: string | null;
};

export type MarkupRuleView = MarkupRuleRow & {
  activeTo: Date | null;
  authoredBy: string;
  note: string | null;
};

const toView = (row: {
  id: string;
  name: string;
  countryCode: string | null;
  zoneCode: string | null;
  operatorKey: string | null;
  stationKind: string | null;
  cpoPriceFrom: unknown;
  cpoPriceTo: unknown;
  percent: unknown;
  perKwh: unknown;
  perSession: unknown;
  priority: number;
  activeFrom: Date;
  activeTo: Date | null;
  authoredBy: string;
  note: string | null;
}): MarkupRuleView => ({
  id: row.id,
  name: row.name,
  countryCode: row.countryCode,
  zoneCode: row.zoneCode,
  operatorKey: row.operatorKey,
  stationKind: row.stationKind,
  cpoPriceFrom: row.cpoPriceFrom === null ? null : num(row.cpoPriceFrom as never),
  cpoPriceTo: row.cpoPriceTo === null ? null : num(row.cpoPriceTo as never),
  percent: num(row.percent as never),
  perKwh: num(row.perKwh as never),
  perSession: num(row.perSession as never),
  priority: row.priority,
  activeFrom: row.activeFrom,
  activeTo: row.activeTo,
  authoredBy: row.authoredBy,
  note: row.note,
});

function check(input: MarkupRuleInput) {
  const name = input.name.trim();
  if (!name) throw new MarkupRuleRejectedError("У правила нет имени");

  const percent = input.percent ?? 0;
  const perKwh = input.perKwh ?? 0;
  const perSession = input.perSession ?? 0;
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new MarkupRuleRejectedError(`Доля бывает от 0 до 100 %: ${percent}`);
  }
  for (const [label, value] of [
    ["надбавка за кВт·ч", perKwh],
    ["надбавка за сеанс", perSession],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new MarkupRuleRejectedError(`Отрицательная ${label}: ${value}`);
    }
  }
  if (percent === 0 && perKwh === 0 && perSession === 0) {
    // Ноль — тоже цена, но заводить правило «наценки нет» надо нарочно, а не
    // забыв заполнить форму: пустые поля дают ровно такой же ноль.
    throw new MarkupRuleRejectedError(
      "В правиле не заполнено ни одно слагаемое наценки. Нулевая наценка задаётся долей 0 с примечанием, почему так",
    );
  }

  const from = input.cpoPriceFrom ?? null;
  const to = input.cpoPriceTo ?? null;
  if (from !== null && (!Number.isFinite(from) || from < 0)) {
    throw new MarkupRuleRejectedError(`Нижняя граница цены неверна: ${from}`);
  }
  if (to !== null && (!Number.isFinite(to) || to <= 0)) {
    throw new MarkupRuleRejectedError(`Верхняя граница цены неверна: ${to}`);
  }
  if (from !== null && to !== null && from >= to) {
    throw new MarkupRuleRejectedError(
      `Вилка цены перевёрнута: от ${from} до ${to} не выполнится никогда`,
    );
  }

  const kind = input.stationKind ?? null;
  if (kind !== null && !(STATION_KINDS as readonly string[]).includes(kind)) {
    throw new MarkupRuleRejectedError(`Неизвестный род станции: ${kind}`);
  }

  if (!input.authoredBy) throw new MarkupRuleRejectedError("Не назван автор правила");

  return { name, percent, perKwh, perSession, from, to, kind };
}

/** Издать правило. Прежнее с теми же условиями закрывается этой же датой. */
export async function publishRule(
  input: MarkupRuleInput,
  db: Db = prisma,
  record?: (tx: Tx, rule: { id: string }) => Promise<void>,
) {
  const value = check(input);

  return db.$transaction(async (tx) => {
    const at = new Date();
    const conditions = {
      countryCode: input.countryCode ?? null,
      zoneCode: input.zoneCode ?? null,
      operatorKey: input.operatorKey ?? null,
      stationKind: value.kind,
      cpoPriceFrom: value.from,
      cpoPriceTo: value.to,
    };

    await tx.markupRule.updateMany({
      where: { ...conditions, activeTo: null },
      data: { activeTo: at },
    });

    const rule = await tx.markupRule.create({
      data: {
        name: value.name,
        ...conditions,
        percent: value.percent,
        perKwh: value.perKwh,
        perSession: value.perSession,
        priority: input.priority ?? 0,
        activeFrom: at,
        authoredBy: input.authoredBy,
        note: input.note ?? null,
      },
    });

    await writeAudit(tx, {
      actor: input.authoredBy,
      entity: "MarkupRule",
      entityId: rule.id,
      action: "markup.rule.published",
      after: { name: rule.name, ...conditions, percent: value.percent, perKwh: value.perKwh },
    });

    if (record) await record(tx, rule);
    return rule;
  });
}

/** Снять правило с действия, ничего не заводя взамен. */
export async function retireRule(
  id: string,
  authoredBy: string,
  db: Db = prisma,
  record?: (tx: Tx, rule: { id: string }) => Promise<void>,
) {
  return db.$transaction(async (tx) => {
    const rule = await tx.markupRule.findUnique({ where: { id } });
    if (!rule) throw new MarkupRuleRejectedError("Такого правила нет");
    if (rule.activeTo) throw new MarkupRuleRejectedError("Это правило уже снято");

    const closed = await tx.markupRule.update({
      where: { id },
      data: { activeTo: new Date() },
    });

    await writeAudit(tx, {
      actor: authoredBy,
      entity: "MarkupRule",
      entityId: id,
      action: "markup.rule.retired",
      before: { name: rule.name, percent: num(rule.percent) },
    });

    if (record) await record(tx, closed);
    return closed;
  });
}

/** Правила, действующие в этот момент. */
export async function readActiveRules(
  at: Date = new Date(),
  db: Db = prisma,
): Promise<MarkupRuleView[]> {
  const rows = await db.markupRule.findMany({
    where: {
      activeFrom: { lte: at },
      OR: [{ activeTo: null }, { activeTo: { gt: at } }],
    },
    orderBy: [{ priority: "desc" }, { activeFrom: "desc" }],
  });
  return rows.map(toView);
}

/** Все версии, новыми первыми: по ним видно, что и когда считали. */
export async function readRuleHistory(take = 100, db: Db = prisma): Promise<MarkupRuleView[]> {
  const rows = await db.markupRule.findMany({
    orderBy: [{ activeFrom: "desc" }, { id: "desc" }],
    take,
  });
  return rows.map(toView);
}
