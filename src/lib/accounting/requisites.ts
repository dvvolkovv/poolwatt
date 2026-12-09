// Реквизиты сети для налоговых документов — ТЗ §46, US-46.
//
// Это подпись сети на чеке и счёте: название, номера, ставка НДС, счета
// учёта. Поэтому правит их только владелец, а читает и бухгалтер §47 — ему с
// ними работать. До 2026-12-09 правило жило внутри серверного действия
// страницы, и `PUT /v1/charger-operators/{id}/accounting` переспросить его
// было нечем.
//
// Мы ничего не подставляем: придуманная ставка НДС — это неверный налоговый
// документ, а не удобство. Проверяется только диапазон.

import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/exchange/audit";
import { accountingAccess } from "./ledger";

export class RequisitesError extends Error {}

export const requisitesSchema = z.object({
  legalName: z.string().max(200).nullable().optional(),
  regNumber: z.string().max(60).nullable().optional(),
  vatNumber: z.string().max(60).nullable().optional(),
  addressLine: z.string().max(200).nullable().optional(),
  city: z.string().max(100).nullable().optional(),
  country: z
    .string()
    .regex(/^[A-Za-z]{2}$/, "Two-letter country code")
    .nullable()
    .optional(),
  /** §46 пункт 7 — ставка сети. Проверяем диапазон, значения не подставляем. */
  vatRatePct: z.number().min(0).max(100).nullable().optional(),
  taxNote: z.string().max(500).nullable().optional(),
  datevConsultantNo: z.string().max(20).nullable().optional(),
  datevClientNo: z.string().max(20).nullable().optional(),
  revenueAccount: z.string().max(20).nullable().optional(),
  counterAccount: z.string().max(20).nullable().optional(),
  fiscalYearStart: z.number().int().min(1).max(12).nullable().optional(),
  bmdClientNo: z.string().max(20).nullable().optional(),
});

export type RequisitesInput = z.infer<typeof requisitesSchema>;

export interface RequisitesView {
  operator: { id: string; displayName: string };
  /** `null` — реквизиты ещё не заполнены; это не отказ, а пустая карточка. */
  requisites: {
    legalName: string | null;
    regNumber: string | null;
    vatNumber: string | null;
    addressLine: string | null;
    city: string | null;
    country: string | null;
    vatRatePct: number | null;
    taxNote: string | null;
    datevConsultantNo: string | null;
    datevClientNo: string | null;
    revenueAccount: string | null;
    counterAccount: string | null;
    fiscalYearStart: number | null;
    bmdClientNo: string | null;
    updatedAt: string;
  } | null;
}

/**
 * Реквизиты сети тому, кто имеет право их видеть.
 *
 * `null` — смотреть нечего: сети нет, либо у человека нет ни сети, ни права
 * `finance.read` (§47). Доступ спрашивается тем же `accountingAccess`, что у
 * страницы и выгрузки, — второго ответа на этот вопрос быть не должно.
 */
export async function readRequisites(
  operatorId: string,
  userId: string,
  isPlatformAdmin: boolean,
): Promise<RequisitesView | null> {
  const access = await accountingAccess(operatorId, userId, isPlatformAdmin);
  if (!access.allowed) return null;

  const operator = await prisma.chargerOperator.findUnique({
    where: { id: operatorId },
    select: { id: true, displayName: true, accounting: true },
  });
  if (!operator) return null;

  const a = operator.accounting;
  return {
    operator: { id: operator.id, displayName: operator.displayName },
    requisites: a
      ? {
          legalName: a.legalName,
          regNumber: a.regNumber,
          vatNumber: a.vatNumber,
          addressLine: a.addressLine,
          city: a.city,
          country: a.country,
          vatRatePct: a.vatRatePct == null ? null : Number(a.vatRatePct),
          taxNote: a.taxNote,
          datevConsultantNo: a.datevConsultantNo,
          datevClientNo: a.datevClientNo,
          revenueAccount: a.revenueAccount,
          counterAccount: a.counterAccount,
          fiscalYearStart: a.fiscalYearStart,
          bmdClientNo: a.bmdClientNo,
          updatedAt: a.updatedAt.toISOString(),
        }
      : null,
  };
}

/**
 * Сохранить реквизиты. Правит только владелец (и оператор платформы, который
 * разбирает претензии по документам); бухгалтеру §47 с правом `finance.read`
 * видно, но не трогать — это подпись сети, а не рабочая запись.
 *
 * Не присланное поле остаётся прежним: правка одной ставки не должна стирать
 * адрес.
 */
export async function saveRequisites(
  operatorId: string,
  userId: string,
  isPlatformAdmin: boolean,
  input: RequisitesInput,
) {
  const operator = await prisma.chargerOperator.findUnique({
    where: { id: operatorId },
    select: { id: true, claimedById: true },
  });
  if (!operator) throw new RequisitesError("Network not found");
  if (operator.claimedById !== userId && !isPlatformAdmin) {
    throw new RequisitesError("Not your network");
  }

  const parsed = requisitesSchema.safeParse(input);
  if (!parsed.success) {
    throw new RequisitesError(parsed.error.issues[0]?.message ?? "Invalid requisites");
  }

  const data = {
    ...parsed.data,
    ...(parsed.data.country !== undefined
      ? { country: parsed.data.country?.toUpperCase() ?? null }
      : {}),
    ...(parsed.data.fiscalYearStart !== undefined
      ? { fiscalYearStart: parsed.data.fiscalYearStart ?? 1 }
      : {}),
  };

  const saved = await prisma.operatorAccounting.upsert({
    where: { operatorId: operator.id },
    create: { operatorId: operator.id, ...data, fiscalYearStart: data.fiscalYearStart ?? 1 },
    update: data,
  });

  // §47 — «все действия сотрудников пишутся в журнал аудита»; реквизиты,
  // попадающие в налоговый документ, — именно такая запись.
  await writeAudit(prisma, {
    actor: userId,
    entity: "OperatorAccounting",
    entityId: operator.id,
    action: "accounting.requisites.saved",
    after: data,
  });

  return saved;
}
