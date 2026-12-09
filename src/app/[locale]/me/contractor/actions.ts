"use server";

// Кабинет подрядчика, кнопки страницы — ТЗ §50, US-52.
//
// Правила и набор полей живут в `src/lib/contractors/contractor-service.ts`:
// их же зовут методы `/v1/contractors`. Здесь остались подписи под полями
// формы и обновление страниц.

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import type { ContractorInput } from "@/lib/contractor-schema";
import {
  ContractorError,
  createContractor as createService,
  updateContractor as updateService,
  withdrawContractor as withdrawService,
} from "@/lib/contractors/contractor-service";

export type ActionResult = {
  ok: boolean;
  id?: string;
  fieldErrors?: Record<string, string>;
  formError?: string;
};

/** Ошибка сервиса приходит как «поле: текст», если она про поле. */
function toResult(err: ContractorError): ActionResult {
  const match = /^([a-zA-Z0-9]+): (.+)$/.exec(err.message);
  return match
    ? { ok: false, fieldErrors: { [match[1]]: match[2] } }
    : { ok: false, formError: err.message };
}

export async function createContractor(input: ContractorInput): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  try {
    const created = await createService(session.user.id, input);
    revalidatePath("/[locale]/me/contractor", "page");
    return { ok: true, id: created.id };
  } catch (err) {
    if (err instanceof ContractorError) return toResult(err);
    throw err;
  }
}

export async function updateContractor(
  id: string,
  input: ContractorInput,
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  try {
    await updateService(id, session.user.id, input);
    revalidatePath("/[locale]/me/contractor", "page");
    revalidatePath(`/[locale]/me/contractor/${id}`, "page");
    return { ok: true, id };
  } catch (err) {
    if (err instanceof ContractorError) return toResult(err);
    throw err;
  }
}

export async function withdrawContractor(id: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated" };

  try {
    await withdrawService(id, session.user.id);
    revalidatePath("/[locale]/me/contractor", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof ContractorError) return { ok: false, formError: err.message };
    throw err;
  }
}
