/**
 * Ставка кэшбэка продавца — сторона продавца в решении владельца 2026-12-19:
 * «кэшбэк задаёт у себя в кабинете тот, кто продаёт свои услуги».
 *
 * Главное правило службы: **ставка не правится, а переиздаётся.** Новая версия
 * закрывает предыдущую, и обе остаются. Продажа тарифицируется той ставкой,
 * которая действовала в её момент: переписав ставку задним числом, мы изменили
 * бы сумму, которую клиенту уже обещали, и спор по ней разбирать было бы не по
 * чему.
 *
 * Второе правило: **ступени проверяются до записи, а не при расчёте.** Набор
 * без нулевого порога оставил бы без ставки всякую продажу ниже первого
 * порога, и водитель увидел бы «продавец не выставил ставку» у продавца,
 * который её выставил.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/exchange/audit";
import { num } from "@/lib/exchange/decimal";

import { isNomenclature } from "./nomenclature";
import type { CashbackLevel } from "./cashback-split";

type Db = typeof prisma;

/** Ставка не принята: причина написана словами и показывается продавцу. */
export class OfferRejectedError extends Error {}

/** Продавец — сеть или компания; ровно одна сторона. */
export type Seller = { operatorId?: string | null; companyId?: string | null };

export type OfferView = {
  id: string;
  nomenclature: string;
  currency: string;
  activeFrom: Date;
  activeTo: Date | null;
  authoredBy: string;
  note: string | null;
  levels: CashbackLevel[];
};

function sellerWhere(seller: Seller): { operatorId: string } | { companyId: string } {
  if (seller.operatorId && seller.companyId) {
    throw new OfferRejectedError("Ставка принадлежит одной стороне, а не двум сразу");
  }
  if (seller.operatorId) return { operatorId: seller.operatorId };
  if (seller.companyId) return { companyId: seller.companyId };
  throw new OfferRejectedError("Не названа сторона, которая выставляет ставку");
}

function checkLevels(levels: readonly CashbackLevel[]): CashbackLevel[] {
  if (levels.length === 0) {
    throw new OfferRejectedError("У ставки нет ни одной ступени");
  }
  const sorted = [...levels].sort((a, b) => a.minVolumeKwh - b.minVolumeKwh);
  if (sorted[0].minVolumeKwh !== 0) {
    throw new OfferRejectedError(
      "Первая ступень обязана начинаться с нуля: иначе продажа ниже порога останется без ставки вовсе",
    );
  }
  const seen = new Set<number>();
  for (const level of sorted) {
    if (!Number.isFinite(level.minVolumeKwh) || level.minVolumeKwh < 0) {
      throw new OfferRejectedError(`Порог ступени не бывает отрицательным: ${level.minVolumeKwh}`);
    }
    if (seen.has(level.minVolumeKwh)) {
      throw new OfferRejectedError(`Две ступени с одним порогом: ${level.minVolumeKwh}`);
    }
    seen.add(level.minVolumeKwh);
    if (!Number.isFinite(level.ratePct) || level.ratePct < 0 || level.ratePct > 100) {
      throw new OfferRejectedError(`Ставка бывает от 0 до 100 %: ${level.ratePct}`);
    }
  }
  return sorted;
}

const toView = (row: {
  id: string;
  nomenclature: string;
  currency: string;
  activeFrom: Date;
  activeTo: Date | null;
  authoredBy: string;
  note: string | null;
  levels: { minVolumeKwh: Prisma.Decimal; ratePct: Prisma.Decimal }[];
}): OfferView => ({
  id: row.id,
  nomenclature: row.nomenclature,
  currency: row.currency,
  activeFrom: row.activeFrom,
  activeTo: row.activeTo,
  authoredBy: row.authoredBy,
  note: row.note,
  levels: row.levels
    .map((l) => ({ minVolumeKwh: num(l.minVolumeKwh), ratePct: num(l.ratePct) }))
    .sort((a, b) => a.minVolumeKwh - b.minVolumeKwh),
});

const WITH_LEVELS = { levels: true } as const;

/**
 * Издать новую версию ставки. Закрытие прежней, запись новой и строка журнала
 * — в одной транзакции: иначе бывает ставка без следа в журнале или две
 * действующие разом.
 */
export async function publishOffer(
  input: {
    seller: Seller;
    nomenclature: string;
    currency?: string;
    levels: readonly CashbackLevel[];
    authoredBy: string;
    note?: string | null;
  },
  db: Db = prisma,
) {
  const where = sellerWhere(input.seller);
  if (!isNomenclature(input.nomenclature)) {
    throw new OfferRejectedError(`Неизвестная номенклатура продукта: ${input.nomenclature}`);
  }
  if (!input.authoredBy) {
    throw new OfferRejectedError("Не назван автор изменения ставки");
  }
  const levels = checkLevels(input.levels);

  return db.$transaction(async (tx) => {
    const at = new Date();

    await tx.cashbackOffer.updateMany({
      where: { ...where, nomenclature: input.nomenclature, activeTo: null },
      data: { activeTo: at },
    });

    const offer = await tx.cashbackOffer.create({
      data: {
        ...where,
        nomenclature: input.nomenclature,
        currency: input.currency ?? "EUR",
        activeFrom: at,
        authoredBy: input.authoredBy,
        note: input.note ?? null,
        levels: {
          create: levels.map((l) => ({ minVolumeKwh: l.minVolumeKwh, ratePct: l.ratePct })),
        },
      },
      include: WITH_LEVELS,
    });

    await writeAudit(tx, {
      actor: input.authoredBy,
      entity: "CashbackOffer",
      entityId: offer.id,
      action: "loyalty.cashback.offer.published",
      after: { nomenclature: offer.nomenclature, currency: offer.currency, levels },
    });

    return offer;
  });
}

/** Ставка, действующая в этот момент. `null` — продавец её не выставлял. */
export async function readActiveOffer(
  seller: Seller,
  nomenclature: string,
  at: Date = new Date(),
  db: Db = prisma,
): Promise<OfferView | null> {
  const row = await db.cashbackOffer.findFirst({
    where: {
      ...sellerWhere(seller),
      nomenclature,
      activeFrom: { lte: at },
      OR: [{ activeTo: null }, { activeTo: { gt: at } }],
    },
    include: WITH_LEVELS,
    orderBy: { activeFrom: "desc" },
  });
  return row ? toView(row) : null;
}

/** Все версии продавца, новыми первыми: по ним разбирают, что когда обещали. */
export async function readOfferHistory(
  seller: Seller,
  take = 50,
  db: Db = prisma,
): Promise<OfferView[]> {
  const rows = await db.cashbackOffer.findMany({
    where: sellerWhere(seller),
    include: WITH_LEVELS,
    orderBy: [{ activeFrom: "desc" }, { id: "desc" }],
    take,
  });
  return rows.map(toView);
}

export type ActiveOfferRow = OfferView & {
  sellerKind: "operator" | "company";
  sellerId: string;
  sellerName: string;
};

/** Что программа лояльности получает и от кого — для её админки. */
export async function readActiveOffers(take = 300, db: Db = prisma): Promise<ActiveOfferRow[]> {
  const rows = await db.cashbackOffer.findMany({
    where: { activeTo: null },
    include: {
      levels: true,
      operator: { select: { id: true, displayName: true } },
      company: { select: { id: true, legalName: true } },
    },
    orderBy: [{ activeFrom: "desc" }],
    take,
  });

  return rows.map((row) => ({
    ...toView(row),
    sellerKind: row.operator ? "operator" : "company",
    sellerId: row.operator?.id ?? row.company?.id ?? "",
    sellerName: row.operator?.displayName ?? row.company?.legalName ?? "",
  }));
}
