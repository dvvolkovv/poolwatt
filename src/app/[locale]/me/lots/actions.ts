"use server";

// Выставить лот — этап 4 единого ТЗ, сторона продавца.
//
// Окно собирается из даты и двух часов, а не из строки времени: так его нельзя
// задать на половину интервала, а зона с часовым интервалом не примет окно
// «с 18:20». Проверки объёма и пересечения окон — в службе, здесь только
// разбор формы.

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";
import { LotError, cancelLot, createLot } from "@/lib/storage/lot-service";

export type LotActionResult = { ok: true } | { ok: false; formError: string };

const schema = z.object({
  zoneId: z.string().min(1),
  /** Сутки окна, ISO-дата: «2026-12-19». */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  fromHour: z.number().int().min(0).max(23),
  toHour: z.number().int().min(1).max(24),
  offeredKwh: z.number().positive().max(1_000_000),
  pricePerKwh: z.number().positive().max(99.9999),
});

export async function createLotAction(input: unknown): Promise<LotActionResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  const { date, fromHour, toHour } = parsed.data;
  if (toHour <= fromHour) {
    return { ok: false, formError: "Окно поставки пустое: конец не позже начала" };
  }

  const windowStart = new Date(`${date}T${String(fromHour).padStart(2, "0")}:00:00.000Z`);
  const windowEnd = new Date(`${date}T00:00:00.000Z`);
  windowEnd.setUTCHours(toHour);
  if (Number.isNaN(windowStart.getTime()) || Number.isNaN(windowEnd.getTime())) {
    return { ok: false, formError: "Не разобрать окно поставки" };
  }

  try {
    await createLot(session.user.id, {
      zoneId: parsed.data.zoneId,
      windowStart,
      windowEnd,
      offeredKwh: parsed.data.offeredKwh,
      pricePerKwh: parsed.data.pricePerKwh,
    });
    revalidatePath("/[locale]/me/lots", "page");
    revalidatePath("/[locale]/wholesale", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof LotError) return { ok: false, formError: err.message };
    console.error("[lots] лот не создан", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not save.") };
  }
}

export async function cancelLotAction(lotId: unknown): Promise<LotActionResult> {
  const parsed = z.string().min(1).safeParse(lotId);
  if (!parsed.success) return { ok: false, formError: "Invalid input." };

  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  try {
    await cancelLot(session.user.id, parsed.data);
    revalidatePath("/[locale]/me/lots", "page");
    revalidatePath("/[locale]/wholesale", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof LotError) return { ok: false, formError: err.message };
    console.error("[lots] лот не отменён", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not cancel.") };
  }
}
