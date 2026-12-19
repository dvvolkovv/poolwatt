"use server";

// Продавец издаёт новую версию своей ставки кэшбэка.
//
// Права те же, что у остальных страниц кабинета сети: править ставку может
// только тот, кто сеть забрал. Чужая сеть для него не существует — ответ тот
// же, что у страницы: «такой сети нет».

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { OfferRejectedError, publishOffer } from "@/lib/loyalty/offer-service";
import type { CashbackLevel } from "@/lib/loyalty/cashback-split";

export type OfferActionResult = { ok: boolean; error?: string };

function parseLevels(raw: string): CashbackLevel[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new OfferRejectedError("Ступени не разобраны");
  }
  if (!Array.isArray(parsed)) throw new OfferRejectedError("Ступени не разобраны");

  return parsed.map((row) => {
    const item = row as { minVolumeKwh?: unknown; ratePct?: unknown };
    const volume = Number(String(item.minVolumeKwh ?? "").replace(",", "."));
    const rate = Number(String(item.ratePct ?? "").replace(",", "."));
    if (!Number.isFinite(volume) || !Number.isFinite(rate)) {
      throw new OfferRejectedError("В ступени стоит не число");
    }
    return { minVolumeKwh: volume, ratePct: rate };
  });
}

export async function saveCashbackOffer(
  operatorId: string,
  form: FormData,
): Promise<OfferActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, error: "Нужен вход" };

  const operator = await prisma.chargerOperator.findUnique({
    where: { id: operatorId },
    select: { id: true, claimedById: true },
  });
  if (!operator || operator.claimedById !== session.user.id) {
    return { ok: false, error: "Такой сети нет" };
  }

  try {
    const levels = parseLevels(String(form.get("levels") ?? "[]"));
    await publishOffer({
      seller: { operatorId },
      nomenclature: String(form.get("nomenclature") ?? ""),
      levels,
      authoredBy: `user:${session.user.id}`,
      note: String(form.get("note") ?? "").trim() || null,
    });
  } catch (err) {
    if (err instanceof OfferRejectedError) return { ok: false, error: err.message };
    throw err;
  }

  revalidatePath(`/me/charger-operator/${operatorId}/cashback`);
  return { ok: true };
}
