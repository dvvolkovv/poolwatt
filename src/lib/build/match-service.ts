// Отклики на заявку о строительстве — ТЗ §50, US-52.
//
// Две стороны откликаются на одну заявку: подрядчик (`BuildRequestClaim`) и
// производитель, который готов взять объект себе
// (`ProducerBuildRequestClaim`). Таблицы разные, правила одни, и до
// 2026-12-09 они были написаны по четыре раза внутри серверных действий
// четырёх страниц. Теперь ответ один, и его зовут и страницы, и методы `/v1`.
//
// Правила: откликнуться можно только на открытую заявку и только один раз;
// снять отклик — пока он ждёт ответа; принятый отклик закрывает заявку и
// отклоняет все остальные в **обеих** таблицах — исполнитель один.

import { prisma } from "@/lib/prisma";

export class MatchError extends Error {}

/** Повтор отклика ловится уникальным индексом, а не предварительной проверкой. */
function isDuplicate(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    (typeof err === "object" && err !== null && (err as { code?: string }).code === "P2002") ||
    msg.includes("Unique constraint") ||
    msg.includes("P2002")
  );
}

async function openRequest(buildRequestId: string) {
  const request = await prisma.buildRequest.findUnique({
    where: { id: buildRequestId },
    select: { id: true, status: true, userId: true },
  });
  if (!request) throw new MatchError("Build request not found");
  if (request.status !== "OPEN") throw new MatchError("This build request is no longer open");
  return request;
}

async function myContractor(contractorId: string, userId: string) {
  const contractor = await prisma.contractor.findUnique({
    where: { id: contractorId },
    select: {
      id: true,
      status: true,
      displayName: true,
      members: { where: { userId, role: "OWNER" }, select: { userId: true } },
    },
  });
  // Чужой подрядчик и несуществующий отвечают одинаково.
  if (!contractor || contractor.members.length === 0) {
    throw new MatchError("Contractor not found");
  }
  if (contractor.status !== "APPROVED") {
    throw new MatchError("Your contractor profile must be APPROVED before you can express interest");
  }
  return contractor;
}

async function myProducer(producerId: string, userId: string) {
  const producer = await prisma.producer.findUnique({
    where: { id: producerId },
    select: { id: true, displayName: true, claimedById: true },
  });
  if (!producer || producer.claimedById !== userId) {
    throw new MatchError("Producer not found");
  }
  return producer;
}

function trimMessage(message: string | null | undefined): string | null {
  const text = message?.trim();
  if (!text) return null;
  if (text.length > 2000) throw new MatchError("Too long (max 2000)");
  return text;
}

export async function expressContractorInterest(args: {
  buildRequestId: string;
  contractorId: string;
  userId: string;
  message?: string | null;
}) {
  const contractor = await myContractor(args.contractorId, args.userId);
  const request = await openRequest(args.buildRequestId);
  const message = trimMessage(args.message);

  let claim;
  try {
    claim = await prisma.buildRequestClaim.create({
      data: {
        buildRequestId: request.id,
        contractorId: contractor.id,
        status: "PENDING",
        message,
      },
    });
  } catch (err) {
    if (isDuplicate(err)) {
      throw new MatchError("You have already expressed interest in this request");
    }
    throw err;
  }

  // Письмо хозяину дома никогда не отменяет отклик: почта чужая и бывает
  // медленной, а отклик уже в списке, который он читает.
  try {
    const { sendInterestExpressedToOwner } = await import("@/lib/resend-match");
    await sendInterestExpressedToOwner({
      claimId: claim.id,
      buildRequestId: request.id,
      contractorName: contractor.displayName,
      ownerUserId: request.userId,
    });
  } catch (err) {
    console.error("[matching] interest-expressed notification failed:", err);
  }

  return claim;
}

export async function withdrawContractorClaim(args: {
  claimId: string;
  contractorId: string;
  userId: string;
}) {
  const member = await prisma.contractorMember.findUnique({
    where: { contractorId_userId: { contractorId: args.contractorId, userId: args.userId } },
    select: { role: true },
  });
  if (!member || member.role !== "OWNER") throw new MatchError("Contractor not found");

  const claim = await prisma.buildRequestClaim.findUnique({ where: { id: args.claimId } });
  if (!claim || claim.contractorId !== args.contractorId) {
    throw new MatchError("Claim not found");
  }
  if (claim.status !== "PENDING") throw new MatchError("Claim can no longer be withdrawn");

  return prisma.buildRequestClaim.update({
    where: { id: claim.id },
    data: { status: "WITHDRAWN", respondedAt: new Date() },
  });
}

export async function expressProducerInterest(args: {
  buildRequestId: string;
  producerId: string;
  userId: string;
  message?: string | null;
}) {
  const producer = await myProducer(args.producerId, args.userId);
  const request = await openRequest(args.buildRequestId);
  const message = trimMessage(args.message);

  let claim;
  try {
    claim = await prisma.producerBuildRequestClaim.create({
      data: {
        buildRequestId: request.id,
        producerId: producer.id,
        status: "PENDING",
        message,
      },
    });
  } catch (err) {
    if (isDuplicate(err)) {
      throw new MatchError("You have already expressed interest in this request");
    }
    throw err;
  }

  try {
    const { sendProducerInterestExpressedToOwner } = await import(
      "@/lib/resend-producer-match"
    );
    await sendProducerInterestExpressedToOwner({
      claimId: claim.id,
      buildRequestId: request.id,
      producerName: producer.displayName,
      ownerUserId: request.userId,
    });
  } catch (err) {
    console.error("[r4] producer-interest notification failed:", err);
  }

  return claim;
}

export async function withdrawProducerClaim(args: {
  claimId: string;
  producerId: string;
  userId: string;
}) {
  await myProducer(args.producerId, args.userId);

  const claim = await prisma.producerBuildRequestClaim.findUnique({
    where: { id: args.claimId },
  });
  if (!claim || claim.producerId !== args.producerId) throw new MatchError("Claim not found");
  if (claim.status !== "PENDING") throw new MatchError("Claim can no longer be withdrawn");

  return prisma.producerBuildRequestClaim.update({
    where: { id: claim.id },
    data: { status: "WITHDRAWN", respondedAt: new Date() },
  });
}

/** Хозяин заявки и только он решает, кто строит. */
async function myRequest(buildRequestId: string, userId: string) {
  const request = await prisma.buildRequest.findUnique({
    where: { id: buildRequestId },
    select: { id: true, userId: true, status: true },
  });
  if (!request || request.userId !== userId) throw new MatchError("Build request not found");
  if (request.status !== "OPEN") throw new MatchError("Build request is no longer open");
  return request;
}

export async function acceptContractorClaim(claimId: string, userId: string) {
  const claim = await prisma.buildRequestClaim.findUnique({
    where: { id: claimId },
    select: { id: true, status: true, contractorId: true, buildRequestId: true },
  });
  if (!claim) throw new MatchError("Claim not found");
  const request = await myRequest(claim.buildRequestId, userId);
  if (claim.status !== "PENDING") throw new MatchError("Claim is no longer pending");

  try {
    await prisma.$transaction(async (tx) => {
      // `status: "OPEN"` в условии — защита от второго принятия в тот же
      // момент: при гонке запись не найдётся, и мы скажем «обновите».
      await tx.buildRequest.update({
        where: { id: request.id, status: "OPEN" },
        data: { status: "MATCHED", statusChangedAt: new Date(), statusChangedById: userId },
      });
      await tx.buildRequestClaim.update({
        where: { id: claim.id },
        data: { status: "ACCEPTED", respondedAt: new Date() },
      });
      await tx.buildRequestClaim.updateMany({
        where: { buildRequestId: request.id, status: "PENDING", NOT: { id: claim.id } },
        data: { status: "REJECTED", respondedAt: new Date() },
      });
      // Исполнитель один, поэтому отклики производителей тоже получают ответ.
      await tx.producerBuildRequestClaim.updateMany({
        where: { buildRequestId: request.id, status: "PENDING" },
        data: { status: "REJECTED", respondedAt: new Date() },
      });
    });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const msg = err instanceof Error ? err.message : String(err);
    if (code === "P2025" || msg.includes("P2025") || msg.includes("Record to update not found")) {
      throw new MatchError("Request status changed concurrently — please refresh");
    }
    throw err;
  }

  try {
    const { sendClaimAcceptedToContractor, sendClaimRejectedToContractor } = await import(
      "@/lib/resend-match"
    );
    await sendClaimAcceptedToContractor({
      claimId: claim.id,
      buildRequestId: request.id,
      contractorId: claim.contractorId,
    });
    const rejected = await prisma.buildRequestClaim.findMany({
      where: { buildRequestId: request.id, status: "REJECTED" },
      select: { id: true, contractorId: true },
    });
    for (const sibling of rejected) {
      await sendClaimRejectedToContractor({
        claimId: sibling.id,
        buildRequestId: request.id,
        contractorId: sibling.contractorId,
      });
    }
  } catch (err) {
    console.error("[matching] accept notifications failed:", err);
  }

  return claim;
}

export async function acceptProducerClaim(claimId: string, userId: string) {
  const claim = await prisma.producerBuildRequestClaim.findUnique({
    where: { id: claimId },
    select: { id: true, status: true, producerId: true, buildRequestId: true },
  });
  if (!claim) throw new MatchError("Claim not found");
  const request = await myRequest(claim.buildRequestId, userId);
  if (claim.status !== "PENDING") throw new MatchError("Claim is no longer pending");

  try {
    await prisma.$transaction(async (tx) => {
      await tx.buildRequest.update({
        where: { id: request.id, status: "OPEN" },
        data: { status: "MATCHED", statusChangedAt: new Date(), statusChangedById: userId },
      });
      await tx.producerBuildRequestClaim.update({
        where: { id: claim.id },
        data: { status: "ACCEPTED", respondedAt: new Date() },
      });
      await tx.producerBuildRequestClaim.updateMany({
        where: { buildRequestId: request.id, status: "PENDING", NOT: { id: claim.id } },
        data: { status: "REJECTED", respondedAt: new Date() },
      });
      await tx.buildRequestClaim.updateMany({
        where: { buildRequestId: request.id, status: "PENDING" },
        data: { status: "REJECTED", respondedAt: new Date() },
      });
    });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const msg = err instanceof Error ? err.message : String(err);
    if (code === "P2025" || msg.includes("P2025") || msg.includes("Record to update not found")) {
      throw new MatchError("Request status changed concurrently — please refresh");
    }
    throw err;
  }

  try {
    const { sendProducerClaimAcceptedToProducer } = await import(
      "@/lib/resend-producer-match"
    );
    await sendProducerClaimAcceptedToProducer({
      claimId: claim.id,
      buildRequestId: request.id,
      producerId: claim.producerId,
    });
  } catch (err) {
    console.error("[r4] producer-accepted notification failed:", err);
  }

  return claim;
}
