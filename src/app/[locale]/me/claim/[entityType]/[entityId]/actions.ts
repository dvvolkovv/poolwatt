"use server";

// «Это мой объект», первый шаг — ТЗ §12, §28.
//
// Правило живёт в `src/lib/claim/claim-service.ts`: его же зовёт
// `POST /v1/claims`.

import { auth } from "@/lib/auth";
import { ClaimError, requestClaim } from "@/lib/claim/claim-service";
import type { ClaimEntityType } from "@prisma/client";

export type SubmitClaimInput = {
  entityType: ClaimEntityType;
  entityId: string;
  email: string;
  locale: string;
};

export type SubmitClaimResult = {
  ok: boolean;
  fieldErrors?: Record<string, string>;
  formError?: string;
};

export async function submitClaim(input: SubmitClaimInput): Promise<SubmitClaimResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  try {
    await requestClaim(session.user.id, input);
  } catch (err) {
    if (err instanceof ClaimError) {
      // «поле: текст» — подпись под полем формы, остальное — общая ошибка.
      const match = /^([a-zA-Z0-9]+): (.+)$/.exec(err.message);
      return match
        ? { ok: false, fieldErrors: { [match[1]]: match[2] } }
        : { ok: false, formError: err.message };
    }
    throw err;
  }
  return { ok: true };
}
