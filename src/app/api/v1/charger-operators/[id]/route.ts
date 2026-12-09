// GET, PATCH /v1/charger-operators/{id} — карточка сети, ТЗ §28, O-7.
//
// Это то, что водитель видит на карточке пункта: имя сети, описание, сайт,
// логотип и как с ней связаться. До 2026-12-09 менять это могла только наша
// же страница кабинета.
//
// Цены здесь нет сознательно: §54 требует, чтобы смена цены оставляла
// версию, и у неё есть свой метод — `PUT /v1/partners/{id}/pricing`. Второй
// способ записать цену означал бы второе место, где можно забыть версию.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, notFound, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";
import { networkView, readMyNetwork } from "@/lib/cabinet/network-view";

const bodySchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
  websiteUrl: z.string().url().max(500).nullable().optional(),
  logoUrl: z.string().url().max(500).nullable().optional(),
  email: z.string().email().max(200).nullable().optional(),
  phone: z.string().max(50).nullable().optional(),
});

/** Пустая строка в карточке — это «не указано», а не значение. */
const nullify = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null || value.trim() === "" ? null : value;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const network = await readMyNetwork(id, actor.user.id);
  // Чужая сеть здесь не существует: подтверждать постороннему, что она есть,
  // — само по себе ответ.
  return network ? ok({ network }) : notFound();
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const operator = await prisma.chargerOperator.findUnique({
    where: { id },
    select: { claimedById: true },
  });
  if (!operator) return notFound();
  if (operator.claimedById !== actor.user.id) return fail("Not your network", 403);

  const updated = await prisma.chargerOperator.update({
    where: { id },
    data: {
      ...(parsed.data.displayName === undefined
        ? {}
        : { displayName: parsed.data.displayName }),
      ...(parsed.data.description === undefined
        ? {}
        : { description: nullify(parsed.data.description) }),
      ...(parsed.data.websiteUrl === undefined
        ? {}
        : { websiteUrl: nullify(parsed.data.websiteUrl) }),
      ...(parsed.data.logoUrl === undefined ? {} : { logoUrl: nullify(parsed.data.logoUrl) }),
      ...(parsed.data.email === undefined ? {} : { email: nullify(parsed.data.email) }),
      ...(parsed.data.phone === undefined ? {} : { phone: nullify(parsed.data.phone) }),
    },
    select: {
      id: true,
      slug: true,
      displayName: true,
      description: true,
      websiteUrl: true,
      logoUrl: true,
      email: true,
      phone: true,
      pricePerKwh: true,
      priceCurrency: true,
      priceUpdatedAt: true,
      _count: { select: { points: true } },
    },
  });

  return ok({ network: networkView(updated) });
}
