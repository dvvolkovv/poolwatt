#!/usr/bin/env tsx
// Тестовый пункт «PoolWatt Test (имитация)» — раздел 7 поручения 2026-12-15.
//
// Один пункт, один разъём 22 кВт, и его id уходит владельцу: он нужен оракулу
// как `PLWT_SIM_POINT_ID`. Пока этого id нет в окружении, маршрут имитатора
// отвечает 403 всегда — пустое значение не «совпадает» с пустым.
//
// Идемпотентно по имени: запускать можно сколько угодно раз.
//
//   npx tsx scripts/seed-plwt-test-point.ts

import { config as loadDotenv } from "dotenv";

loadDotenv({ path: ".env" });
loadDotenv({ path: ".env.local", override: true });

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const OPERATOR_SLUG = "poolwatt-test";
const POINT_NAME = "PoolWatt Test (имитация)";

async function main() {
  const operator =
    (await prisma.chargerOperator.findUnique({ where: { slug: OPERATOR_SLUG } })) ??
    (await prisma.chargerOperator.create({
      data: {
        slug: OPERATOR_SLUG,
        displayName: "PoolWatt Test",
        description:
          "Служебная сеть для проверки оплаты зарядки в PLWT. Настоящих водителей здесь не бывает.",
      },
    }));

  const existing = await prisma.acceptancePoint.findFirst({
    where: { operatorId: operator.id, name: POINT_NAME },
    include: { connectors: true },
  });

  const point =
    existing ??
    (await prisma.acceptancePoint.create({
      data: {
        operatorId: operator.id,
        type: "CHARGING_STATION",
        name: POINT_NAME,
        // Не публикуем: пункт не для водителей, и на карте ему делать нечего.
        status: "DRAFT",
        visibility: "OWN_CLIENTS",
        country: "SK",
        city: "Bratislava",
        addressLine: "—",
        howToFind: "Пункт существует только для проверки оплаты в PLWT.",
        open24: true,
        connectors: {
          create: [
            {
              type: "TYPE2",
              powerKw: new Prisma.Decimal(22),
              currentAc: true,
              quantity: 1,
            },
          ],
        },
      },
      include: { connectors: true },
    }));

  const connector = point.connectors[0];
  console.log(`[plwt] сеть:    ${operator.slug} (${operator.id})`);
  console.log(`[plwt] пункт:   ${point.name}`);
  console.log(`[plwt] PLWT_SIM_POINT_ID=${point.id}`);
  console.log(`[plwt] разъём:  ${connector?.type} ${connector?.powerKw} кВт (${connector?.id})`);
  console.log(existing ? "[plwt] уже существовал — ничего не менялось" : "[plwt] создан");
}

main()
  .catch((err) => {
    console.error("[plwt] не получилось:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
