"use server";

// §21 — то, что председатель делает со своей страницы: правит паи, созывает и
// закрывает собрание, проводит выплату. Правила живут в сервисах
// (`coop-service.ts`, `coop-payout-service.ts`) — здесь только перенос
// значений формы туда и обратно, как в остальных кабинетах.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { closeMeeting, openMeeting, updateMemberShares } from "@/lib/exchange/coop-service";
import {
  createPayout,
  previewPayout,
  settlePayout,
  type PayoutPreview,
} from "@/lib/exchange/coop-payout-service";

export type ChairResult = { ok: true } | { ok: false; formError: string };

function refresh() {
  revalidatePath("/[locale]/me/coop/[id]/chair", "page");
  revalidatePath("/[locale]/me/coop/[id]", "page");
}

async function chair(): Promise<{ userId: string } | { formError: string }> {
  const session = await auth();
  if (!session?.user) return { formError: "Not authenticated." };
  return { userId: session.user.id };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : "Could not do that.";
}

const sharesSchema = z.object({
  coopId: z.string().min(1),
  memberId: z.string().min(1),
  shares: z.number().int().min(0).max(1_000_000),
});

export async function updateSharesAction(input: unknown): Promise<ChairResult> {
  const who = await chair();
  if ("formError" in who) return { ok: false, formError: who.formError };
  const parsed = sharesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, formError: "Invalid input." };

  try {
    await updateMemberShares({ ...parsed.data, userId: who.userId });
    refresh();
    return { ok: true };
  } catch (err) {
    return { ok: false, formError: message(err) };
  }
}

const meetingSchema = z.object({
  coopId: z.string().min(1),
  question: z.string().trim().min(3).max(500),
  options: z.array(z.string().trim().min(1).max(200)).min(2).max(20),
  closesAt: z.string().min(4),
});

export async function openMeetingAction(input: unknown): Promise<ChairResult> {
  const who = await chair();
  if ("formError" in who) return { ok: false, formError: who.formError };
  const parsed = meetingSchema.safeParse(input);
  if (!parsed.success) return { ok: false, formError: "Invalid input." };

  try {
    await openMeeting({
      coopId: parsed.data.coopId,
      userId: who.userId,
      question: parsed.data.question,
      options: parsed.data.options,
      closesAt: new Date(parsed.data.closesAt),
    });
    refresh();
    return { ok: true };
  } catch (err) {
    return { ok: false, formError: message(err) };
  }
}

export async function closeMeetingAction(input: unknown): Promise<ChairResult> {
  const who = await chair();
  if ("formError" in who) return { ok: false, formError: who.formError };
  const parsed = z
    .object({ coopId: z.string().min(1), voteId: z.string().min(1) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, formError: "Invalid input." };

  try {
    await closeMeeting({ ...parsed.data, userId: who.userId });
    refresh();
    return { ok: true };
  } catch (err) {
    return { ok: false, formError: message(err) };
  }
}

export type PreviewResult =
  | { ok: true; preview: PayoutPreview }
  | { ok: false; formError: string };

export async function previewPayoutAction(input: unknown): Promise<PreviewResult> {
  const who = await chair();
  if ("formError" in who) return { ok: false, formError: who.formError };
  const parsed = z
    .object({ coopId: z.string().min(1), amount: z.number().positive().max(100_000_000) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, formError: "Invalid input." };

  try {
    const preview = await previewPayout({ ...parsed.data, userId: who.userId });
    return { ok: true, preview };
  } catch (err) {
    return { ok: false, formError: message(err) };
  }
}

const payoutSchema = z.object({
  coopId: z.string().min(1),
  periodStart: z.string().min(4),
  periodEnd: z.string().min(4),
  amount: z.number().positive().max(100_000_000),
  note: z.string().trim().max(500).optional().nullable(),
  // §15 — один ключ на одно намерение: двойное нажатие выплачивает один раз.
  idempotencyKey: z.string().min(8).max(190),
});

export async function createPayoutAction(input: unknown): Promise<ChairResult> {
  const who = await chair();
  if ("formError" in who) return { ok: false, formError: who.formError };
  const parsed = payoutSchema.safeParse(input);
  if (!parsed.success) return { ok: false, formError: "Invalid input." };

  try {
    await createPayout({
      coopId: parsed.data.coopId,
      userId: who.userId,
      periodStart: new Date(parsed.data.periodStart),
      periodEnd: new Date(parsed.data.periodEnd),
      amount: parsed.data.amount,
      note: parsed.data.note ?? null,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    refresh();
    return { ok: true };
  } catch (err) {
    return { ok: false, formError: message(err) };
  }
}

export async function settlePayoutAction(input: unknown): Promise<ChairResult> {
  const who = await chair();
  if ("formError" in who) return { ok: false, formError: who.formError };
  const parsed = z
    .object({ coopId: z.string().min(1), payoutId: z.string().min(1) })
    .safeParse(input);
  if (!parsed.success) return { ok: false, formError: "Invalid input." };

  try {
    await settlePayout({ ...parsed.data, userId: who.userId });
    refresh();
    return { ok: true };
  } catch (err) {
    return { ok: false, formError: message(err) };
  }
}
