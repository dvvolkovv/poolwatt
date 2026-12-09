"use server";

// The point wizard's server side — ТЗ §29, US-24.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import {
  createDraftPoint,
  missingRequiredFields,
  savePointStep,
  submitPointForReview,
  type StepName,
} from "@/lib/points/point-service";
import { sendPointSubmittedToAdmin } from "@/lib/points/point-mail";
import { stepSchema } from "@/lib/points/point-step-schema";

export type ActionResult = { ok: true } | { ok: false; formError: string };

const createSchema = z.object({
  operatorId: z.string().min(1),
  type: z.enum(["CHARGING_STATION", "POWERBANK", "GENERATION", "MIXED"]),
  name: z.string().trim().min(2).max(160),
});

export async function createPoint(
  input: unknown,
): Promise<{ ok: true; pointId: string } | { ok: false; formError: string }> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  try {
    const point = await createDraftPoint(
      parsed.data.operatorId,
      session.user.id,
      parsed.data.type,
      parsed.data.name,
    );
    revalidatePath("/[locale]/me/charger-operator/[id]/points", "page");
    return { ok: true, pointId: point.id };
  } catch (err) {
    return { ok: false, formError: err instanceof Error ? err.message : "Could not create." };
  }
}

export async function savePoint(input: unknown): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  const parsed = stepSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  try {
    await savePointStep(
      parsed.data.pointId,
      session.user.id,
      parsed.data.step as StepName,
      parsed.data.payload,
    );
    revalidatePath("/[locale]/me/charger-operator/[id]/points/[pointId]", "page");
    return { ok: true };
  } catch (err) {
    return { ok: false, formError: err instanceof Error ? err.message : "Could not save." };
  }
}

export async function submitPoint(pointId: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  try {
    const missing = await missingRequiredFields(pointId);
    if (missing.length > 0) {
      return { ok: false, formError: `Required fields are still missing: ${missing.join(", ")}` };
    }
    const point = await submitPointForReview(pointId, session.user.id);
    // §4 — the operator learns there is something to review; mail never fails
    // the form.
    await sendPointSubmittedToAdmin({ pointId: point.id, name: point.name });
    revalidatePath("/[locale]/me/charger-operator/[id]/points/[pointId]", "page");
    return { ok: true };
  } catch (err) {
    return { ok: false, formError: err instanceof Error ? err.message : "Could not submit." };
  }
}
