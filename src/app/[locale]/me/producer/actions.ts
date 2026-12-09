"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import {
  ProducerCardError,
  saveProducerCard,
  saveProducerProfile,
  unlinkProducerClaim,
} from "@/lib/producers/producer-card";
import { prisma } from "@/lib/prisma";

export type ActionResult = {
  ok: boolean;
  fieldErrors?: Record<string, string>;
  formError?: string;
};

async function assertOwner(producerId: string): Promise<
  | { ok: true; userId: string; handle: string }
  | { ok: false; result: ActionResult }
> {
  const session = await auth();
  if (!session?.user) {
    return { ok: false, result: { ok: false, formError: "Not authenticated." } };
  }
  const producer = await prisma.producer.findUnique({
    where: { id: producerId },
    select: { claimedById: true, handle: true },
  });
  if (!producer) {
    return { ok: false, result: { ok: false, formError: "Producer not found." } };
  }
  if (producer.claimedById !== session.user.id) {
    return { ok: false, result: { ok: false, formError: "Not authorized." } };
  }
  return { ok: true, userId: session.user.id, handle: producer.handle };
}

const cardSchema = z.object({
  producerId: z.string().min(1),
  displayName: z.string().min(1, "Display name is required.").max(120),
  bio: z.string().max(1000).optional(),
  logoUrl: z.string().url().or(z.literal("")).optional(),
  websiteUrl: z.string().url().or(z.literal("")).optional(),
  twitterUrl: z.string().url().or(z.literal("")).optional(),
});

export type UpdateProducerCardInput = z.input<typeof cardSchema>;

export async function updateProducerCard(input: UpdateProducerCardInput): Promise<ActionResult> {
  const parsed = cardSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0]?.toString();
      if (key) fieldErrors[key] = issue.message;
    }
    return { ok: false, fieldErrors };
  }
  const owner = await assertOwner(parsed.data.producerId);
  if (!owner.ok) return owner.result;

  const { producerId, ...card } = parsed.data;
  try {
    await saveProducerCard(producerId, owner.userId, card);
  } catch (err) {
    if (err instanceof ProducerCardError) return { ok: false, formError: err.message };
    throw err;
  }

  revalidatePath(`/[locale]/p/${owner.handle}`, "page");
  return { ok: true };
}

const profileSchema = z.object({
  producerId: z.string().min(1),
  description: z.string().max(2000).optional(),
  founded: z.number().int().min(1800).max(new Date().getFullYear() + 1).optional().nullable(),
  employees: z.string().max(50).optional(),
  website: z.string().url().or(z.literal("")).optional(),
  email: z.string().email().or(z.literal("")).optional(),
  phone: z.string().max(50).optional(),
  address: z.string().max(500).optional(),
  ceo: z.string().max(100).optional(),
  stockTicker: z.string().max(20).optional(),
});

export type UpdateProducerProfileInput = z.input<typeof profileSchema>;

export async function updateProducerProfile(input: UpdateProducerProfileInput): Promise<ActionResult> {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0]?.toString();
      if (key) fieldErrors[key] = issue.message;
    }
    return { ok: false, fieldErrors };
  }
  const owner = await assertOwner(parsed.data.producerId);
  if (!owner.ok) return owner.result;

  const { producerId, ...profile } = parsed.data;
  try {
    await saveProducerProfile(producerId, owner.userId, profile);
  } catch (err) {
    if (err instanceof ProducerCardError) return { ok: false, formError: err.message };
    throw err;
  }

  revalidatePath(`/[locale]/p/${owner.handle}`, "page");
  return { ok: true };
}

export type UnlinkClaimInput = { producerId: string };

export async function unlinkClaim(input: UnlinkClaimInput): Promise<ActionResult> {
  const owner = await assertOwner(input.producerId);
  if (!owner.ok) return owner.result;

  await unlinkProducerClaim(input.producerId, owner.userId);

  revalidatePath(`/[locale]/p/${owner.handle}`, "page");
  return { ok: true };
}
