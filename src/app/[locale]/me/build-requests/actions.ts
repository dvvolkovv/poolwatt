"use server";

// Заявка о строительстве, кнопки страницы — ТЗ §50, US-52.
//
// Правила живут в `src/lib/build/request-service.ts` (сама заявка) и
// `src/lib/build/match-service.ts` (отклики): их же зовут методы
// `/v1/build-requests`. Здесь остались разбор формы, подписи под полями и
// обновление страниц.

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import type { BuildRequestInput } from "@/lib/build-request-schema";
import { RequestError, cancelRequest, createRequest, updateRequest } from "@/lib/build/request-service";
import {
  MatchError,
  acceptContractorClaim,
  acceptProducerClaim as acceptProducerClaimService,
} from "@/lib/build/match-service";

export type ActionResult = {
  ok: boolean;
  id?: string;
  fieldErrors?: Record<string, string>;
  formError?: string;
};

/** Ошибка сервиса приходит как «поле: текст», если она про поле. */
function toResult(err: RequestError): ActionResult {
  const match = /^([a-zA-Z0-9]+): (.+)$/.exec(err.message);
  return match
    ? { ok: false, fieldErrors: { [match[1]]: match[2] } }
    : { ok: false, formError: err.message };
}

function refresh(id?: string) {
  revalidatePath("/[locale]/me/build-requests", "page");
  if (id) revalidatePath(`/[locale]/me/build-requests/${id}`, "page");
}

export async function createBuildRequest(input: BuildRequestInput): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  try {
    const created = await createRequest(session.user.id, input);
    refresh();
    return { ok: true, id: created.id };
  } catch (err) {
    if (err instanceof RequestError) return toResult(err);
    throw err;
  }
}

export async function updateBuildRequest(
  id: string,
  input: BuildRequestInput,
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  try {
    await updateRequest(id, session.user.id, input);
    refresh(id);
    return { ok: true, id };
  } catch (err) {
    if (err instanceof RequestError) return toResult(err);
    throw err;
  }
}

export async function cancelBuildRequest(id: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  try {
    await cancelRequest(id, session.user.id);
    refresh(id);
    return { ok: true, id };
  } catch (err) {
    if (err instanceof RequestError) return { ok: false, formError: err.message };
    throw err;
  }
}

export async function acceptClaim(claimId: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  try {
    const claim = await acceptContractorClaim(claimId, session.user.id);
    revalidatePath(`/[locale]/me/build-requests/${claim.buildRequestId}`, "page");
    revalidatePath(`/[locale]/me/contractor/[id]/requests`, "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof MatchError) return { ok: false, formError: err.message };
    throw err;
  }
}

export async function acceptProducerClaim(input: {
  buildRequestId: string;
  claimId: string;
}): Promise<{ ok: boolean; formError?: string }> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  try {
    await acceptProducerClaimService(input.claimId, session.user.id);
    revalidatePath(`/[locale]/me/build-requests/${input.buildRequestId}`, "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof MatchError) return { ok: false, formError: err.message };
    throw err;
  }
}
