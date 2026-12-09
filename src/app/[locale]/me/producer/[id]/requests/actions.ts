"use server";

// Отклик производителя на заявку — ТЗ §50, US-52.
//
// Правила — в `src/lib/build/match-service.ts`, там же, где подрядчик: это
// одно и то же действие с двух сторон. Их зовёт и
// `POST /v1/build-requests/{id}/claims`.

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import {
  MatchError,
  expressProducerInterest as expressInterest,
  withdrawProducerClaim as withdrawClaim,
} from "@/lib/build/match-service";

export type ActionResult = {
  ok: boolean;
  claimId?: string;
  fieldErrors?: Record<string, string>;
  formError?: string;
};

export async function expressProducerInterest(input: {
  buildRequestId: string;
  producerId: string;
  message?: string;
}): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  let claimId: string;
  try {
    const claim = await expressInterest({
      buildRequestId: input.buildRequestId,
      producerId: input.producerId,
      userId: session.user.id,
      message: input.message ?? null,
    });
    claimId = claim.id;
  } catch (err) {
    if (err instanceof MatchError) {
      // Слишком длинная записка — это подпись под полем, а не общая ошибка.
      if (/max 2000/.test(err.message)) {
        return { ok: false, fieldErrors: { message: "Too long (max 2000)" } };
      }
      return { ok: false, formError: err.message };
    }
    throw err;
  }

  revalidatePath(`/[locale]/me/producer/${input.producerId}/requests`, "page");
  revalidatePath(`/[locale]/me/build-requests/${input.buildRequestId}`, "page");
  return { ok: true, claimId };
}

export async function withdrawProducerClaim(input: {
  claimId: string;
  producerId: string;
}): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  let buildRequestId: string;
  try {
    const claim = await withdrawClaim({
      claimId: input.claimId,
      producerId: input.producerId,
      userId: session.user.id,
    });
    buildRequestId = claim.buildRequestId;
  } catch (err) {
    if (err instanceof MatchError) return { ok: false, formError: err.message };
    throw err;
  }

  revalidatePath(`/[locale]/me/producer/${input.producerId}/requests`, "page");
  revalidatePath(`/[locale]/me/build-requests/${buildRequestId}`, "page");
  return { ok: true, claimId: input.claimId };
}
