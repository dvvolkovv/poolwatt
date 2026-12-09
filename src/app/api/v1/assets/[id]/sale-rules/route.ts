// GET, PUT /v1/assets/{id}/sale-rules — ТЗ §30, US-26, O-7.
//
// Правила продажи объекта: ниже какой цены не продавать и как делить
// выработку между рынком, накопителем и собственным потреблением. Три доли
// обязаны складываться в сто — это проверяет сервис, и второго места, где
// это можно забыть, быть не должно.
//
// До этого прогона правила ставились только с пульта в нашем браузере:
// производитель с домашней автоматикой не мог поднять порог цены на вечер.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { domainError, forbidden, notFound, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { updateSaleRules } from "@/lib/exchange/asset-service";
import { num } from "@/lib/exchange/decimal";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string }> };

/** Объект и его владелец: правила объекта — дело компании, которая им владеет. */
async function ownedAsset(assetId: string, userId: string, isAdmin: boolean) {
  const asset = await prisma.asset.findUnique({
    where: { id: assetId },
    include: { company: { select: { ownerUserId: true } } },
  });
  if (!asset) return { error: notFound("Asset not found") };
  if (asset.company.ownerUserId !== userId && !isAdmin) return { error: forbidden() };
  return { asset };
}

export async function GET(_req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const found = await ownedAsset(id, user.id, user.role === "ADMIN");
  if ("error" in found) return found.error;
  const a = found.asset;

  return ok({
    rules: {
      minSalePrice: a.minSalePrice == null ? null : num(a.minSalePrice),
      shareToMarketPct: a.shareToMarketPct,
      shareToStoragePct: a.shareToStoragePct,
      shareToSelfPct: a.shareToSelfPct,
      reserveSocPct: a.reserveSocPct,
    },
  });
}

const bodySchema = z.object({
  minSalePrice: z.number().min(0).max(100).nullable().optional(),
  shareToMarketPct: z.number().int().min(0).max(100),
  shareToStoragePct: z.number().int().min(0).max(100),
  shareToSelfPct: z.number().int().min(0).max(100),
  /** §30 «резерв на случай отключения» — только у накопителя. */
  reserveSocPct: z.number().int().min(0).max(100).optional(),
});

export async function PUT(req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  const found = await ownedAsset(id, user.id, user.role === "ADMIN");
  if ("error" in found) return found.error;

  try {
    const asset = await updateSaleRules({
      assetId: id,
      minSalePrice: parsed.data.minSalePrice ?? null,
      shareToMarketPct: parsed.data.shareToMarketPct,
      shareToStoragePct: parsed.data.shareToStoragePct,
      shareToSelfPct: parsed.data.shareToSelfPct,
      ...(parsed.data.reserveSocPct != null
        ? { reserveSocPct: parsed.data.reserveSocPct }
        : {}),
      actorUserId: user.id,
    });
    return ok({
      rules: {
        minSalePrice: asset.minSalePrice == null ? null : num(asset.minSalePrice),
        shareToMarketPct: asset.shareToMarketPct,
        shareToStoragePct: asset.shareToStoragePct,
        shareToSelfPct: asset.shareToSelfPct,
        reserveSocPct: asset.reserveSocPct,
      },
    });
  } catch (err) {
    return domainError(err);
  }
}
