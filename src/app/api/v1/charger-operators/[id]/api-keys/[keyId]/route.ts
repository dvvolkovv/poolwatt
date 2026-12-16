// DELETE /v1/charger-operators/{id}/api-keys/{keyId} — ТЗ §29.7, O-7.
//
// Отзыв действует сразу: `POST /v1/charger-operators/{id}/price` проверяет
// `revokedAt` на каждом запросе. Повторный отзыв отвечает так же — отзывать
// отозванное не ошибка.

import type { NextRequest } from "next/server";
import { fail, notFound, ok, staffUser } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";
import { writeAccessAudit } from "@/lib/audit/access-audit";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; keyId: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id, keyId } = await params;
  const key = await prisma.chargerOperatorApiKey.findUnique({
    where: { id: keyId },
    select: {
      id: true,
      operatorId: true,
      revokedAt: true,
      operator: { select: { claimedById: true } },
    },
  });
  if (!key || key.operatorId !== id) return notFound();
  if (key.operator.claimedById !== actor.user.id) return fail("Not your network", 403);

  const revokedAt = key.revokedAt ?? new Date();
  if (!key.revokedAt) {
    await prisma.$transaction(async (tx) => {
      await tx.chargerOperatorApiKey.update({ where: { id: keyId }, data: { revokedAt } });
      // ред. 7 §3 — отзыв ключа сети. Повторный отзыв ничего не меняет и не пишется.
      await writeAccessAudit(tx, {
        by: { actor: actor.user.id },
        action: "network.key.revoked",
        entity: "ChargerOperatorApiKey",
        entityId: keyId,
        before: { id: keyId, operatorId: id, revokedAt: null },
        after: { id: keyId, operatorId: id, revokedAt },
      });
    });
  }

  return ok({ key: { id: key.id, revokedAt: revokedAt.toISOString() } });
}
