// Возраст последней удачной выгрузки — вторая половина задачи 1.1.9
// («…и возраст последней удачной выгрузки в мониторинге»).
//
// **Второго хранилища для этого не заводится.** Транспорт пишет в `HubMessage`
// до отправки и после ответа, поэтому «когда последний раз `pullEvseData`
// прошла удачно» — это запрос к журналу обмена, а не ещё одна таблица, которую
// надо держать в согласии с первой. Так и написано в разделе «Мониторинг»
// документа архитектуры: источник правды один.
//
// Почему у состояний точек срок свой: ТЗ просит полную выгрузку станций и цен
// раз в сутки, а состояния — каждые пять минут. Один порог на всех означал бы,
// что сутками не обновлявшаяся доступность считается свежей.

import type { Prisma, PrismaClient } from "@prisma/client";

import { prisma } from "@/lib/prisma";

type Db = PrismaClient | Prisma.TransactionClient;

const HOUR = 3_600_000;
const MINUTE = 60_000;

export type SyncAction =
  | "pullEvseData"
  | "pullEvseStatus"
  | "pullPricingProductData"
  | "pullEvsePricing";

/** За чем смотрим и с каким сроком годности. */
export const SYNC_WATCH: readonly { action: SyncAction; maxAgeMs: number; what: string }[] = [
  { action: "pullEvseData", maxAgeMs: 24 * HOUR, what: "станции" },
  // Три пропущенных прогона подряд — уже не случайность.
  { action: "pullEvseStatus", maxAgeMs: 15 * MINUTE, what: "состояния точек" },
  { action: "pullPricingProductData", maxAgeMs: 24 * HOUR, what: "продукты цен" },
  { action: "pullEvsePricing", maxAgeMs: 24 * HOUR, what: "привязка цен к точкам" },
];

export type SyncFreshness = {
  action: SyncAction;
  what: string;
  lastOkAt: Date | null;
  /** `null` — выгрузки не было ни разу: нулевой возраст соврал бы. */
  ageMs: number | null;
  state: "never" | "fresh" | "stale";
};

export function freshnessOf(
  action: SyncAction,
  lastOkAt: Date | null,
  now: Date,
): SyncFreshness {
  const watch = SYNC_WATCH.find((item) => item.action === action);
  if (!watch) throw new Error(`За выгрузкой ${action} мы не смотрим`);

  if (!lastOkAt) {
    return { action, what: watch.what, lastOkAt: null, ageMs: null, state: "never" };
  }

  const ageMs = now.getTime() - lastOkAt.getTime();
  return {
    action,
    what: watch.what,
    lastOkAt,
    ageMs,
    state: ageMs > watch.maxAgeMs ? "stale" : "fresh",
  };
}

export type StaleSummary = {
  ok: boolean;
  stale: SyncAction[];
  never: SyncAction[];
};

/** Что именно не в порядке — поимённо, а не «есть проблемы». */
export function staleSummary(rows: readonly SyncFreshness[]): StaleSummary {
  const stale = rows.filter((row) => row.state === "stale").map((row) => row.action);
  const never = rows.filter((row) => row.state === "never").map((row) => row.action);
  return { ok: stale.length === 0 && never.length === 0, stale, never };
}

/** Возраст четырёх выгрузок по журналу обмена. */
export async function readSyncFreshness(
  hubId: string,
  now: Date,
  db: Db = prisma,
): Promise<SyncFreshness[]> {
  const out: SyncFreshness[] = [];
  for (const watch of SYNC_WATCH) {
    const last = await db.hubMessage.findFirst({
      where: { hubId, direction: "OUT", action: watch.action, ok: true },
      orderBy: { receivedAt: "desc" },
      select: { receivedAt: true },
    });
    out.push(freshnessOf(watch.action, last?.receivedAt ?? null, now));
  }
  return out;
}

export type StuckSessions = {
  /** Завершены, итога нет дольше 24 часов. */
  overDay: number;
  /** То же дольше 48 часов — пороги ТЗ. */
  overTwoDays: number;
};

/** Сеансы без итоговой записи — вторая наблюдаемая величина раздела «Мониторинг». */
export async function readStuckSessions(
  hubId: string,
  now: Date,
  db: Db = prisma,
): Promise<StuckSessions> {
  const base = { hubId, status: "COMPLETED" as const, cdr: { is: null } };
  const [overDay, overTwoDays] = await Promise.all([
    db.roamingSession.count({
      where: { ...base, endedAt: { lt: new Date(now.getTime() - 24 * HOUR) } },
    }),
    db.roamingSession.count({
      where: { ...base, endedAt: { lt: new Date(now.getTime() - 48 * HOUR) } },
    }),
  ]);
  return { overDay, overTwoDays };
}

/** Одна строка для лога воркера: коротко и со словами, а не числами. */
export function freshnessLine(rows: readonly SyncFreshness[]): string {
  return rows
    .map((row) => {
      if (row.state === "never") return `${row.action}=никогда`;
      const minutes = Math.round((row.ageMs ?? 0) / MINUTE);
      return `${row.action}=${minutes} мин${row.state === "stale" ? " (устарел)" : ""}`;
    })
    .join(", ");
}
