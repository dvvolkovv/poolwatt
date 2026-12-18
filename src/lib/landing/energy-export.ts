// Выгрузка карты энергии (этап 5, часть «б»): «чтобы цифру можно было унести
// в свою модель». Один файл, три раздела подряд — страны, зоны, часы суток —
// с колонкой `section` в начале строки.
//
// Правила ячейки те же, что у бухгалтерской выгрузки (`accounting/export.ts`),
// и по той же причине: ячейка, начинающаяся с `=`, `+`, `-` или `@`, для
// таблицы является формулой, а код зоны приходит из базы. Простое
// отрицательное число при этом остаётся числом — иначе собственный итог
// бухгалтера молча проходил бы мимо него.

import type { EnergyAnalytics, EnergyFlow } from "./energy-analytics";

const BOM = "﻿";
const SEP = ";";
const EOL = "\r\n";

const PLAIN_NUMBER = /^-?\d+(?:[.,]\d+)?$/;

function cell(value: string | number): string {
  const raw = String(value);
  const dangerous = /^[=+\-@\t\r]/.test(raw) && !PLAIN_NUMBER.test(raw);
  const safe = dangerous ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Европейская запятая: так эти файлы читают Excel и бухгалтерские программы. */
function kwh(value: number): string {
  return value.toFixed(3).replace(".", ",");
}

function price(value: number | null): string {
  return value === null ? "" : value.toFixed(4).replace(".", ",");
}

const HEADER = [
  "section",
  "key",
  "country",
  "name",
  "assets",
  "produced_kwh",
  "consumed_kwh",
  "traded_kwh",
  "surplus_kwh",
  "banked_kwh",
  "released_kwh",
  "stored_kwh",
  "storage_capacity_kwh",
  "price",
  "currency",
  "hourly_visible",
];

function flowCells(flow: EnergyFlow): string[] {
  return [
    kwh(flow.producedKwh),
    kwh(flow.consumedKwh),
    kwh(flow.tradedKwh),
    kwh(flow.surplusKwh),
    kwh(flow.bankedKwh),
    kwh(flow.releasedKwh),
  ];
}

/** Имя файла называет день выгрузки и период — чтобы две не слились в одну. */
export function energyMapFilename(map: EnergyAnalytics): string {
  return `poolwatt-energy-map-${map.to.toISOString().slice(0, 10)}-${map.days}d.csv`;
}

export function energyMapCsv(map: EnergyAnalytics): string {
  const lines: string[] = [HEADER.map(cell).join(SEP)];

  for (const row of map.countries) {
    lines.push(
      [
        "country",
        row.country,
        row.country,
        "",
        row.assetCount,
        ...flowCells(row),
        kwh(row.storedKwh),
        kwh(row.storageCapacityKwh),
        "",
        "",
        "",
      ]
        .map(cell)
        .join(SEP),
    );
  }

  for (const row of map.zones) {
    lines.push(
      [
        "zone",
        row.code,
        row.country,
        row.name,
        row.assetCount,
        ...flowCells(row),
        kwh(row.storedKwh),
        kwh(row.storageCapacityKwh),
        price(row.price),
        row.currency,
        row.hourlyVisible ? "yes" : "no",
      ]
        .map(cell)
        .join(SEP),
    );
  }

  for (const row of map.hours) {
    lines.push(
      ["hour", row.hour, "", "", "", ...flowCells(row), "", "", "", "", ""]
        .map(cell)
        .join(SEP),
    );
  }

  // Ряд по суткам и разрез по типу источника есть только у подписчика
  // (этап 5 «в»): на открытой карте эти списки пустые, и разделов не будет.
  for (const row of map.daily) {
    lines.push(
      [
        "day",
        row.day.toISOString().slice(0, 10),
        "",
        "",
        "",
        ...flowCells(row),
        "",
        "",
        "",
        "",
        "",
      ]
        .map(cell)
        .join(SEP),
    );
  }

  for (const row of map.kinds) {
    lines.push(
      [
        "kind",
        row.kind,
        "",
        "",
        row.assetCount,
        kwh(row.producedKwh),
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
      ]
        .map(cell)
        .join(SEP),
    );
  }

  return BOM + lines.join(EOL) + EOL;
}
