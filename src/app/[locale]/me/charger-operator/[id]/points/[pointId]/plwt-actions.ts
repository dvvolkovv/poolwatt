"use server";

// Терминал станции — раздел 6 поручения 2026-12-15.
//
// Создать и остановить сессию PLWT может только вошедший персонал этого
// пункта. Без этого кто угодно наплодил бы сессий и QR на чужой станции, а
// каждый QR — это приглашение заблокировать PLWT на её счёт.
//
// Право спрашивается у `maySeePoint` — тем же вопросом, что задаёт сама
// страница пункта (§47). Копия правила разошлась бы с оригиналом в первую же
// неделю.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { maySeePoint } from "@/lib/cabinet/network-view";
import { plwtHoldsOpen } from "@/lib/exchange/gates";
import {
  MAX_SESSION_KWH,
  PlwtSessionError,
  createSession,
  plwtMinKwh,
  readSession,
  requestStop,
} from "@/lib/plwt/hold-service";
import { plwtQr } from "@/lib/plwt/session-ref";

export interface TerminalResult {
  ok: boolean;
  /** `forbidden` — не вошёл или чужой пункт; `closed` — гейт закрыт. */
  code?: "forbidden" | "closed" | "invalid" | "failed";
  formError?: string;
  session?: Record<string, unknown>;
  qr?: string;
}

const createSchema = z.object({
  pointId: z.string().min(1),
  connectorId: z.string().min(1),
  requestedKwh: z.number(),
});

const stopSchema = z.object({ sessionId: z.string().min(1) });

/** Вошедший человек, которому этот пункт — его пункт. Иначе `null`. */
async function staffOfPoint(pointId: string): Promise<{ id: string } | null> {
  const session = await auth();
  if (!session?.user) return null;

  const point = await prisma.acceptancePoint.findUnique({
    where: { id: pointId },
    select: { operatorId: true, operator: { select: { claimedById: true } } },
  });
  if (!point) return null;

  const allowed = await maySeePoint(
    point.operatorId,
    pointId,
    { id: session.user.id, role: session.user.role },
    point.operator.claimedById,
  );
  return allowed ? { id: session.user.id } : null;
}

export async function createPlwtSessionAction(input: unknown): Promise<TerminalResult> {
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, code: "invalid", formError: parsed.error.issues[0]?.message };
  }

  const staff = await staffOfPoint(parsed.data.pointId);
  if (!staff) return { ok: false, code: "forbidden", formError: "Not your point." };

  if (!plwtHoldsOpen()) return { ok: false, code: "closed" };

  try {
    const session = await createSession({
      pointId: parsed.data.pointId,
      connectorId: parsed.data.connectorId,
      requestedKwh: parsed.data.requestedKwh,
      actorUserId: staff.id,
    });
    revalidatePath(
      "/[locale]/me/charger-operator/[id]/points/[pointId]",
      "page",
    );
    return { ok: true, session: { ...session }, qr: qrFor(session.code, session.requestedKwh) };
  } catch (err) {
    return {
      ok: false,
      code: err instanceof PlwtSessionError ? "invalid" : "failed",
      formError: err instanceof Error ? err.message : "Could not create the session.",
    };
  }
}

export async function stopPlwtSessionAction(input: unknown): Promise<TerminalResult> {
  const parsed = stopSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, code: "invalid", formError: parsed.error.issues[0]?.message };
  }

  const session = await readSession(parsed.data.sessionId);
  if (!session) return { ok: false, code: "forbidden", formError: "No such session." };

  const staff = await staffOfPoint(session.pointId);
  if (!staff) return { ok: false, code: "forbidden", formError: "Not your point." };

  if (!plwtHoldsOpen()) return { ok: false, code: "closed" };

  try {
    const stopped = await requestStop({
      sessionId: session.id,
      reason: "button",
      actor: staff.id,
    });
    return { ok: true, session: { ...stopped } };
  } catch (err) {
    return {
      ok: false,
      code: err instanceof PlwtSessionError ? "invalid" : "failed",
      formError: err instanceof Error ? err.message : "Could not stop the session.",
    };
  }
}

/** Пределы терминала, чтобы страница и действие не разошлись в числах. */
export async function plwtTerminalLimits(): Promise<{
  open: boolean;
  minKwh: number;
  maxKwh: number;
}> {
  return { open: plwtHoldsOpen(), minKwh: plwtMinKwh(), maxKwh: MAX_SESSION_KWH };
}

function qrFor(code: string, requestedKwh: string): string {
  return plwtQr({
    station: process.env.PLWT_STATION_ADDRESS ?? "",
    code,
    kwh: Number(requestedKwh),
  });
}
