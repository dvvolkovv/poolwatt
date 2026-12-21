/**
 * Сеансы водителя — экраны 6, 7 и 8 (ход зарядки, чек, история).
 *
 * Гейта здесь нет нарочно. `hubRoamingOpen` закрывает появление чужих станций
 * и команды хабу; историю своих зарядок человек должен видеть и после того,
 * как договор с хабом кончится, — он по ней отчитывается и спорит о суммах.
 *
 * Зато в каждом запросе стоит `userId`: чужой сеанс не читается даже по
 * прямому идентификатору. Страница на пустой ответ отвечает 404, а не
 * «доступ запрещён»: существование чужого сеанса — тоже сведения.
 *
 * Станция в строку истории попадает из каталога, но сеанс помнит EVSE ID
 * строкой и без каталога: зарядка годичной давности должна уметь назвать, где
 * она была, даже если хаб с тех пор снял станцию.
 */

import { prisma } from "@/lib/prisma";
import { num } from "@/lib/exchange/decimal";

import { markupRateOf } from "./driver-cost";
import type { ReceiptCdr, ReceiptOperator, ReceiptSession } from "./receipt-view";
import type { RoamingSessionState } from "./session-state";

type Db = typeof prisma;

/** Строк на странице истории. */
export const HISTORY_PAGE = 20;

const LIVE_STATES: readonly RoamingSessionState[] = ["STARTING", "CHARGING", "STOPPING"];

export type DriverSessionRow = {
  id: string;
  hubId: string;
  sessionId: string;
  status: RoamingSessionState;
  evseId: string;
  locationName: string | null;
  locationAddress: string | null;
  operatorName: string | null;
  timeZone: string | null;
  currency: string;
  holdAmount: number;
  energyKwh: number;
  driverCost: number | null;
  startedAt: Date | null;
  lastSeenAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
  /** Есть ли итоговая запись: по ней открывается чек. */
  hasCdr: boolean;
};

export type DriverSessionsPage = {
  rows: DriverSessionRow[];
  nextCursor: string | null;
};

const INCLUDE = {
  party: { select: { name: true, countryCode: true, partyId: true } },
  evse: { select: { location: { select: { name: true, address: true, timeZone: true } } } },
  cdr: { select: { id: true } },
} as const;

type Row = Awaited<ReturnType<typeof readRow>>;

async function readRow(db: Db, where: { id: string; userId: string }) {
  return db.roamingSession.findFirst({ where, include: INCLUDE });
}

function toRow(row: NonNullable<Row>): DriverSessionRow {
  const location = row.evse?.location ?? null;
  return {
    id: row.id,
    hubId: row.hubId,
    sessionId: row.sessionId,
    status: row.status as RoamingSessionState,
    evseId: row.evseId,
    locationName: location?.name ?? null,
    locationAddress: location?.address ?? null,
    operatorName: row.party?.name ?? null,
    timeZone: location?.timeZone ?? null,
    currency: row.currency,
    holdAmount: num(row.holdAmount),
    energyKwh: num(row.energyKwh),
    driverCost: row.driverCost === null ? null : num(row.driverCost),
    startedAt: row.startedAt,
    lastSeenAt: row.lastSeenAt,
    endedAt: row.endedAt,
    createdAt: row.createdAt,
    hasCdr: row.cdr !== null,
  };
}

export async function readDriverSessions(
  userId: string,
  options: { from?: Date; to?: Date; take?: number; cursor?: string | null } = {},
  db: Db = prisma,
): Promise<DriverSessionsPage> {
  const take = options.take ?? HISTORY_PAGE;

  const rows = await db.roamingSession.findMany({
    where: {
      userId,
      ...(options.from || options.to
        ? {
            createdAt: {
              ...(options.from ? { gte: options.from } : {}),
              ...(options.to ? { lte: options.to } : {}),
            },
          }
        : {}),
    },
    include: INCLUDE,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
  });

  const page = rows.slice(0, take);
  return {
    rows: page.map(toRow),
    nextCursor: rows.length > take ? (page[page.length - 1]?.id ?? null) : null,
  };
}

export async function readDriverSession(
  userId: string,
  id: string,
  db: Db = prisma,
): Promise<DriverSessionRow | null> {
  const row = await readRow(db, { id, userId });
  return row ? toRow(row) : null;
}

/** Живой сеанс водителя — он же первое, что показывает экран зарядки. */
export async function readActiveDriverSession(
  userId: string,
  db: Db = prisma,
): Promise<DriverSessionRow | null> {
  const row = await db.roamingSession.findFirst({
    where: { userId, status: { in: [...LIVE_STATES] } },
    include: INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return row ? toRow(row) : null;
}

export type DriverReceiptSources = {
  session: ReceiptSession;
  cdr: ReceiptCdr;
  operator: ReceiptOperator;
  timeZone: string;
  row: DriverSessionRow;
};

/** Чек — только когда пришёл итог: до него списывать не с чего и писать нечего. */
export async function readDriverReceipt(
  userId: string,
  id: string,
  db: Db = prisma,
): Promise<DriverReceiptSources | null> {
  const row = await db.roamingSession.findFirst({
    where: { id, userId },
    include: {
      party: { select: { name: true, countryCode: true, partyId: true } },
      evse: { select: { location: { select: { name: true, address: true, timeZone: true } } } },
      cdr: true,
    },
  });
  if (!row?.cdr) return null;

  const location = row.evse?.location ?? null;
  const quote = (row.quote ?? {}) as Record<string, unknown>;

  return {
    row: toRow({ ...row, cdr: { id: row.cdr.id } }),
    timeZone: location?.timeZone ?? "UTC",
    operator: {
      name: row.party?.name ?? row.evseId,
      // Страна НДС — страна станции. Нет стороны в каталоге — нет и страны:
      // поставить свою значило бы обложить чужую энергию нашим налогом.
      countryCode: row.party?.countryCode ?? "",
    },
    session: {
      currency: row.currency,
      holdAmount: num(row.holdAmount),
      quote: {
        // Ставка, а не наценка с ориентира: чек пересчитывает её по настоящему
        // объёму. Снимок старой формы ставки не помнит — `null`.
        markup: markupRateOf(quote),
        total: typeof quote.total === "number" ? quote.total : null,
        eurTotal: typeof quote.eurTotal === "number" ? quote.eurTotal : null,
      },
    },
    cdr: {
      cdrId: row.cdr.cdrId,
      currency: row.cdr.currency,
      totalEnergyKwh: num(row.cdr.totalEnergyKwh),
      totalTimeSec: row.cdr.totalTimeSec,
      totalParkingSec: row.cdr.totalParkingSec,
      cpoTotal: num(row.cdr.cpoTotal),
      vatAmount: row.cdr.vatAmount === null ? null : num(row.cdr.vatAmount),
      breakdown: row.cdr.breakdown,
      startedAt: row.cdr.startedAt,
      endedAt: row.cdr.endedAt,
    },
  };
}
