// DELETE /v1/assets/{id}/keys/{keyId} — ТЗ §15, US-03, O-7.
//
// Отзыв ключа счётчика. Выдача ключа методом была с самого начала, отзыв —
// только кнопкой на нашей странице: ключ, который утёк, нужно гасить из той
// же системы, что его завела.

import type { NextRequest } from "next/server";
import { domainError, forbidden, notFound, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { revokeAssetKey } from "@/lib/exchange/asset-service";
import { prisma } from "@/lib/prisma";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; keyId: string }> },
) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id, keyId } = await params;
  const asset = await prisma.asset.findUnique({
    where: { id },
    include: { company: { select: { ownerUserId: true } } },
  });
  if (!asset) return notFound("Asset not found");
  if (asset.company.ownerUserId !== user.id && user.role !== "ADMIN") return forbidden();

  // Ключ чужого объекта не существует даже для владельца этого.
  const key = await prisma.assetApiKey.findUnique({
    where: { id: keyId },
    select: { assetId: true },
  });
  if (!key || key.assetId !== id) return notFound("Key not found");

  try {
    await revokeAssetKey({ keyId, actorUserId: user.id });
  } catch (err) {
    return domainError(err);
  }
  return ok({ revoked: keyId });
}
