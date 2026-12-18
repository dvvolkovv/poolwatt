// Этап 5 единого ТЗ, блок 6 лендинга: «Цифры и доверие — станции, страны,
// кВт·ч, смарт-контракты, резервный капитал».
//
// Четыре первых цифры берутся из базы. Двух последних в продукте нет: ни один
// смарт-контракт не развёрнут и резервного капитала не существует, поэтому
// здесь они `null`, а страница говорит об этом словами. Нарисовать ноль,
// выдающий себя за достижение, или число, взятое из головы, правило 5 не
// допускает.

import { prisma } from "@/lib/prisma";

export interface TrustNumbers {
  /** Опубликованных пунктов приёмки/зарядки. */
  points: number;
  /** Стран, где есть торговая зона. */
  countries: number;
  /** Выпущено за всё время, кВт·ч. */
  mintedKwh: number;
  /** Участников, прошедших проверку документов. */
  approvedCompanies: number;
  /** Смарт-контрактов в сети — их нет. */
  smartContracts: null;
  /** Резервный капитал — его нет. */
  reserveCapital: null;
}

export async function readTrustNumbers(): Promise<TrustNumbers> {
  const [points, zones, minted, approvedCompanies] = await Promise.all([
    prisma.acceptancePoint.count({ where: { status: "PUBLISHED" } }),
    prisma.gridZone.findMany({ select: { country: true } }),
    // Только партии, выпущенные прямо из показания: у детей разбиения и у
    // партий, вернувшихся из хранилища, `readingId` пуст, и без этого условия
    // одна и та же энергия считалась бы дважды.
    prisma.energyToken.aggregate({
      where: { readingId: { not: null } },
      _sum: { amountKwh: true },
    }),
    prisma.company.count({ where: { kybStatus: "APPROVED" } }),
  ]);

  return {
    points,
    countries: new Set(zones.map((z) => z.country)).size,
    mintedKwh: Number(minted._sum.amountKwh ?? 0),
    approvedCompanies,
    smartContracts: null,
    reserveCapital: null,
  };
}
