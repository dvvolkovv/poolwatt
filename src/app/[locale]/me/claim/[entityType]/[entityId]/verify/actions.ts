"use server";

// «Это мой объект», второй шаг: код из письма — ТЗ §12, §28.
//
// Правило живёт в `src/lib/claim/claim-service.ts`: его же зовёт
// `POST /v1/claims/verify`.

import { auth } from "@/lib/auth";
import { ClaimError, claimByCode } from "@/lib/claim/claim-service";
import type { ClaimEntityType } from "@prisma/client";

export type VerifyClaimInput = {
  entityType: ClaimEntityType;
  entityId: string;
  code: string;
};

export type VerifyClaimResult = { ok: boolean; formError?: string };

export async function verifyClaim(input: VerifyClaimInput): Promise<VerifyClaimResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  try {
    await claimByCode(session.user.id, input);
  } catch (err) {
    if (err instanceof ClaimError) return { ok: false, formError: err.message };
    throw err;
  }
  return { ok: true };
}
