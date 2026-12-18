"use server";

// Покупка лота из браузера — этап 4 единого ТЗ. Тот же путь, что у API:
// служба одна, и ключ идемпотентности ставится на одно намерение, а не на
// нажатие, чтобы двойной клик не купил два лота.

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";
import { LotError, buyLot } from "@/lib/storage/lot-service";

export type BuyLotResult = { ok: true } | { ok: false; formError: string };

const schema = z.object({
  lotId: z.string().min(1),
  purpose: z.string().trim().max(200).nullable(),
  /** Один ключ на одно намерение: его заводит страница, а не сервер. */
  intentKey: z.string().min(8).max(190),
});

export async function buyLotAction(input: unknown): Promise<BuyLotResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  try {
    await buyLot(session.user.id, parsed.data.lotId, {
      purpose: parsed.data.purpose,
      idempotencyKey: `web:${parsed.data.intentKey || randomUUID()}`,
    });
    revalidatePath("/[locale]/wholesale", "page");
    revalidatePath("/[locale]/me/lots", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof LotError) return { ok: false, formError: err.message };
    console.error("[lots] покупка не прошла", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not buy.") };
  }
}
