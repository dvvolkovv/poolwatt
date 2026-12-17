// Сеанс зарядки, оплаченный удержанием PLWT в сети Trientes.
// Поручение команды Trientes от 2026-12-15, разделы 4 и 5; §16.6, §46, §15.
//
// Сайт в сеть не ходит и ничего не подписывает. Всё, что он знает о сети, он
// знает со слов оракула — службы команды Trientes на отдельном сервере.
// Поэтому здесь нет ни одного вызова наружу: только учёт того, что сообщили,
// и решения, которые принимает сайт («брать это удержание или нет»).
//
// Деньги здесь не двигаются ни разу. Двигаются кВт·ч и единицы PLWT, и все
// они целые: 1 PLWT = 1000 единиц, дробить единицу сеть не умеет. Поэтому
// единицы — `bigint`, а не `number` и не `Decimal`.
//
// Каждое решение — под `SELECT … FOR UPDATE` на строке сессии, в одной
// транзакции, с записью в `AuditLog` в той же транзакции: иначе откат оставил
// бы в журнале запись о том, чего не было.

import { Prisma, type PlwtSessionStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { writeAudit, type Db } from "@/lib/exchange/audit";
import { notifyPlwtSession } from "./notify";
import { UNITS_PER_KWH, newSessionCode, sessionRef } from "./session-ref";

type Env = Record<string, string | undefined>;

/** Сколько минут сессия ждёт удержания (раздел 2 поручения). */
export const PAY_WINDOW_MINUTES = 10;

/** Потолок, который предлагает терминал (раздел 6.1 поручения). */
export const MAX_SESSION_KWH = 50;

/** Сколько минут живой сеанс без единого показания считается живым (§16.6). */
export const SESSION_TTL_MINUTES = 15;

const DEFAULT_MIN_KWH = 2;

/** Отказ по существу; `code` — тот же повод, что уходит оракулу в ответе. */
export class PlwtSessionError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export function plwtMinKwh(env: Env = process.env): number {
  const raw = Number(env.PLWT_MIN_KWH);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MIN_KWH;
}

/** Пункт-имитатор, если он вообще задан. Пустое значение — не пункт. */
export function simPointId(env: Env = process.env): string | null {
  const id = env.PLWT_SIM_POINT_ID?.trim();
  return id ? id : null;
}

const WITH_NAMES = {
  point: { select: { name: true, addressLine: true, city: true, operatorId: true } },
  connector: { select: { type: true, powerKw: true } },
} as const;

type Row = Prisma.PlwtChargeSessionGetPayload<{ include: typeof WITH_NAMES }>;

export interface PlwtSessionView {
  id: string;
  /** Платёжный реквизит водителя: в ответ оракулу не попадает. */
  code: string;
  sessionRef: string;
  status: PlwtSessionStatus;
  simulated: boolean;
  pointId: string;
  pointName: string;
  pointAddress: string;
  operatorId: string;
  connectorId: string;
  connectorType: string;
  connectorPowerKw: number;
  requestedKwh: string;
  plannedKwh: string;
  deliveredKwh: string;
  createdAt: string;
  payExpiresAt: string;
  startedAt: string | null;
  lastMeterAt: string | null;
  endedAt: string | null;
  holdId: string | null;
  payer: string | null;
  heldUnits: string;
  capturedUnits: string;
  refundedUnits: string;
  holdExpiresAt: string | null;
  openBlock: string | null;
  openTx: string | null;
  closeBlock: string | null;
  closeTx: string | null;
  closeReason: string | null;
}

/** Три знака — ровно единицы PLWT: 1 кВт·ч = 1000 единиц. */
const kwh = (value: Prisma.Decimal) => value.toFixed(3);

export function view(row: Row): PlwtSessionView {
  return {
    id: row.id,
    code: row.code,
    sessionRef: row.sessionRef,
    status: row.status,
    simulated: row.simulated,
    pointId: row.pointId,
    pointName: row.point.name,
    pointAddress: [row.point.addressLine, row.point.city].filter(Boolean).join(", "),
    operatorId: row.point.operatorId,
    connectorId: row.connectorId,
    connectorType: row.connector.type,
    connectorPowerKw: Number(row.connector.powerKw),
    requestedKwh: kwh(row.requestedKwh),
    plannedKwh: kwh(row.plannedKwh),
    deliveredKwh: kwh(row.deliveredKwh),
    createdAt: row.createdAt.toISOString(),
    payExpiresAt: row.payExpiresAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    lastMeterAt: row.lastMeterAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    holdId: row.holdId,
    payer: row.payer,
    heldUnits: row.heldUnits.toString(),
    capturedUnits: row.capturedUnits.toString(),
    refundedUnits: row.refundedUnits.toString(),
    holdExpiresAt: row.holdExpiresAt?.toISOString() ?? null,
    openBlock: row.openBlock?.toString() ?? null,
    openTx: row.openTx,
    closeBlock: row.closeBlock?.toString() ?? null,
    closeTx: row.closeTx,
    closeReason: row.closeReason,
  };
}

/**
 * Запись так, как её видит оракул — раздел 5.1 поручения. Код сессии сюда не
 * входит: по нему водитель платит и открывает свой чек, а оракул находит
 * сессию по `sessionRef`.
 */
export interface OracleSessionView {
  id: string;
  sessionRef: string;
  status: PlwtSessionStatus;
  simulated: boolean;
  requestedKwh: string;
  plannedKwh: string;
  deliveredKwh: string;
  connectorPowerKw: number;
  createdAt: string;
  payExpiresAt: string;
  startedAt: string | null;
  endedAt: string | null;
  holdId: string | null;
  heldUnits: string;
  capturedUnits: string;
}

export function oracleView(v: PlwtSessionView): OracleSessionView {
  return {
    id: v.id,
    sessionRef: v.sessionRef,
    status: v.status,
    simulated: v.simulated,
    requestedKwh: v.requestedKwh,
    plannedKwh: v.plannedKwh,
    deliveredKwh: v.deliveredKwh,
    connectorPowerKw: v.connectorPowerKw,
    createdAt: v.createdAt,
    payExpiresAt: v.payExpiresAt,
    startedAt: v.startedAt,
    endedAt: v.endedAt,
    holdId: v.holdId,
    heldUnits: v.heldUnits,
    capturedUnits: v.capturedUnits,
  };
}

export async function readSession(id: string): Promise<PlwtSessionView | null> {
  const row = await prisma.plwtChargeSession.findUnique({
    where: { id },
    include: WITH_NAMES,
  });
  return row ? view(row) : null;
}

export async function readSessionByCode(code: string): Promise<PlwtSessionView | null> {
  const row = await prisma.plwtChargeSession.findUnique({
    where: { code },
    include: WITH_NAMES,
  });
  return row ? view(row) : null;
}

export async function listSessions(args: {
  statuses: PlwtSessionStatus[];
  pointId?: string;
  limit?: number;
}): Promise<PlwtSessionView[]> {
  const rows = await prisma.plwtChargeSession.findMany({
    where: {
      status: { in: args.statuses },
      ...(args.pointId ? { pointId: args.pointId } : {}),
    },
    include: WITH_NAMES,
    orderBy: { createdAt: "desc" },
    take: args.limit ?? 200,
  });
  return rows.map(view);
}

export interface CreateArgs {
  pointId: string;
  connectorId: string;
  requestedKwh: number;
  /** Кто из персонала нажал кнопку — для журнала (§47). */
  actorUserId: string;
  now?: Date;
  env?: Env;
}

export async function createSession(args: CreateArgs): Promise<PlwtSessionView> {
  const env = args.env ?? process.env;
  const min = plwtMinKwh(env);
  const requested = args.requestedKwh;

  if (!Number.isFinite(requested) || requested < min || requested > MAX_SESSION_KWH) {
    throw new PlwtSessionError(
      `Сессия бывает от ${min} до ${MAX_SESSION_KWH} кВт·ч, запрошено ${requested}`,
      "kwh-out-of-range",
    );
  }
  const units = requested * UNITS_PER_KWH;
  if (Math.abs(units - Math.round(units)) > 1e-6) {
    throw new PlwtSessionError(
      `кВт·ч задаются с точностью до трёх знаков: ${requested}`,
      "kwh-too-precise",
    );
  }

  const connector = await prisma.pointConnector.findUnique({
    where: { id: args.connectorId },
    select: { id: true, pointId: true },
  });
  if (!connector || connector.pointId !== args.pointId) {
    throw new PlwtSessionError("Этого разъёма на этом пункте нет", "connector-not-found");
  }

  const now = args.now ?? new Date();
  const code = newSessionCode();

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.plwtChargeSession.create({
      data: {
        pointId: args.pointId,
        connectorId: args.connectorId,
        code,
        sessionRef: sessionRef(code),
        requestedKwh: new Prisma.Decimal(requested),
        // `createdAt` ставится явно: иначе его ставит база своим `now()`, и
        // обратный отсчёт на терминале расходится со сроком на пару
        // миллисекунд — мелочь, но «10:00» должно означать ровно десять минут.
        createdAt: now,
        payExpiresAt: new Date(now.getTime() + PAY_WINDOW_MINUTES * 60_000),
        simulated: simPointId(env) === args.pointId,
        createdByUserId: args.actorUserId,
      },
      include: WITH_NAMES,
    });
    await audit(tx, created.id, args.actorUserId, "plwt.session.created", {
      sessionRef: created.sessionRef,
      requestedKwh: requested,
      pointId: args.pointId,
      connectorId: args.connectorId,
      simulated: created.simulated,
    });
    return created;
  });

  return view(row);
}

export interface HoldArgs {
  sessionId: string;
  holdId: string;
  payer: string;
  amountUnits: bigint;
  expiresAt: Date;
  block: bigint;
  txIndex: number;
  eventIndex: number;
  now?: Date;
  env?: Env;
}

export type HoldVerdict =
  | { accepted: true; plannedKwh: string }
  | { accepted: false; reason: "not-awaiting" | "pay-expired" | "below-min" };

/**
 * Раздел 5.2 — брать это удержание или нет.
 *
 * Решение принимается под блокировкой строки, потому что два удержания на
 * одну сессию приходят одновременно чаще, чем кажется: водитель нажал в
 * кошельке дважды. Принято должно быть ровно одно, иначе второе зависнет в
 * сети до срока. На отказ оракул закроет удержание сам, и водитель получит
 * всё назад — поэтому отказ здесь дешёвый и его не надо бояться.
 */
export async function acceptHold(args: HoldArgs): Promise<HoldVerdict> {
  const env = args.env ?? process.env;
  const now = args.now ?? new Date();
  const minUnits = BigInt(Math.round(plwtMinKwh(env) * UNITS_PER_KWH));

  const verdict: HoldVerdict = await prisma.$transaction(async (tx): Promise<HoldVerdict> => {
    const locked = await tx.$queryRaw<
      { status: PlwtSessionStatus; payExpiresAt: Date; requestedKwh: string; holdId: string | null }[]
    >`SELECT status, "payExpiresAt", "requestedKwh", "holdId"
        FROM "PlwtChargeSession" WHERE id = ${args.sessionId} FOR UPDATE`;
    const current = locked[0];
    if (!current || current.status !== "AWAITING_HOLD" || current.holdId) {
      return { accepted: false, reason: "not-awaiting" as const };
    }
    if (current.payExpiresAt.getTime() <= now.getTime()) {
      return { accepted: false, reason: "pay-expired" as const };
    }
    if (args.amountUnits < minUnits) {
      return { accepted: false, reason: "below-min" as const };
    }

    const requested = new Prisma.Decimal(current.requestedKwh);
    const held = new Prisma.Decimal(args.amountUnits.toString()).div(UNITS_PER_KWH);
    const planned = held.lessThan(requested) ? held : requested;

    await tx.plwtChargeSession.update({
      where: { id: args.sessionId },
      data: {
        status: "ACTIVE",
        holdId: args.holdId,
        payer: args.payer,
        heldUnits: args.amountUnits,
        holdExpiresAt: args.expiresAt,
        plannedKwh: planned,
        startedAt: now,
        openBlock: args.block,
        openTx: `${args.txIndex}-${args.eventIndex}`,
      },
    });
    await audit(tx, args.sessionId, "plwt-oracle", "plwt.hold.accepted", {
      holdId: args.holdId,
      payer: args.payer,
      heldUnits: args.amountUnits.toString(),
      plannedKwh: planned.toFixed(3),
      block: args.block.toString(),
      tx: `${args.txIndex}-${args.eventIndex}`,
    });

    return { accepted: true, plannedKwh: planned.toFixed(3) };
  });

  // Терминалу — после коммита: экран, которому сказали «удержание получено»
  // до фиксации, показал бы зарядку, которой не случилось.
  if (verdict.accepted) await notifyAfter("plwt.hold.accepted", args.sessionId);
  return verdict;
}

/** Событие терминалу о сеансе, каким он стал. Молча, если сеанс исчез. */
async function notifyAfter(type: Parameters<typeof notifyPlwtSession>[0], id: string) {
  const fresh = await readSession(id).catch(() => null);
  if (fresh) await notifyPlwtSession(type, fresh);
}

export interface CapturedArgs {
  sessionId: string;
  capturedUnits: bigint;
  block: bigint;
  tx: string;
}

/** Раздел 5.3 — «списано N PLWT». Только для показа, и только вверх. */
export async function recordCaptured(args: CapturedArgs): Promise<PlwtSessionView> {
  const row = await prisma.$transaction(async (tx) => {
    const locked = await lock(tx, args.sessionId);
    if (!locked) throw new PlwtSessionError("Такой сессии нет", "not-found");
    if (locked.status !== "ACTIVE" && locked.status !== "FINISHING") {
      throw new PlwtSessionError("Этот сеанс не идёт", "not-live");
    }
    if (args.capturedUnits <= BigInt(locked.capturedUnits)) {
      throw new PlwtSessionError(
        `Списано не может уменьшиться: ${args.capturedUnits} после ${locked.capturedUnits}`,
        "captured-not-growing",
      );
    }
    if (args.capturedUnits > BigInt(locked.heldUnits)) {
      throw new PlwtSessionError(
        `Списано больше удержанного: ${args.capturedUnits} из ${locked.heldUnits}`,
        "captured-above-hold",
      );
    }

    const updated = await tx.plwtChargeSession.update({
      where: { id: args.sessionId },
      data: { capturedUnits: args.capturedUnits },
      include: WITH_NAMES,
    });
    await audit(tx, args.sessionId, "plwt-oracle", "plwt.captured", {
      capturedUnits: args.capturedUnits.toString(),
      block: args.block.toString(),
      tx: args.tx,
    });
    return updated;
  });
  const result = view(row);
  await notifyPlwtSession("plwt.captured", result);
  return result;
}

/**
 * Раздел 5.4 — остановка. Поводов четыре: кнопка персонала, достигнутый план,
 * просьба оракула и пятнадцать минут без показаний. Повторный вызов отвечает
 * тем же и не переписывает причину: остановил тот, кто остановил первым.
 */
export async function requestStop(args: {
  sessionId: string;
  reason: string;
  now?: Date;
  actor?: string;
}): Promise<PlwtSessionView> {
  const now = args.now ?? new Date();
  const row = await prisma.$transaction(async (tx) => {
    const locked = await lock(tx, args.sessionId);
    if (!locked) throw new PlwtSessionError("Такой сессии нет", "not-found");
    if (locked.status === "FINISHING" || locked.status === "SETTLED") {
      return tx.plwtChargeSession.findUniqueOrThrow({
        where: { id: args.sessionId },
        include: WITH_NAMES,
      });
    }
    if (locked.status !== "ACTIVE") {
      throw new PlwtSessionError("Этот сеанс не идёт", "not-live");
    }

    const updated = await tx.plwtChargeSession.update({
      where: { id: args.sessionId },
      data: { status: "FINISHING", closeReason: args.reason, endedAt: now },
      include: WITH_NAMES,
    });
    await audit(tx, args.sessionId, args.actor ?? "plwt-oracle", "plwt.session.stopping", {
      reason: args.reason,
      deliveredKwh: updated.deliveredKwh.toFixed(3),
    });
    return updated;
  });
  const result = view(row);
  await notifyPlwtSession("plwt.stopping", result);
  return result;
}

export interface SettleArgs {
  sessionId: string;
  capturedUnits: bigint;
  refundedUnits: bigint;
  closeBlock: bigint;
  closeTx: string;
  closeReason: "Closed" | "Expired";
  now?: Date;
}

/** Раздел 5.5 — сеть закрыла удержание; дальше чек §46. */
export async function settleSession(args: SettleArgs): Promise<PlwtSessionView> {
  const now = args.now ?? new Date();
  const row = await prisma.$transaction(async (tx) => {
    const locked = await lock(tx, args.sessionId);
    if (!locked) throw new PlwtSessionError("Такой сессии нет", "not-found");
    if (locked.status === "SETTLED") {
      return tx.plwtChargeSession.findUniqueOrThrow({
        where: { id: args.sessionId },
        include: WITH_NAMES,
      });
    }
    if (!locked.holdId) {
      throw new PlwtSessionError("Удержания по этому сеансу не было", "no-hold");
    }
    if (args.capturedUnits + args.refundedUnits > BigInt(locked.heldUnits)) {
      throw new PlwtSessionError(
        `Списано и возвращено вместе больше удержанного: ${args.capturedUnits}+${args.refundedUnits} из ${locked.heldUnits}`,
        "settle-above-hold",
      );
    }

    const updated = await tx.plwtChargeSession.update({
      where: { id: args.sessionId },
      data: {
        status: "SETTLED",
        capturedUnits: args.capturedUnits,
        refundedUnits: args.refundedUnits,
        closeBlock: args.closeBlock,
        closeTx: args.closeTx,
        closeReason: args.closeReason,
        endedAt: locked.endedAt ?? now,
      },
      include: WITH_NAMES,
    });
    await audit(tx, args.sessionId, "plwt-oracle", "plwt.session.settled", {
      capturedUnits: args.capturedUnits.toString(),
      refundedUnits: args.refundedUnits.toString(),
      closeBlock: args.closeBlock.toString(),
      closeTx: args.closeTx,
      closeReason: args.closeReason,
      deliveredKwh: updated.deliveredKwh.toFixed(3),
      // Итог показаний сессии: строки журнала по кВт·ч их не перечисляют (17.12).
      readings: await tx.plwtSessionTick.count({ where: { sessionId: args.sessionId } }),
    });
    return updated;
  });
  const result = view(row);
  await notifyPlwtSession("plwt.settled", result);
  return result;
}

export interface SimMeterArgs {
  sessionId: string;
  kwhTotal: number;
  powerKw: number;
  now?: Date;
  env?: Env;
}

/**
 * Раздел 5.6 — имитатор зарядника, и только он. Настоящее оборудование
 * по-прежнему шлёт показания своим ключом пункта и подписью HMAC; этот путь
 * его не заменяет и работает лишь на одном пункте, названном в окружении.
 */
export async function simMeter(args: SimMeterArgs): Promise<PlwtSessionView> {
  const env = args.env ?? process.env;
  const simPoint = simPointId(env);
  if (!simPoint) {
    throw new PlwtSessionError("Имитатор зарядки не настроен", "sim-disabled");
  }

  const session = await prisma.plwtChargeSession.findUnique({
    where: { id: args.sessionId },
    select: { pointId: true, simulated: true, connector: { select: { powerKw: true } } },
  });
  if (!session) throw new PlwtSessionError("Такой сессии нет", "not-found");
  if (session.pointId !== simPoint || !session.simulated) {
    throw new PlwtSessionError("Этот сеанс не имитация", "not-simulated");
  }
  if (args.powerKw > Number(session.connector.powerKw) + 1e-9) {
    throw new PlwtSessionError(
      `Мощность выше разъёма: ${args.powerKw} при ${Number(session.connector.powerKw)} кВт`,
      "power-above-connector",
    );
  }

  const now = args.now ?? new Date();
  const row = await prisma.$transaction(async (tx) => {
    const locked = await lock(tx, args.sessionId);
    if (!locked) throw new PlwtSessionError("Такой сессии нет", "not-found");
    if (locked.status !== "ACTIVE") {
      throw new PlwtSessionError("Этот сеанс не заряжает", "not-active");
    }

    const already = new Prisma.Decimal(locked.deliveredKwh);
    const reported = new Prisma.Decimal(args.kwhTotal).toDecimalPlaces(3);
    if (reported.lessThanOrEqualTo(already)) {
      throw new PlwtSessionError(
        `Счётчик только растёт: ${reported.toFixed(3)} после ${already.toFixed(3)}`,
        "meter-not-growing",
      );
    }

    // Больше плана не выдаётся: план — это то, что водитель оплатил
    // удержанием, и выдать сверх него значило бы отдать энергию даром.
    const planned = new Prisma.Decimal(locked.plannedKwh);
    const capped = reported.greaterThan(planned) ? planned : reported;
    const planReached = capped.greaterThanOrEqualTo(planned);

    await tx.plwtSessionTick.create({
      data: {
        sessionId: args.sessionId,
        at: now,
        kwhTotal: capped,
        powerKw: new Prisma.Decimal(args.powerKw),
      },
    });
    const updated = await tx.plwtChargeSession.update({
      where: { id: args.sessionId },
      data: {
        deliveredKwh: capped,
        lastMeterAt: now,
        ...(planReached
          ? { status: "FINISHING" as const, closeReason: "plan-reached", endedAt: now }
          : {}),
      },
      include: WITH_NAMES,
    });
    // Журнал — строка на каждый ЦЕЛЫЙ кВт·ч, а не на каждое показание (решение
    // владельца 17.12 ~05:56): оракул шлёт показания раз в pollMs, до 720 в час на
    // сессию, а журнал неизменяем. Шаг журнала — шаг списания PLWT, поэтому след
    // выданной энергии идёт рядом со следом денег. Сами показания лежат в
    // plwtSessionTick, и число показаний с прошлой строки считается по ним.
    // Скачок через несколько кВт·ч одним показанием — строка на каждый из них;
    // число показаний — у первой, у остальных 0: нового показания между ними нет.
    const fromWhole = already.floor();
    const toWhole = capped.floor();
    if (toWhole.greaterThan(fromWhole)) {
      // Прошлая строка — показание, которым счётчик пересёк fromWhole; у начала — 0.
      const lastRowKwh = fromWhole.greaterThan(0)
        ? ((
            await tx.plwtSessionTick.aggregate({
              where: { sessionId: args.sessionId, kwhTotal: { gte: fromWhole } },
              _min: { kwhTotal: true },
            })
          )._min.kwhTotal ?? fromWhole)
        : new Prisma.Decimal(0);
      const readings = await tx.plwtSessionTick.count({
        where: { sessionId: args.sessionId, kwhTotal: { gt: lastRowKwh } },
      });
      for (let kwh = fromWhole.plus(1); kwh.lessThanOrEqualTo(toWhole); kwh = kwh.plus(1)) {
        await audit(tx, args.sessionId, "plwt-sim", "plwt.sim.kwh", {
          kwh: kwh.toNumber(),
          deliveredKwh: capped.toFixed(3),
          reportedKwh: reported.toFixed(3),
          readingsSinceLast: kwh.equals(fromWhole.plus(1)) ? readings : 0,
        });
      }
    }
    if (planReached) {
      await audit(tx, args.sessionId, "plwt-sim", "plwt.session.stopping", {
        reason: "plan-reached",
        deliveredKwh: capped.toFixed(3),
      });
    }
    return updated;
  });
  const result = view(row);
  await notifyPlwtSession("plwt.tick", result);
  return result;
}

/**
 * Воркер: сессии, которых никто не оплатил. Денег не двигалось, поэтому
 * закрытие — просто смена статуса.
 */
export async function expireUnpaidSessions(now = new Date()): Promise<number> {
  const stale = await prisma.plwtChargeSession.findMany({
    where: { status: "AWAITING_HOLD", payExpiresAt: { lte: now } },
    select: { id: true },
  });
  let closed = 0;
  for (const { id } of stale) {
    const done = await prisma.$transaction(async (tx) => {
      const locked = await lock(tx, id);
      if (!locked || locked.status !== "AWAITING_HOLD") return false;
      await tx.plwtChargeSession.update({
        where: { id },
        data: { status: "EXPIRED_UNPAID", endedAt: now, closeReason: "pay-expired" },
      });
      await audit(tx, id, "worker", "plwt.session.expired", { reason: "pay-expired" });
      return true;
    });
    if (done) closed += 1;
  }
  return closed;
}

/**
 * Воркер: живой сеанс, о котором пятнадцать минут нет ни одного показания,
 * идёт на остановку. Отсчёт от последнего показания, а если их не было — от
 * начала: зарядник, который не отчитался ни разу, тоже не вечен.
 */
export async function stallPlwtSessions(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - SESSION_TTL_MINUTES * 60_000);
  const stale = await prisma.plwtChargeSession.findMany({
    where: {
      status: "ACTIVE",
      OR: [
        { lastMeterAt: { lte: cutoff } },
        { lastMeterAt: null, startedAt: { lte: cutoff } },
      ],
    },
    select: { id: true },
  });
  let stopped = 0;
  for (const { id } of stale) {
    try {
      await requestStop({ sessionId: id, reason: "stalled", now, actor: "worker" });
      stopped += 1;
    } catch {
      // Сеанс, который успели остановить или рассчитать, — не ошибка.
    }
  }
  return stopped;
}

interface LockedRow {
  status: PlwtSessionStatus;
  heldUnits: bigint;
  capturedUnits: bigint;
  deliveredKwh: string;
  plannedKwh: string;
  holdId: string | null;
  endedAt: Date | null;
}

async function lock(tx: Prisma.TransactionClient, id: string): Promise<LockedRow | null> {
  const rows = await tx.$queryRaw<LockedRow[]>`
    SELECT status, "heldUnits", "capturedUnits", "deliveredKwh", "plannedKwh",
           "holdId", "endedAt"
      FROM "PlwtChargeSession" WHERE id = ${id} FOR UPDATE`;
  return rows[0] ?? null;
}

async function audit(
  db: Db,
  sessionId: string,
  actor: string,
  action: string,
  after: Record<string, unknown>,
): Promise<void> {
  await writeAudit(db, {
    actor,
    entity: "PlwtChargeSession",
    entityId: sessionId,
    action,
    after,
  });
}
