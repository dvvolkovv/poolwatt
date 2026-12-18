"use server";

// Operator decision on a listing application — ТЗ §15 PATCH
// /v1/listing-applications/{id}/decision, US-02. Shares the service with the
// REST route so both paths apply the same side effects (KYB, IBAN, assets).

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { ListingError, decideApplication } from "@/lib/exchange/listing-service";
import { ScreeningError, recordScreening } from "@/lib/exchange/screening";
import { sendListingDecisionToOwner } from "@/lib/resend-listing";
import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

export type DecisionResult =
  | { ok: true; status: string; accountId: string | null; promotedAssets: number }
  | { ok: false; formError: string };

const schema = z
  .object({
    applicationId: z.string().min(1),
    approve: z.boolean(),
    comment: z.string().max(2000).optional().nullable(),
    screeningNote: z.string().max(2000).optional().nullable(),
  })
  .refine((v) => v.approve || Boolean(v.comment?.trim()), {
    message: "A rejection requires a comment.",
    path: ["comment"],
  });

export async function decideListing(input: unknown): Promise<DecisionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, formError: "Operator role required." };

  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid decision." };
  }

  try {
    const before = await prisma.listingApplication.findUnique({
      where: { id: parsed.data.applicationId },
    });
    const actor = await adminFromAction(session.user.id);
    // Строка журнала теперь идёт в транзакции решения: не легла — нет и
    // решения. Письмо по-прежнему уходит после фиксации.
    const result = await decideApplication(
      {
        applicationId: parsed.data.applicationId,
        reviewerId: session.user.id,
        approve: parsed.data.approve,
        comment: parsed.data.comment ?? null,
        screeningNote: parsed.data.screeningNote ?? null,
      },
      (tx, decision) =>
        recordAdminAction(
          {
            actor,
            action: "listing.decided",
            targetType: "ListingApplication",
            targetId: parsed.data.applicationId,
            before,
            after: decision.application,
            details: {
              approve: parsed.data.approve,
              accountId: decision.accountId,
              promotedAssets: decision.promotedAssets,
            },
          },
          tx,
        ),
    );
    // US-02 — the producer must learn the decision and its comment.
    await sendListingDecisionToOwner({
      applicationId: parsed.data.applicationId,
      ownerUserId: result.ownerUserId,
      approved: parsed.data.approve,
      comment: parsed.data.comment ?? null,
    });
    revalidatePath("/[locale]/admin/listings", "page");
    return {
      ok: true,
      status: result.application.status,
      accountId: result.accountId,
      promotedAssets: result.promotedAssets,
    };
  } catch (err) {
    if (err instanceof ListingError) return { ok: false, formError: err.message };
    return { ok: false, formError: err instanceof Error ? err.message : "Decision failed." };
  }
}


export type ScreeningResultOut = { ok: true } | { ok: false; formError: string };

const screeningSchema = z.object({
  companyId: z.string().min(1),
  kind: z.enum(["KYB", "SANCTIONS", "ADVERSE_MEDIA"]),
  result: z.enum(["CLEAR", "HIT", "INCONCLUSIVE"]),
  evidence: z.string().max(2000),
});

/** US-02 — the operator's own KYB / sanctions verdict goes on file. */
export async function recordScreeningCheck(input: unknown): Promise<ScreeningResultOut> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, formError: "Operator role required." };

  const parsed = screeningSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid check." };
  }

  try {
    const actor = await adminFromAction(session.user.id);
    // Служба принимает клиент транзакции, поэтому проверка и строка журнала
    // ложатся вместе: вердикт KYB без следа ред. 7 §2 не допускает.
    await prisma.$transaction(async (tx) => {
      const check = await recordScreening(
        {
          companyId: parsed.data.companyId,
          kind: parsed.data.kind,
          result: parsed.data.result,
          // Written by hand until a provider is contracted (see screening.ts).
          provider: "manual",
          evidence: parsed.data.evidence,
          checkedById: session.user.id,
        },
        tx,
      );
      await recordAdminAction(
        {
          actor,
          action: "screening.recorded",
          targetType: "ScreeningCheck",
          targetId: check.id,
          after: check,
        },
        tx,
      );
    });
    revalidatePath("/[locale]/admin/listings/[id]", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof ScreeningError) return { ok: false, formError: err.message };
    return { ok: false, formError: err instanceof Error ? err.message : "Save failed." };
  }
}
