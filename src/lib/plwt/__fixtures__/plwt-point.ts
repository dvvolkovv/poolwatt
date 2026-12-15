// Самое маленькое, что нужно сеансу PLWT: сеть с владельцем, пункт с одним
// разъёмом 22 кВт и второй пункт — чужой, для проверок права.
//
// Ни зоны, ни кошельков, ни партий: у сеанса PLWT нет ни денег, ни водителя
// в базе. Это и есть разница с `exchange/__fixtures__/charge-point.ts`.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export interface PlwtPointFixture {
  ownerUserId: string;
  strangerUserId: string;
  operatorId: string;
  pointId: string;
  connectorId: string;
  /** Пункт другой сети — чтобы «чужой пункт» был настоящим чужим. */
  otherPointId: string;
  otherConnectorId: string;
}

export async function wipePlwtPoint(prefix: string): Promise<void> {
  const where = { point: { operator: { slug: { startsWith: prefix } } } } as const;
  await prisma.plwtSessionTick.deleteMany({ where: { session: where } });
  await prisma.plwtChargeSession.deleteMany({ where });
  await prisma.acceptancePoint.deleteMany({
    where: { operator: { slug: { startsWith: prefix } } },
  });
  await prisma.chargerOperator.deleteMany({ where: { slug: { startsWith: prefix } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: prefix } } });
}

export async function seedPlwtPoint(prefix: string): Promise<PlwtPointFixture> {
  const owner = await prisma.user.create({
    data: { username: `${prefix}owner`, passwordHash: "x" },
  });
  const stranger = await prisma.user.create({
    data: { username: `${prefix}stranger`, passwordHash: "x" },
  });

  const point = await createPoint(prefix, "net", owner.id, `${prefix} depot`);
  const other = await createPoint(prefix, "other", stranger.id, `${prefix} other depot`);

  return {
    ownerUserId: owner.id,
    strangerUserId: stranger.id,
    operatorId: point.operatorId,
    pointId: point.id,
    connectorId: point.connectors[0].id,
    otherPointId: other.id,
    otherConnectorId: other.connectors[0].id,
  };
}

async function createPoint(prefix: string, slug: string, ownerId: string, name: string) {
  const operator = await prisma.chargerOperator.create({
    data: {
      slug: `${prefix}${slug}`,
      displayName: name,
      claimedById: ownerId,
      claimedAt: new Date(),
    },
  });
  return prisma.acceptancePoint.create({
    data: {
      operatorId: operator.id,
      type: "CHARGING_STATION",
      name,
      status: "PUBLISHED",
      country: "SK",
      city: "Bratislava",
      addressLine: "Hlavná 1",
      open24: true,
      publishedAt: new Date(),
      connectors: {
        create: [{ type: "TYPE2", powerKw: new Prisma.Decimal(22), quantity: 1, status: "FREE" }],
      },
    },
    include: { connectors: true },
  });
}
