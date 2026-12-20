// Память удержания у эквайринга — результат 4 этапа 1 единого ТЗ, строка
// «холды» в перечне таблиц.
//
// **Денег этот модуль не двигает ни на цент.** Он записывает то, что сделал
// платёжный контур (`payment-port.ts`), а исполнителя у контура нет: гейт
// `cryptoAcquiringOpen` закрыт. Разделение нарочное — историю удержания можно
// проверить тестом без эквайринга, а проверить её надо: именно по ней
// разбирают спор водителя о деньгах.
//
// Два правила, которые здесь выражены кодом, а не комментарием:
//
//   * **списание только по итоговой записи.** `captureHold` без `cdrId`
//     отказывает. Это главное ограничение ТЗ, и оно не должно держаться на
//     внимательности вызывающего;
//   * **одно нажатие — один холд.** Идемпотентность держит уникальный индекс
//     по ключу нажатия, а не проверка перед вставкой: между «найти» и
//     «вставить» есть окно, и в него проходит второе удержание денег.

import { Prisma, type RoamingHold } from "@prisma/client";

import { writeAudit } from "@/lib/exchange/audit";
import { assertHubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

type Env = Record<string, string | undefined>;

const UNIQUE_VIOLATION = "P2002";

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION
  );
}

/** Списание без номера итоговой записи. Основания нет — списания не будет. */
export class CaptureWithoutCdrError extends Error {}
/** Холд, которого нет. */
export class UnknownHoldError extends Error {}
/** Переход, которого у холда нет: отпустить списанное, списать отпущенное. */
export class HoldStateError extends Error {}

export type OpenHoldInput = {
  sessionRowId: string;
  userId: string;
  /** Ключ нажатия из браузера. */
  idempotencyKey: string;
  currency?: string;
  amount: number | string;
  cryptoAmount?: number | string | null;
  cryptoCurrency?: string | null;
  /** Курс на момент холда — первый из двух, которые требует ТЗ. */
  rate?: number | string | null;
  /** Номер холда у эквайринга, когда он есть. */
  externalId?: string | null;
};

export type OpenHoldResult = {
  hold: RoamingHold;
  /** Повторное нажатие с тем же ключом. */
  duplicate: boolean;
};

export async function openHold(
  input: OpenHoldInput,
  env: Env = process.env,
): Promise<OpenHoldResult> {
  assertHubRoamingOpen(env);

  try {
    const hold = await prisma.$transaction(async (tx) => {
      const created = await tx.roamingHold.create({
        data: {
          sessionRowId: input.sessionRowId,
          userId: input.userId,
          idempotencyKey: input.idempotencyKey,
          currency: input.currency ?? "EUR",
          amount: new Prisma.Decimal(input.amount),
          cryptoAmount:
            input.cryptoAmount === undefined || input.cryptoAmount === null
              ? null
              : new Prisma.Decimal(input.cryptoAmount),
          cryptoCurrency: input.cryptoCurrency ?? null,
          rate:
            input.rate === undefined || input.rate === null
              ? null
              : new Prisma.Decimal(input.rate),
          externalId: input.externalId ?? null,
        },
      });

      await writeAudit(tx, {
        actor: `user:${input.userId}`,
        entity: "RoamingHold",
        entityId: created.id,
        action: "roaming.hold.opened",
        after: {
          sessionRowId: created.sessionRowId,
          amount: created.amount.toString(),
          currency: created.currency,
          rate: created.rate?.toString() ?? null,
          externalId: created.externalId,
        },
      });

      return created;
    });

    return { hold, duplicate: false };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;

    // Тот же ключ нажатия — это второе нажатие, и ответ на него прежний.
    const existing = await prisma.roamingHold.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return { hold: existing, duplicate: true };

    // Другой ключ, но тот же сеанс или тот же номер у эквайринга: это не
    // повтор, а второе удержание за одну зарядку. Молча вернуть первое нельзя —
    // вызывающий думает, что взял новые деньги.
    throw error;
  }
}

async function load(holdId: string): Promise<RoamingHold> {
  const hold = await prisma.roamingHold.findUnique({ where: { id: holdId } });
  if (!hold) throw new UnknownHoldError(`Холд ${holdId} неизвестен`);
  return hold;
}

export type ReleaseHoldInput = {
  holdId: string;
  /** Почему отпустили: срок старта, отказ станции, отмена водителем. */
  reason: string;
};

export async function releaseHold(
  input: ReleaseHoldInput,
  env: Env = process.env,
): Promise<RoamingHold> {
  assertHubRoamingOpen(env);

  const hold = await load(input.holdId);
  // Повторное отпускание — обычное дело: срок мог сработать дважды. Ответ
  // прежний, причина первая, второй строки в журнале нет.
  if (hold.status === "RELEASED") return hold;
  if (hold.status === "CAPTURED") {
    throw new HoldStateError(`Холд ${hold.id} уже списан: отпускать нечего`);
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.roamingHold.update({
      where: { id: hold.id },
      data: { status: "RELEASED", releasedAt: new Date(), releaseReason: input.reason },
    });

    await writeAudit(tx, {
      actor: "system:roaming",
      entity: "RoamingHold",
      entityId: hold.id,
      action: "roaming.hold.released",
      before: { status: hold.status },
      after: { status: updated.status, reason: input.reason },
    });

    return updated;
  });
}

export type CaptureHoldInput = {
  holdId: string;
  /** Основание списания. Пустой — списания не будет. */
  cdrId: string;
  amount: number | string;
  /** Курс на момент списания — второй из двух, которые требует ТЗ. */
  captureRate?: number | string | null;
};

export async function captureHold(
  input: CaptureHoldInput,
  env: Env = process.env,
): Promise<RoamingHold> {
  assertHubRoamingOpen(env);

  const cdrId = (input.cdrId ?? "").trim();
  if (!cdrId) {
    throw new CaptureWithoutCdrError(
      "Списание без номера итоговой записи: основания нет",
    );
  }

  const hold = await load(input.holdId);

  if (hold.status === "CAPTURED") {
    // Повторная доставка того же CDR — ответ прежний. Другой номер по тому же
    // холду переписал бы основание списания, и этого делать нельзя.
    if (hold.cdrId === cdrId) return hold;
    throw new HoldStateError(
      `Холд ${hold.id} списан по записи ${hold.cdrId}: запись ${cdrId} его не переписывает`,
    );
  }
  if (hold.status === "RELEASED") {
    throw new HoldStateError(`Холд ${hold.id} отпущен: списывать нечего`);
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.roamingHold.update({
      where: { id: hold.id },
      data: {
        status: "CAPTURED",
        cdrId,
        capturedAmount: new Prisma.Decimal(input.amount),
        captureRate:
          input.captureRate === undefined || input.captureRate === null
            ? null
            : new Prisma.Decimal(input.captureRate),
        capturedAt: new Date(),
      },
    });

    await writeAudit(tx, {
      actor: "system:roaming",
      entity: "RoamingHold",
      entityId: hold.id,
      action: "roaming.hold.captured",
      before: { status: hold.status, amount: hold.amount.toString() },
      after: {
        status: updated.status,
        cdrId,
        capturedAmount: updated.capturedAmount?.toString() ?? null,
        captureRate: updated.captureRate?.toString() ?? null,
      },
    });

    return updated;
  });
}

export type ChargeExtraInput = {
  holdId: string;
  /** Та же запись, по которой списан холд: доплата — часть одного расчёта. */
  cdrId: string;
  amount: number | string;
  /** Чего не хватило на балансе. Названное число — долг водителя. */
  shortfall?: number | string | null;
};

/**
 * Записать доплату сверх удержанного. Переход `cdrOverHold` машины состояний
 * доходит сюда уже после списания холда: доплата — вторая половина одного
 * расчёта по одной итоговой записи, а не отдельное списание.
 */
export async function chargeExtraOnHold(
  input: ChargeExtraInput,
  env: Env = process.env,
): Promise<RoamingHold> {
  assertHubRoamingOpen(env);

  const hold = await load(input.holdId);
  if (hold.status !== "CAPTURED") {
    throw new HoldStateError(
      `Холд ${hold.id} ещё не списан: доплачивать не к чему`,
    );
  }
  if (hold.cdrId !== input.cdrId) {
    throw new HoldStateError(
      `Холд ${hold.id} списан по записи ${hold.cdrId}: доплата по ${input.cdrId} — другой расчёт`,
    );
  }

  const short =
    input.shortfall === undefined || input.shortfall === null
      ? null
      : new Prisma.Decimal(input.shortfall);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.roamingHold.update({
      where: { id: hold.id },
      data: {
        // Средств не хватило — доплаты не было, есть долг. Писать и то, и
        // другое значило бы сказать, что деньги взяли и не взяли разом.
        extraAmount: short ? null : new Prisma.Decimal(input.amount),
        extraAt: new Date(),
        shortfall: short,
      },
    });

    await writeAudit(tx, {
      actor: "system:roaming",
      entity: "RoamingHold",
      entityId: hold.id,
      action: short ? "roaming.hold.extra.short" : "roaming.hold.extra.charged",
      after: {
        cdrId: input.cdrId,
        extraAmount: updated.extraAmount?.toString() ?? null,
        shortfall: updated.shortfall?.toString() ?? null,
      },
    });

    return updated;
  });
}
