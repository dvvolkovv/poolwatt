/**
 * Выгрузка истории роуминговых зарядок — «экспорт CSV» с экрана 8 ТЗ.
 *
 * Экранирование берётся у бухгалтерской выгрузки (`csvCell`), а не пишется
 * заново: правило про ячейку, которая начинается с «=», одно на весь продукт.
 *
 * Время в строке — в поясе станции, как и в чеке. Пояс написан отдельной
 * колонкой: без него дата сеанса в Праге и дата того же сеанса в Киеве
 * расходятся на день, и человек не может сверить выгрузку с чеком.
 */

import { csvCell } from "@/lib/accounting/export";
import type { DriverSessionRow } from "./driver-sessions";

const SEP = ";";

const HEADER = [
  "started",
  "time_zone",
  "station",
  "operator",
  "evse_id",
  "status",
  "kwh",
  "driver_cost",
  "currency",
  "session_id",
] as const;

function at(value: Date | null, timeZone: string | null): string {
  if (!value) return "";
  try {
    return new Intl.DateTimeFormat("sv-SE", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: timeZone ?? "UTC",
    }).format(value);
  } catch {
    // Пояс, которого не знает среда, — не повод потерять строку целиком.
    return value.toISOString();
  }
}

export function renderSessionsCsv(rows: readonly DriverSessionRow[]): string {
  const out = [HEADER.join(SEP)];
  for (const row of rows) {
    out.push(
      [
        at(row.startedAt ?? row.createdAt, row.timeZone),
        row.timeZone ?? "",
        row.locationName ?? "",
        row.operatorName ?? "",
        row.evseId,
        row.status,
        row.energyKwh.toFixed(3),
        row.driverCost === null ? "" : row.driverCost.toFixed(2),
        row.currency,
        row.sessionId,
      ]
        .map(csvCell)
        .join(SEP),
    );
  }
  return out.join("\n");
}
