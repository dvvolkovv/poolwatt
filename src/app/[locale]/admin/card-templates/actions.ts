"use server";

// Шаблон карточки объекта из админки (этап 0 единого ТЗ: новый тип источника
// заводится здесь, а не правкой кода).
//
// ред. 7 §2 — строка журнала пишется в той же транзакции, что и правка
// шаблона: упала запись — поле не завелось.

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import {
  CardTemplateError,
  addCardField,
  removeCardField,
} from "@/lib/core/card-template-service";
import { prisma } from "@/lib/prisma";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";

export type ActionResult = { ok: true } | { ok: false; formError: string };

const KINDS = [
  "SOLAR",
  "WIND",
  "BIOGAS",
  "GEOTHERMAL",
  "HYDRO",
  "STORAGE",
  "HOUSEHOLD",
  "MIXED",
] as const;

const fieldSchema = z.object({
  kind: z.enum(KINDS),
  key: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(120),
  valueType: z.enum(["TEXT", "NUMBER", "INTEGER", "BOOLEAN", "SELECT"]),
  unit: z.string().trim().max(20).nullable(),
  options: z.array(z.string().trim().max(60)).max(30),
  required: z.boolean(),
});

async function asOperator<T>(
  run: (userId: string) => Promise<T>,
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, formError: "Operators only." };
  try {
    await run(session.user.id);
    revalidatePath("/[locale]/admin/card-templates", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof CardTemplateError) return { ok: false, formError: err.message };
    console.error("[card-templates] не сохранилось", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not save.") };
  }
}

export async function addFieldAction(input: unknown): Promise<ActionResult> {
  const parsed = fieldSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const { kind, ...field } = parsed.data;
  return asOperator(async (userId) => {
    const actor = await adminFromAction(userId);
    await prisma.$transaction(async (tx) => {
      const created = await addCardField(kind, field, tx);
      const row = await tx.cardTemplate.findUniqueOrThrow({ where: { id: created.id } });
      await recordAdminAction(
        {
          actor,
          action: "card-field.added",
          targetType: "CardTemplate",
          targetId: created.id,
          details: { kind, key: row.key },
          after: row,
        },
        tx,
      );
    });
  });
}

export async function removeFieldAction(id: string): Promise<ActionResult> {
  if (!id) return { ok: false, formError: "Invalid input." };
  return asOperator(async (userId) => {
    const actor = await adminFromAction(userId);
    await prisma.$transaction(async (tx) => {
      const before = await tx.cardTemplate.findUnique({ where: { id } });
      if (!before) throw new CardTemplateError("Такого поля нет");
      await removeCardField(id, tx);
      await recordAdminAction(
        {
          actor,
          action: "card-field.removed",
          targetType: "CardTemplate",
          targetId: id,
          details: { kind: before.kind, key: before.key },
          before,
        },
        tx,
      );
    });
  });
}
