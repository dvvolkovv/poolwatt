"use server";

// Что водитель нажимает на экранах роуминга: начать зарядку, остановить её и
// оспорить сумму.
//
// Все три отвечают кодом причины, а не бросают: экран показывает водителю своё
// слово на каждый случай, и «что-то пошло не так» его не устраивает.
//
// Сегодня старт не состоится ни разу, и это правда, а не недоделка: чужих
// станций нет без договора с хабом, цены нет без наценки, а удержания нет без
// криптоэквайринга. Каждый из трёх отказов назван отдельно — чтобы, когда
// владелец откроет первый, стало видно, какой следующий.

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/exchange/audit";
import { hubRoamingOpen } from "@/lib/exchange/gates";
import { acquiring } from "@/lib/emsp/payment-port";
import { quoteForConnector } from "@/lib/emsp/driver-quote";
import { readDriverSession } from "@/lib/emsp/driver-sessions";

export type RoamingFailure =
  | "UNAUTHENTICATED"
  | "NO_IDEMPOTENCY_KEY"
  | "HUB_CLOSED"
  | "EVSE_UNKNOWN"
  | "TARIFF_UNKNOWN"
  | "MARKUP_NOT_SET"
  | "ACQUIRING_CLOSED"
  | "ACQUIRING_NOT_BUILT"
  | "NOT_FOUND"
  | "NOT_LIVE"
  | "NO_CDR";

export type RoamingResult =
  | { ok: true; id?: string; alreadyOpen?: boolean }
  | { ok: false; code: RoamingFailure };

/**
 * Старт зарядки на чужой станции. Порядок проверок — от самого крупного
 * препятствия к самому мелкому: нет хаба — говорить о цене бессмысленно; нет
 * эквайринга — бессмысленно считать цену, которую нечем удержать.
 */
export async function startRoamingSession(form: FormData): Promise<RoamingResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, code: "UNAUTHENTICATED" };

  const evseId = String(form.get("evseId") ?? "");
  const connectorId = String(form.get("connectorId") ?? "");
  const kwh = Number(form.get("kwh") ?? 0);
  // Ключ рождается в браузере: одно нажатие — один сеанс, даже если палец
  // дрогнул и форма ушла дважды.
  const idempotencyKey = String(form.get("idempotencyKey") ?? "");

  if (!hubRoamingOpen()) return { ok: false, code: "HUB_CLOSED" };
  if (!idempotencyKey) return { ok: false, code: "NO_IDEMPOTENCY_KEY" };

  const money = acquiring();
  if (!money.ok) return { ok: false, code: money.code };

  const quote = await quoteForConnector({
    evseId,
    connectorId,
    targetKwh: kwh > 0 ? kwh : undefined,
  });
  if (!quote.ok) return { ok: false, code: quote.code };

  // Сюда исполнение дойдёт, когда у эквайринга появится исполнитель: холд,
  // StartSession хабу и строка сеанса в одной последовательности. Писать её
  // «на будущее» нельзя — она про деньги, и проверить её сегодня нечем.
  return { ok: false, code: "ACQUIRING_NOT_BUILT" };
}

/** Стоп из приложения. Команду исполняет станция, а не мы: хаб только несёт её. */
export async function stopRoamingSession(id: string): Promise<RoamingResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, code: "UNAUTHENTICATED" };

  const row = await readDriverSession(session.user.id, id);
  // Чужой сеанс для этого водителя не существует.
  if (!row) return { ok: false, code: "NOT_FOUND" };

  if (!hubRoamingOpen()) return { ok: false, code: "HUB_CLOSED" };
  if (!["STARTING", "CHARGING"].includes(row.status)) return { ok: false, code: "NOT_LIVE" };

  // Команда уходит адаптером хаба; он за гейтом, и до договора эта строка
  // недостижима.
  return { ok: false, code: "HUB_CLOSED" };
}

/**
 * Спор о сумме. Заводится по итоговой записи оператора: без неё спорить не о
 * чем — списания ещё не было. Один спор на сеанс; второе нажатие отвечает тем
 * же «уже открыт», а не заводит второй спор об одних деньгах.
 */
export async function disputeRoamingSession(form: FormData): Promise<RoamingResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, code: "UNAUTHENTICATED" };

  const sessionId = String(form.get("sessionId") ?? "");
  const reason = String(form.get("reason") ?? "AMOUNT");
  const comment = String(form.get("comment") ?? "").trim();

  const row = await prisma.roamingSession.findFirst({
    where: { id: sessionId, userId: session.user.id },
    include: { cdr: { select: { cdrId: true } }, dispute: { select: { id: true } } },
  });
  if (!row) return { ok: false, code: "NOT_FOUND" };
  if (!row.cdr) return { ok: false, code: "NO_CDR" };
  if (row.dispute) return { ok: true, alreadyOpen: true };

  const created = await prisma.$transaction(async (tx) => {
    const dispute = await tx.roamingDispute.create({
      data: {
        sessionRowId: row.id,
        userId: session.user.id,
        cdrId: row.cdr?.cdrId ?? null,
        reason,
        comment: comment || null,
      },
    });
    await writeAudit(tx, {
      actor: `user:${session.user.id}`,
      entity: "RoamingDispute",
      entityId: dispute.id,
      action: "roaming.dispute.opened",
      after: { sessionId: row.sessionId, cdrId: row.cdr?.cdrId ?? null, reason },
    });
    return dispute;
  });

  return { ok: true, id: created.id };
}
