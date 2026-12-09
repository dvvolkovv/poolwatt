// Решение оператора платформы по подрядчику — ТЗ §50, §9.
//
// До 2026-12-09 состояния и записка были выписаны внутри админского
// серверного действия, и `PATCH /v1/admin/contractors/{id}` переспросить их
// было нечем.
//
// Записка обязательна у любого решения: подрядчику нужно знать, почему
// отказали, а одобренному — чем он подошёл. Решение принимается один раз:
// заявка, по которой уже ответили, не решается заново — для этого есть
// другие состояния (приостановка), и они придут своим чередом.

import type { ContractorStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export class ContractorReviewError extends Error {}

/** Пока только решение по заявке; приостановка одобренного — отдельная работа. */
const ALLOWED: Record<ContractorStatus, ContractorStatus[]> = {
  PENDING: ["APPROVED", "REJECTED"],
  APPROVED: [],
  REJECTED: [],
  SUSPENDED: [],
};

export async function reviewContractor(
  id: string,
  operatorUserId: string,
  input: { status: ContractorStatus; note: string },
) {
  const existing = await prisma.contractor.findUnique({
    where: { id },
    select: { id: true, status: true },
  });
  if (!existing) throw new ContractorReviewError("Contractor not found");

  if (!ALLOWED[existing.status].includes(input.status)) {
    throw new ContractorReviewError(
      `Invalid transition ${existing.status} → ${input.status}`,
    );
  }

  const note = input.note?.trim();
  if (!note) throw new ContractorReviewError("note: Required for this transition");

  const owner = await prisma.contractorMember.findFirst({
    where: { contractorId: id, role: "OWNER" },
    select: { userId: true },
  });

  const decided = await prisma.contractor.update({
    where: { id },
    data: {
      status: input.status,
      adminNote: note,
      reviewedAt: new Date(),
      reviewedById: operatorUserId,
    },
  });

  // Подрядчик узнаёт решение. Письмо никогда не отменяет решение.
  if (owner) {
    try {
      const { sendContractorStatusChangedToOwner } = await import("@/lib/resend-contractor");
      await sendContractorStatusChangedToOwner(id, input.status, owner.userId);
    } catch (err) {
      console.error("[contractor] owner notification failed:", err);
    }
  }

  return decided;
}
