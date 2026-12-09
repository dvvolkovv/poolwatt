"use server";

// Отклик подрядчика на заявку — ТЗ §50, US-52.
//
// Правила живут в `src/lib/build/match-service.ts`: их же зовёт
// `POST /v1/build-requests/{id}/claims`. Здесь остались только разбор формы
// и обновление страниц.

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { expressInterestInputSchema } from "@/lib/build-request-claim-schema";
import {
  MatchError,
  expressContractorInterest,
  withdrawContractorClaim,
} from "@/lib/build/match-service";

export type ActionResult = {
  ok: boolean;
  claimId?: string;
  fieldErrors?: Record<string, string>;
  formError?: string;
};

export async function expressInterest(input: {
  buildRequestId: string;
  contractorId: string;
  message?: string;
}): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  const parsed = expressInterestInputSchema.safeParse({ message: input.message ?? "" });
  if (!parsed.success) {
    return {
      ok: false,
      fieldErrors: { message: parsed.error.issues[0]?.message ?? "invalid" },
    };
  }

  let claimId: string;
  try {
    const claim = await expressContractorInterest({
      buildRequestId: input.buildRequestId,
      contractorId: input.contractorId,
      userId: session.user.id,
      message: parsed.data.message ?? null,
    });
    claimId = claim.id;
  } catch (err) {
    if (err instanceof MatchError) return { ok: false, formError: err.message };
    throw err;
  }

  revalidatePath(`/[locale]/me/contractor/${input.contractorId}/requests`, "page");
  revalidatePath(`/[locale]/me/build-requests/${input.buildRequestId}`, "page");
  return { ok: true, claimId };
}

export async function withdrawClaim(input: {
  claimId: string;
  contractorId: string;
}): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  let buildRequestId: string;
  try {
    const claim = await withdrawContractorClaim({
      claimId: input.claimId,
      contractorId: input.contractorId,
      userId: session.user.id,
    });
    buildRequestId = claim.buildRequestId;
  } catch (err) {
    if (err instanceof MatchError) return { ok: false, formError: err.message };
    throw err;
  }

  revalidatePath(`/[locale]/me/contractor/${input.contractorId}/requests`, "page");
  revalidatePath(`/[locale]/me/build-requests/${buildRequestId}`, "page");
  return { ok: true, claimId: input.claimId };
}
