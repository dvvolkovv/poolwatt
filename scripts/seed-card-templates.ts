// Засеять поля карточек объектов по умолчанию (этап 0 единого ТЗ).
//
// Поля карточки задаются шаблоном в базе, а не колонками, поэтому при
// развёртывании таблица пуста и производителю нечего заполнять. Скрипт кладёт
// набор по умолчанию и ничего не переписывает: поле, которое правили в
// админке, остаётся как есть. Запускать можно сколько угодно раз.
//
// ред. 7 §2 — скрипт меняет общую настройку площадки, поэтому подписывается
// «script:seed-card-templates@<пользователь ОС>» и пишет строку журнала
// действий администраторов в той же транзакции, что и сам засев.
//
//   ./node_modules/.bin/tsx scripts/seed-card-templates.ts

import "./load-env"; // .env.local до клиента базы: tsx его сам не грузит
import { PrismaClient } from "@prisma/client";
import { recordAdminAction, scriptActor } from "../src/lib/audit/admin-log";
import { seedCardTemplates } from "../src/lib/core/card-template-service";

const prisma = new PrismaClient();

(async () => {
  const actor = scriptActor("seed-card-templates");
  const created = await prisma.$transaction(async (tx) => {
    const result = await seedCardTemplates(tx);
    if (result.created > 0) {
      await recordAdminAction(
        {
          actor,
          action: "card-templates.seeded",
          targetType: "CardTemplate",
          targetId: "defaults",
          details: { created: result.created },
        },
        tx,
      );
    }
    return result.created;
  });

  console.log(
    created > 0
      ? `заведено полей карточек: ${created}`
      : "всё уже на месте, ничего не заводилось",
  );
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
