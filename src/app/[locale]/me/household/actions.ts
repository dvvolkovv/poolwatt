"use server";

// Кабинет дома (этап 2 единого ТЗ): регистрация участника и его объекты.

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { AssetError } from "@/lib/exchange/asset-service";
import {
  HouseholdError,
  addHouseholdAsset,
  registerHousehold,
} from "@/lib/household/household-service";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";

export type HouseholdActionResult = { ok: true } | { ok: false; formError: string };

const registerSchema = z.object({
  label: z.string().trim().min(2).max(120),
  country: z.string().trim().length(2),
  address: z.string().trim().min(4).max(300),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  gridZoneId: z.string().min(1),
});

const assetSchema = z.object({
  kind: z.enum(["SOLAR", "STORAGE", "HOUSEHOLD"]),
  name: z.string().trim().min(2).max(160),
  capacityKw: z.number().positive().max(1000),
  storageKwh: z.number().positive().max(10_000).nullable(),
});

async function asUser<T>(
  run: (userId: string) => Promise<T>,
): Promise<HouseholdActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };
  try {
    await run(session.user.id);
    revalidatePath("/[locale]/me/household", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof HouseholdError || err instanceof AssetError) {
      return { ok: false, formError: err.message };
    }
    console.error("[household] не сохранилось", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not save.") };
  }
}

export async function registerHouseholdAction(
  input: unknown,
): Promise<HouseholdActionResult> {
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  return asUser((userId) => registerHousehold({ ...parsed.data, userId }));
}

export async function addHouseholdAssetAction(
  input: unknown,
): Promise<HouseholdActionResult> {
  const parsed = assetSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  return asUser((userId) => addHouseholdAsset(userId, parsed.data));
}
