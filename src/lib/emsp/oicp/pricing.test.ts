// `PricingProductData` → элементы тарифного движка.
//
// Критерий приёмки ТЗ у движка — «цена совпадает с ручным расчётом до 0,01»,
// поэтому адаптер проверяется не только на форме, но и на цене: разобранный
// продукт прогоняется через сам движок.

import { describe, it, expect } from "vitest";

import { priceTariff, type CpoTariff } from "../tariff";
import { parseCpoTariff } from "../catalogue";
import { toTariffs, evseTariffIds } from "./pricing";
import type { OicpPricingProductData } from "./types";

const data: OicpPricingProductData = {
  OperatorID: "SK*ABC",
  OperatorName: "Nabíjačky s.r.o.",
  PricingDefaultPrice: 0.45,
  PricingDefaultPriceCurrency: "EUR",
  PricingDefaultReferenceUnit: "KILOWATT_HOUR",
  PricingProductDataRecords: [
    {
      ProductID: "AC",
      ReferenceUnit: "KILOWATT_HOUR",
      ProductPriceCurrency: "EUR",
      PricePerReferenceUnit: 0.39,
      MaximumProductChargingPower: 22,
      IsValid24hours: true,
    },
  ],
};

function asTariff(input: ReturnType<typeof toTariffs>["tariffs"][number]): CpoTariff {
  return parseCpoTariff({
    tariffId: input.tariffId,
    currency: input.currency,
    timeZone: "Europe/Bratislava",
    elements: input.elements,
  });
}

describe("toTariffs — продукт в тариф", () => {
  it("называет сторону и приставляет оператора к идентификатору продукта", () => {
    const out = toTariffs(data, { hubId: "hubject" });
    expect(out.party).toMatchObject({ countryCode: "SK", partyId: "ABC", role: "CPO" });
    // `ProductID` вроде «AC» есть у многих операторов, а ключ тарифа в базе —
    // `hubId + tariffId`: без приставки тарифы двух CPO затёрли бы друг друга.
    expect(out.tariffs[0].tariffId).toBe("SK*ABC:AC");
    expect(out.tariffs[0].currency).toBe("EUR");
  });

  it("переводит киловатт-час в цену за энергию", () => {
    const tariff = asTariff(toTariffs(data, { hubId: "hubject" }).tariffs[0]);
    const out = priceTariff(tariff, [
      { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 23.456, durationSec: 1800 },
    ]);
    // 23,456 × 0,39 = 9,14784 → 9,15
    expect(out.cpoTotal).toBe(9.15);
  });

  it("переводит час и минуту в цену за время", () => {
    const hourly = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          { ProductID: "H", ReferenceUnit: "HOUR", ProductPriceCurrency: "EUR", PricePerReferenceUnit: 4 },
        ],
      },
      { hubId: "hubject" },
    ).tariffs[0];
    expect(asTariff(hourly).elements[0].priceComponents[0]).toMatchObject({
      type: "TIME",
      price: 4,
    });

    const perMinute = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          {
            ProductID: "M",
            ReferenceUnit: "MINUTE",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.07,
          },
        ],
      },
      { hubId: "hubject" },
    ).tariffs[0];
    // Движок считает время в часах: 0,07 за минуту = 4,20 за час.
    expect(asTariff(perMinute).elements[0].priceComponents[0]).toMatchObject({
      type: "TIME",
      price: 4.2,
    });
  });

  it("берёт валюту оператора, когда у продукта своей нет", () => {
    const out = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          { ProductID: "AC", ReferenceUnit: "KILOWATT_HOUR", PricePerReferenceUnit: 0.39 },
        ],
      },
      { hubId: "hubject" },
    );
    expect(out.tariffs[0].currency).toBe("EUR");
  });

  it("мощность продукта ограничением не становится", () => {
    // Соблазн есть, но в CDR OICP мощности нет ни в одном поле, а элемент с
    // ограничением по мощности движок на сеансе без мощности не выберет —
    // неоплачиваемым стал бы каждый роуминговый сеанс. Продукт сеанса называет
    // сам CPO полем `PartnerProductID`.
    const tariff = asTariff(toTariffs(data, { hubId: "hubject" }).tariffs[0]);
    expect(tariff.elements[0].restrictions).toBeUndefined();
    const out = priceTariff(tariff, [
      { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 10, durationSec: 1800 },
    ]);
    expect(out.cpoTotal).toBe(3.9);
  });

  it("ставку НДС не подставляет: в OICP её нет вовсе", () => {
    const tariff = asTariff(toTariffs(data, { hubId: "hubject" }).tariffs[0]);
    expect(tariff.elements[0].priceComponents[0].vat).toBeNull();
  });
});

describe("toTariffs — окна действия продукта", () => {
  it("делает элемент на каждое окно и переводит дни", () => {
    const out = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          {
            ProductID: "AC",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.39,
            ProductAvailabilityTimes: [
              { on: "Workdays", Periods: [{ begin: "08:00", end: "20:00" }] },
              { on: "Weekend", Periods: [{ begin: "00:00", end: "24:00" }] },
            ],
          },
        ],
      },
      { hubId: "hubject" },
    );
    const tariff = asTariff(out.tariffs[0]);
    expect(tariff.elements).toHaveLength(2);
    expect(tariff.elements[0].restrictions).toMatchObject({
      startTime: "08:00",
      endTime: "20:00",
      dayOfWeek: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"],
    });
    expect(tariff.elements[1].restrictions).toMatchObject({
      dayOfWeek: ["SATURDAY", "SUNDAY"],
    });
    // «00:00–24:00» — это не окно, а отсутствие окна.
    expect(tariff.elements[1].restrictions?.startTime).toBeUndefined();
  });

  it("Everyday оставляет элемент без дней недели", () => {
    const out = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          {
            ProductID: "AC",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.39,
            ProductAvailabilityTimes: [{ on: "Everyday", Periods: [{ begin: "22:00", end: "06:00" }] }],
          },
        ],
      },
      { hubId: "hubject" },
    );
    const restrictions = asTariff(out.tariffs[0]).elements[0].restrictions;
    expect(restrictions?.dayOfWeek).toBeUndefined();
    // Окно через полночь движок понимает сам.
    expect(restrictions).toMatchObject({ startTime: "22:00", endTime: "06:00" });
  });

  it("ночной продукт не считает дневной сеанс бесплатным", () => {
    // Движок на таком сеансе отказывает — и это правильнее ноля.
    const out = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          {
            ProductID: "N",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.2,
            ProductAvailabilityTimes: [{ on: "Everyday", Periods: [{ begin: "22:00", end: "06:00" }] }],
          },
        ],
      },
      { hubId: "hubject" },
    );
    expect(() =>
      priceTariff(asTariff(out.tariffs[0]), [
        { startedAt: new Date("2026-12-19T11:00:00Z"), energyKwh: 10, durationSec: 1800 },
      ]),
    ).toThrow();
  });
});

describe("toTariffs — дополнительные платы", () => {
  it("плату за простой переводит в размерность простоя", () => {
    const out = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          {
            ProductID: "AC",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.39,
            AdditionalReferences: [
              {
                AdditionalReference: "PARKING FEE",
                AdditionalReferenceUnit: "MINUTE",
                PricePerAdditionalReferenceUnit: 0.05,
              },
            ],
          },
        ],
      },
      { hubId: "hubject" },
    );
    const components = asTariff(out.tariffs[0]).elements[0].priceComponents;
    // 0,05 за минуту простоя = 3,00 за час.
    expect(components).toContainEqual(
      expect.objectContaining({ type: "PARKING_TIME", price: 3 }),
    );
  });

  it("плату за сеанс переводит в разовую", () => {
    const out = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          {
            ProductID: "AC",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.39,
            AdditionalReferences: [
              { AdditionalReference: "FEE", PricePerAdditionalReferenceUnit: 0.5 },
            ],
          },
        ],
      },
      { hubId: "hubject" },
    );
    expect(asTariff(out.tariffs[0]).elements[0].priceComponents).toContainEqual(
      expect.objectContaining({ type: "FLAT", price: 0.5 }),
    );
  });

  it("минимальную и максимальную плату выразить не берётся", () => {
    // Потерять минимальную плату — недосчитать водителю, потерять
    // максимальную — пересчитать. Такой продукт в каталог не идёт вовсе.
    for (const reference of ["MINIMUM FEE", "MAXIMUM FEE"]) {
      const out = toTariffs(
        {
          ...data,
          PricingProductDataRecords: [
            {
              ProductID: "AC",
              ReferenceUnit: "KILOWATT_HOUR",
              ProductPriceCurrency: "EUR",
              PricePerReferenceUnit: 0.39,
              AdditionalReferences: [
                { AdditionalReference: reference, PricePerAdditionalReferenceUnit: 5 },
              ],
            },
          ],
        },
        { hubId: "hubject" },
      );
      expect(out.tariffs).toEqual([]);
      expect(out.rejected[0]).toMatchObject({ tariffId: "SK*ABC:AC" });
      expect(out.rejected[0].reason).toContain(reference);
    }
  });
});

describe("toTariffs — чего не принимаем", () => {
  const bad: [string, Record<string, unknown>][] = [
    ["нет ProductID", { ReferenceUnit: "KILOWATT_HOUR", PricePerReferenceUnit: 0.3, ProductPriceCurrency: "EUR" }],
    ["незнакомая размерность", { ProductID: "X", ReferenceUnit: "LITRE", PricePerReferenceUnit: 0.3, ProductPriceCurrency: "EUR" }],
    ["нет цены", { ProductID: "X", ReferenceUnit: "KILOWATT_HOUR", ProductPriceCurrency: "EUR" }],
    ["цена отрицательная", { ProductID: "X", ReferenceUnit: "KILOWATT_HOUR", PricePerReferenceUnit: -1, ProductPriceCurrency: "EUR" }],
    ["валюта не по ISO", { ProductID: "X", ReferenceUnit: "KILOWATT_HOUR", PricePerReferenceUnit: 0.3, ProductPriceCurrency: "евро" }],
  ];

  for (const [reason, record] of bad) {
    it(`отклоняет продукт: ${reason}`, () => {
      const out = toTariffs(
        { ...data, PricingDefaultPriceCurrency: undefined, PricingProductDataRecords: [record] },
        { hubId: "hubject" },
      );
      expect(out.tariffs).toEqual([]);
      expect(out.rejected).toHaveLength(1);
    });
  }

  it("без оператора не берётся называть сторону", () => {
    expect(() => toTariffs({ ...data, OperatorID: undefined }, { hubId: "hubject" })).toThrow();
  });

  it("цена ноль — это цена, и она принимается", () => {
    // Бесплатная зарядка бывает; выдумывать её нельзя, но и отвергать
    // объявленную оператором нечего.
    const out = toTariffs(
      {
        ...data,
        PricingProductDataRecords: [
          { ProductID: "FREE", ReferenceUnit: "KILOWATT_HOUR", ProductPriceCurrency: "EUR", PricePerReferenceUnit: 0 },
        ],
      },
      { hubId: "hubject" },
    );
    expect(out.tariffs).toHaveLength(1);
  });
});

describe("evseTariffIds", () => {
  it("раздаёт точкам список продуктов с приставкой оператора", () => {
    const out = evseTariffIds([
      { EvseID: "SK*ABC*E100", EvseIDProductList: ["AC", "DC"] },
      { EvseID: "SK*ABC*E101", EvseIDProductList: ["AC"] },
    ]);
    expect(out).toEqual([
      { evseId: "SK*ABC*E100", tariffIds: ["SK*ABC:AC", "SK*ABC:DC"] },
      { evseId: "SK*ABC*E101", tariffIds: ["SK*ABC:AC"] },
    ]);
  });

  it("оператора берёт из самого EvseID, а не из чужого поля", () => {
    // `ProviderID` в этом сообщении — это мы, а не CPO.
    const out = evseTariffIds([
      { EvseID: "CZ-XYZ-E7", ProviderID: "SK-PWT", EvseIDProductList: ["AC"] },
    ]);
    expect(out[0].tariffIds).toEqual(["CZ*XYZ:AC"]);
  });

  it("точку без разбираемого EvseID пропускает", () => {
    const out = evseTariffIds([{ EvseID: "мусор", EvseIDProductList: ["AC"] }]);
    expect(out).toEqual([]);
  });

  it("пустой список продуктов — это не тариф, а его отсутствие", () => {
    const out = evseTariffIds([{ EvseID: "SK*ABC*E100", EvseIDProductList: [] }]);
    expect(out).toEqual([{ evseId: "SK*ABC*E100", tariffIds: [] }]);
  });
});
