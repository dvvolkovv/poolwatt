// `ChargeDetailRecord` OICP → итоговая запись ядра.
//
// Главное: в OICP итоговая запись **не несёт денег**. Ни суммы, ни валюты, ни
// периодов — только киловатт-часы, показания счётчика и время. Сумму к
// списанию считает наш движок, и в записи это видно: разбивка хранится рядом с
// итогом, чтобы спор можно было разобрать по строкам.

import { describe, it, expect } from "vitest";

import type { CpoTariff } from "../tariff";
import { toMeasuredCdr, toCdrInput, CdrUnusableError, CdrPriceUnknownError } from "./cdr";
import type { OicpChargeDetailRecord } from "./types";

const record: OicpChargeDetailRecord = {
  SessionID: "f9a1c0de-0000-4000-8000-000000000001",
  EvseID: "SK*ABC*E100",
  PartnerProductID: "AC",
  SessionStart: "2026-12-19T10:00:00Z",
  ChargingStart: "2026-12-19T10:02:00Z",
  ChargingEnd: "2026-12-19T11:02:00Z",
  SessionEnd: "2026-12-19T11:20:00Z",
  MeterValueStart: 1000,
  MeterValueEnd: 1023.456,
  ConsumedEnergy: 23.456,
};

const tariff: CpoTariff = {
  id: "SK*ABC:AC",
  currency: "EUR",
  timeZone: "Europe/Bratislava",
  elements: [
    {
      priceComponents: [
        { type: "ENERGY", price: 0.39 },
        { type: "PARKING_TIME", price: 3 },
      ],
    },
  ],
};

describe("toMeasuredCdr — измеренная часть", () => {
  it("читает объём, время зарядки и простой", () => {
    const out = toMeasuredCdr(record, { hubId: "hubject" });
    expect(out).toMatchObject({
      hubId: "hubject",
      // В OICP отдельного `cdr_id` нет: итог приходит по `SessionID`, он же и
      // ключ идемпотентности.
      cdrId: "f9a1c0de-0000-4000-8000-000000000001",
      sessionId: "f9a1c0de-0000-4000-8000-000000000001",
      evseId: "SK*ABC*E100",
      productId: "AC",
      totalEnergyKwh: 23.456,
      // Зарядка шла час.
      totalTimeSec: 3600,
      // Сеанс длился 1 ч 20 мин, из них зарядка час — простой 20 минут.
      totalParkingSec: 1200,
      meterMismatch: false,
    });
    expect(out.startedAt.toISOString()).toBe("2026-12-19T10:02:00.000Z");
    expect(out.endedAt.toISOString()).toBe("2026-12-19T11:02:00.000Z");
  });

  it("делает ровно один период на весь сеанс", () => {
    // Более дробного разбиения в OICP нет, а раскладывать сеанс по часам
    // своими руками запрещено решением движка: это гадание на счёте водителя.
    const out = toMeasuredCdr(record, { hubId: "hubject" });
    expect(out.periods).toHaveLength(1);
    expect(out.periods[0]).toMatchObject({
      energyKwh: 23.456,
      durationSec: 3600,
      parkingSec: 1200,
    });
    // Мощности в CDR нет — и подставлять её нечем.
    expect(out.periods[0].powerKw).toBeUndefined();
  });

  it("без времени зарядки берёт время сеанса, а простой считает нулевым", () => {
    const out = toMeasuredCdr(
      { ...record, ChargingStart: undefined, ChargingEnd: undefined },
      { hubId: "hubject" },
    );
    expect(out.totalTimeSec).toBe(4800);
    expect(out.totalParkingSec).toBe(0);
  });

  it("не делает простой отрицательным", () => {
    // Зарядка «дольше» сеанса бывает от часов станции, а не от физики.
    const out = toMeasuredCdr(
      { ...record, SessionEnd: "2026-12-19T11:00:00Z" },
      { hubId: "hubject" },
    );
    expect(out.totalParkingSec).toBe(0);
  });

  it("расхождение со счётчиком отмечает, а не решает за водителя", () => {
    const out = toMeasuredCdr({ ...record, ConsumedEnergy: 25 }, { hubId: "hubject" });
    // Расчётная величина OICP — `ConsumedEnergy`, её и берём.
    expect(out.totalEnergyKwh).toBe(25);
    expect(out.meterMismatch).toBe(true);
    expect(out.meterStartKwh).toBe(1000);
    expect(out.meterEndKwh).toBe(1023.456);
  });

  it("без ConsumedEnergy считает по счётчику", () => {
    const out = toMeasuredCdr({ ...record, ConsumedEnergy: undefined }, { hubId: "hubject" });
    expect(out.totalEnergyKwh).toBe(23.456);
    expect(out.meterMismatch).toBe(false);
  });

  const bad: [string, OicpChargeDetailRecord][] = [
    ["нет SessionID", { ...record, SessionID: undefined }],
    ["нет EvseID", { ...record, EvseID: undefined }],
    [
      "нет времени вовсе",
      {
        ...record,
        SessionStart: undefined,
        SessionEnd: undefined,
        ChargingStart: undefined,
        ChargingEnd: undefined,
      },
    ],
    ["конец раньше начала", { ...record, SessionEnd: "2026-12-19T09:00:00Z" }],
    ["время не разбирается", { ...record, SessionStart: "вчера" }],
    ["объём отрицательный", { ...record, ConsumedEnergy: -1, MeterValueStart: undefined, MeterValueEnd: undefined }],
    [
      "объёма нет ни в одном поле",
      { ...record, ConsumedEnergy: undefined, MeterValueStart: undefined, MeterValueEnd: undefined },
    ],
  ];

  for (const [reason, input] of bad) {
    it(`отказывается принимать итог: ${reason}`, () => {
      expect(() => toMeasuredCdr(input, { hubId: "hubject" })).toThrow(CdrUnusableError);
    });
  }
});

describe("toCdrInput — сумма считается нашим движком", () => {
  it("считает итог по тарифу CPO и кладёт разбивку рядом", () => {
    const measured = toMeasuredCdr(record, { hubId: "hubject" });
    const input = toCdrInput(measured, tariff);
    // энергия 23,456 × 0,39 = 9,14784 → 9,15; простой 1200 с = 0,3333 ч × 3 =
    // 1,00 (0,999…) → итог 10,15
    expect(input.cpoTotal).toBe(10.15);
    expect(input.currency).toBe("EUR");
    expect(input.cdrId).toBe(measured.cdrId);
    expect(input.totalEnergyKwh).toBe(23.456);
    const breakdown = input.breakdown as { tariffId: string; lines: unknown[] };
    expect(breakdown.tariffId).toBe("SK*ABC:AC");
    expect(breakdown.lines).toHaveLength(2);
  });

  it("в сохранённых периодах видно, что цену считали мы", () => {
    const measured = toMeasuredCdr(record, { hubId: "hubject" });
    const periods = toCdrInput(measured, tariff).periods as {
      protocol: string;
      pricedBy: string;
      meterMismatch: boolean;
    };
    // Иначе через год не отличить сумму, присланную оператором, от посчитанной
    // нами: в OICP оператор сумм не присылает вовсе.
    expect(periods.protocol).toBe("OICP 2.3");
    expect(periods.pricedBy).toBe("poolwatt");
    expect(periods.meterMismatch).toBe(false);
  });

  it("без тарифа итог не выдумывает", () => {
    const measured = toMeasuredCdr(record, { hubId: "hubject" });
    expect(() => toCdrInput(measured, null)).toThrow(CdrPriceUnknownError);
  });

  it("тариф, по которому считать нечем, — тоже отказ, а не ноль", () => {
    const measured = toMeasuredCdr(record, { hubId: "hubject" });
    const nightOnly: CpoTariff = {
      ...tariff,
      elements: [
        {
          restrictions: { startTime: "22:00", endTime: "06:00" },
          priceComponents: [{ type: "ENERGY", price: 0.2 }],
        },
      ],
    };
    expect(() => toCdrInput(measured, nightOnly)).toThrow(CdrPriceUnknownError);
  });

  it("ставку НДС берёт только у тарифа", () => {
    const measured = toMeasuredCdr(record, { hubId: "hubject" });
    expect(toCdrInput(measured, tariff).vatAmount).toBeNull();

    const withVat: CpoTariff = {
      ...tariff,
      elements: [{ priceComponents: [{ type: "ENERGY", price: 0.39, vat: 20 }] }],
    };
    expect(toCdrInput(measured, withVat).vatAmount).toBeGreaterThan(0);
  });
});
