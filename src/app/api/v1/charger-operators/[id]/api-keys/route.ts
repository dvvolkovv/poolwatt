// GET, POST /v1/charger-operators/{id}/api-keys — ТЗ §29.7, O-7.
//
// Ключи, которыми касса и ERP сети присылают свою цену
// (`POST /v1/charger-operators/{id}/price`). Выдавать их должна была только
// наша страница кабинета — то есть сеть, у которой нет человека с браузером,
// не могла заводить ключи вовсе.
//
// `Idempotency-Key` здесь не требуется: повтор заведёт второй ключ, но ключ
// ничего не двигает, пока им не воспользовались, и владелец его отзовёт.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, notFound, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";
import { generateToken } from "@/lib/charger-operator-tokens";
import { writeAccessAudit } from "@/lib/audit/access-audit";

const bodySchema = z.object({
  label: z.string().trim().min(1).max(80),
});

async function mine(operatorId: string, userId: string): Promise<boolean | null> {
  const operator = await prisma.chargerOperator.findUnique({
    where: { id: operatorId },
    select: { claimedById: true },
  });
  if (!operator) return null;
  return operator.claimedById === userId;
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const owned = await mine(id, actor.user.id);
  if (owned === null) return notFound();
  if (!owned) return fail("Not your network", 403);

  const keys = await prisma.chargerOperatorApiKey.findMany({
    where: { operatorId: id },
    orderBy: { createdAt: "desc" },
    select: { id: true, label: true, lastUsedAt: true, revokedAt: true, createdAt: true },
  });

  // Секрета здесь нет и быть не может: в базе лежит только его хеш.
  return ok({
    keys: keys.map((k) => ({
      id: k.id,
      label: k.label,
      createdAt: k.createdAt.toISOString(),
      lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
      revokedAt: k.revokedAt?.toISOString() ?? null,
    })),
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const owned = await mine(id, actor.user.id);
  if (owned === null) return notFound();
  if (!owned) return fail("Not your network", 403);

  const { plaintext, hash } = generateToken();
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.chargerOperatorApiKey.create({
      data: { operatorId: id, label: parsed.data.label, tokenHash: hash },
      select: { id: true, operatorId: true, label: true, createdAt: true },
    });
    // ред. 7 §3 — выдача ключа сети: кто, кому, с какого адреса. Без секрета.
    await writeAccessAudit(tx, {
      by: { actor: actor.user.id },
      action: "network.key.issued",
      entity: "ChargerOperatorApiKey",
      entityId: created.id,
      after: created,
    });
    return created;
  });

  // Секрет показан один раз — дальше его негде взять.
  return ok(
    {
      key: { id: row.id, label: row.label, createdAt: row.createdAt.toISOString() },
      secret: plaintext,
    },
    201,
  );
}
