// Возраст выгрузок шлюза eMSP и сеансы без итоговой записи — для команды
// Trientes и для разбора отказа, по образцу `scripts/audit-tail.ts`.
//
// Второго источника правды нет: всё считается по журналу обмена `HubMessage` и
// по строкам сеансов. Ничего не меняет — только читает.
import "./load-env";

import { PRIMARY_HUB_ID } from "@/lib/emsp/hubs";
import {
  readStuckSessions,
  readSyncFreshness,
  staleSummary,
} from "@/lib/emsp/hub-sync-health";
import { hubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

function age(ms: number | null): string {
  if (ms === null) return "никогда";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 90) return `${minutes} мин назад`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} ч назад` : `${Math.round(hours / 24)} сут назад`;
}

async function main(): Promise<void> {
  const now = new Date();
  const hubId = process.argv[2] ?? PRIMARY_HUB_ID;

  console.log(`Хаб: ${hubId}`);
  console.log(`Гейт роуминга: ${hubRoamingOpen() ? "открыт" : "закрыт"}`);
  console.log("");

  const rows = await readSyncFreshness(hubId, now);
  for (const row of rows) {
    const mark = row.state === "fresh" ? " " : "!";
    console.log(`${mark} ${row.action.padEnd(24)} ${row.what.padEnd(26)} ${age(row.ageMs)}`);
  }

  const summary = staleSummary(rows);
  console.log("");
  if (summary.ok) {
    console.log("Все выгрузки свежие.");
  } else {
    if (summary.stale.length > 0) console.log(`Устарели: ${summary.stale.join(", ")}`);
    if (summary.never.length > 0) console.log(`Не было ни разу: ${summary.never.join(", ")}`);
  }

  const stuck = await readStuckSessions(hubId, now);
  console.log("");
  console.log(
    `Сеансы без итоговой записи: дольше 24 ч — ${stuck.overDay}, дольше 48 ч — ${stuck.overTwoDays}.`,
  );
  if (stuck.overTwoDays > 0) {
    console.log("Пороги ТЗ: на 24 ч водителю ушло извещение, на 48 ч — обращение к оператору.");
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
