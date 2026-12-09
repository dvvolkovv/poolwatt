// Заявка на владение объектом — ТЗ §12 (производитель), §28 (сеть зарядок).
//
// Доказательство владения здесь одно: письмо на адрес в домене сайта
// объекта. Поэтому почта с общего домена не подходит, а код живёт полчаса и
// тратится один раз.
//
// До 2026-12-09 правило было выписано внутри двух серверных действий
// страницы, и `POST /v1/claims` переспросить его было нечем.

import type { ClaimEntityType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { matchesDomain } from "./domain-match";
import { generateClaimToken } from "./token";
import { sendClaimVerificationEmail } from "@/lib/resend-claim";

export class ClaimError extends Error {}

const TOKEN_TTL_MS = 30 * 60 * 1000;

interface Entity {
  displayName: string;
  website: string | null;
  claimedById: string | null;
}

async function readEntity(
  entityType: ClaimEntityType,
  entityId: string,
): Promise<Entity | null> {
  if (entityType === "PRODUCER") {
    const producer = await prisma.producer.findUnique({
      where: { id: entityId },
      include: { profile: true },
    });
    return producer
      ? {
          displayName: producer.displayName,
          website: producer.profile?.website ?? null,
          claimedById: producer.claimedById,
        }
      : null;
  }
  if (entityType === "CHARGER_OPERATOR") {
    const operator = await prisma.chargerOperator.findUnique({
      where: { id: entityId },
      select: { displayName: true, websiteUrl: true, claimedById: true },
    });
    return operator
      ? {
          displayName: operator.displayName,
          website: operator.websiteUrl,
          claimedById: operator.claimedById,
        }
      : null;
  }
  throw new ClaimError("Unsupported entity type");
}

/**
 * Попросить код подтверждения. Возвращает сам код — он же уходит письмом;
 * вызывающему он нужен только в тесте, страница и метод его не показывают.
 */
export async function requestClaim(
  userId: string,
  input: {
    entityType: ClaimEntityType;
    entityId: string;
    email: string;
    locale: string;
  },
): Promise<string> {
  const entity = await readEntity(input.entityType, input.entityId);
  if (!entity) throw new ClaimError("Entity not found");
  if (entity.claimedById) throw new ClaimError("Already claimed");

  // Домен сайта — и есть доказательство: почта с общего домена не говорит
  // ничего о владении.
  if (!matchesDomain(input.email, entity.website)) {
    throw new ClaimError("email: Email must match the company's website domain");
  }

  const token = generateClaimToken();
  await prisma.claimToken.create({
    data: {
      token,
      entityType: input.entityType,
      entityId: input.entityId,
      email: input.email,
      userId,
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
    },
  });

  try {
    await sendClaimVerificationEmail(input.email, token, entity.displayName, input.locale);
  } catch (err) {
    console.error("[claim] verification-email send failed:", err);
    // Здесь письмо и есть смысл действия: без него код никуда не попал.
    throw new ClaimError("Could not send the email. Please try again later.");
  }

  return token;
}

/** Ввести код из письма и получить объект. */
export async function claimByCode(
  userId: string,
  input: { entityType: ClaimEntityType; entityId: string; code: string },
): Promise<void> {
  if (input.entityType !== "PRODUCER" && input.entityType !== "CHARGER_OPERATOR") {
    throw new ClaimError("Unsupported entity type");
  }

  const token = await prisma.claimToken.findFirst({
    where: {
      token: input.code,
      entityType: input.entityType,
      entityId: input.entityId,
      userId,
    },
  });
  // Нет, чужой, потрачен, просрочен — ответы разные только по тексту, но
  // ни один не рассказывает, был ли код вообще.
  if (!token) throw new ClaimError("Invalid code");
  if (token.consumedAt) throw new ClaimError("Code already used");
  if (token.expiresAt < new Date()) throw new ClaimError("Code expired");

  const entity = await readEntity(input.entityType, input.entityId);
  if (!entity) throw new ClaimError("Entity not found");
  if (entity.claimedById) throw new ClaimError("Already claimed by someone else");

  const claimed = { claimedById: userId, claimedAt: new Date() };
  await prisma.$transaction([
    input.entityType === "PRODUCER"
      ? prisma.producer.update({ where: { id: input.entityId }, data: claimed })
      : prisma.chargerOperator.update({ where: { id: input.entityId }, data: claimed }),
    prisma.claimToken.update({ where: { id: token.id }, data: { consumedAt: new Date() } }),
  ]);
}
