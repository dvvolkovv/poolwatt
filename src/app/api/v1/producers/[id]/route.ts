// PATCH /v1/producers/{id} — ТЗ §12, US-02, O-7.
//
// Карточка объекта на бирже: имя, описание, логотип, ссылки — и профиль
// (с какого года, кто руководит, чем занимается). Одним запросом, потому что
// человек правит их на одной странице.
//
// До этого прогона карточка правилась только серверным действием нашей
// страницы: производитель с сайтом не мог обновить описание из своей CMS.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import {
  ProducerCardError,
  saveProducerCard,
  saveProducerProfile,
} from "@/lib/producers/producer-card";
import { prisma } from "@/lib/prisma";

const cardKeys = ["displayName", "bio", "logoUrl", "websiteUrl", "twitterUrl"] as const;
const profileKeys = [
  "description",
  "founded",
  "employees",
  "website",
  "email",
  "phone",
  "address",
  "ceo",
  "stockTicker",
] as const;

const url = z.string().url().or(z.literal("")).nullable().optional();

const bodySchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  bio: z.string().max(1000).nullable().optional(),
  logoUrl: url,
  websiteUrl: url,
  twitterUrl: url,
  description: z.string().max(2000).nullable().optional(),
  founded: z
    .number()
    .int()
    .min(1800)
    .max(new Date().getFullYear() + 1)
    .nullable()
    .optional(),
  employees: z.string().max(50).nullable().optional(),
  website: z.string().url().or(z.literal("")).nullable().optional(),
  email: z.string().email().or(z.literal("")).nullable().optional(),
  phone: z.string().max(50).nullable().optional(),
  address: z.string().max(500).nullable().optional(),
  ceo: z.string().max(100).nullable().optional(),
  stockTicker: z.string().max(20).nullable().optional(),
});

function pick<K extends readonly string[]>(body: Record<string, unknown>, keys: K) {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (body[key] !== undefined) out[key] = body[key];
  return out;
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data as Record<string, unknown>;
  const card = pick(body, cardKeys);
  const profile = pick(body, profileKeys);
  if (Object.keys(card).length === 0 && Object.keys(profile).length === 0) {
    return fail("Nothing to change", 400);
  }

  const { id } = await params;
  try {
    if (Object.keys(card).length > 0) await saveProducerCard(id, user.id, card);
    if (Object.keys(profile).length > 0) await saveProducerProfile(id, user.id, profile);
  } catch (err) {
    if (err instanceof ProducerCardError) return fail(err.message, 404);
    throw err;
  }

  const producer = await prisma.producer.findUniqueOrThrow({
    where: { id },
    include: { profile: true },
  });
  return ok({
    producer: {
      id: producer.id,
      handle: producer.handle,
      displayName: producer.displayName,
      bio: producer.bio,
      logoUrl: producer.logoUrl,
      websiteUrl: producer.websiteUrl,
      twitterUrl: producer.twitterUrl,
      profile: producer.profile
        ? {
            description: producer.profile.description,
            founded: producer.profile.founded,
            employees: producer.profile.employees,
            website: producer.profile.website,
            email: producer.profile.email,
            phone: producer.profile.phone,
            address: producer.profile.address,
            ceo: producer.profile.ceo,
            stockTicker: producer.profile.stockTicker,
          }
        : null,
    },
  });
}
