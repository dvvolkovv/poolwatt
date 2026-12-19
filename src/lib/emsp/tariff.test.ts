// Тарифный движок CPO — этап 1 единого ТЗ, пункт 7 перечня сдачи.
//
// Критерий приёмки ТЗ: «цена совпадает с ручным расчётом до 0,01». Поэтому у
// каждого случая в комментарии стоит ручной счёт, а не только ожидаемое
// число: разойдётся движок — будет видно, где именно.

import { describe, it, expect } from "vitest";
import { priceTariff, TariffUnknownError, type CpoTariff } from "./tariff";

const TZ = "Europe/Bratislava";

const energyOnly: CpoTariff = {
  id: "t-energy",
  currency: "EUR",
  timeZone: TZ,
  elements: [{ priceComponents: [{ type: "ENERGY", price: 0.39 }] }],
};

describe("priceTariff — размерности", () => {
  it("считает одну энергию", () => {
    const out = priceTariff(energyOnly, [
      {
        startedAt: new Date("2026-12-19T10:00:00Z"),
        energyKwh: 23.456,
        durationSec: 1800,
      },
    ]);
    // 23,456 × 0,39 = 9,14784 → 9,15
    expect(out.cpoTotal).toBe(9.15);
    expect(out.currency).toBe("EUR");
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatchObject({
      type: "ENERGY",
      quantity: 23.456,
      unitPrice: 0.39,
      amount: 9.15,
      vat: null,
      tariffElementIndex: 0,
    });
    expect(out.vatAmount).toBeNull();
  });

  it("энергия плюс время", () => {
    const t: CpoTariff = {
      id: "t2",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          priceComponents: [
            { type: "ENERGY", price: 0.35 },
            { type: "TIME", price: 6 },
          ],
        },
      ],
    };
    const out = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T10:00:00Z"),
        energyKwh: 20,
        durationSec: 2700,
      },
    ]);
    // энергия 20 × 0,35 = 7,00; время 0,75 ч × 6 = 4,50 → 11,50
    expect(out.cpoTotal).toBe(11.5);
    expect(out.lines.map((line) => line.type)).toEqual(["ENERGY", "TIME"]);
  });

  it("плата за сеанс берётся один раз на сеанс, а не на период", () => {
    const t: CpoTariff = {
      id: "t3",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          priceComponents: [
            { type: "FLAT", price: 0.5 },
            { type: "ENERGY", price: 0.3 },
          ],
        },
      ],
    };
    const out = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T10:00:00Z"),
        energyKwh: 5,
        durationSec: 600,
      },
      {
        startedAt: new Date("2026-12-19T10:10:00Z"),
        energyKwh: 5,
        durationSec: 600,
      },
    ]);
    // 0,50 за сеанс + 10 × 0,30 = 3,50
    expect(out.cpoTotal).toBe(3.5);
    const flat = out.lines.find((line) => line.type === "FLAT");
    expect(flat?.quantity).toBe(1);
  });

  it("простой считается отдельной строкой", () => {
    const t: CpoTariff = {
      id: "t4",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          priceComponents: [
            { type: "ENERGY", price: 0.3 },
            { type: "PARKING_TIME", price: 12 },
          ],
        },
      ],
    };
    const out = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T10:00:00Z"),
        energyKwh: 10,
        durationSec: 1800,
        parkingSec: 900,
      },
    ]);
    // 10 × 0,30 = 3,00; простой 0,25 ч × 12 = 3,00 → 6,00
    expect(out.cpoTotal).toBe(6);
  });

  it("шаг тарификации применяется к сумме за сеанс, а не к периоду", () => {
    const t: CpoTariff = {
      id: "t5",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        { priceComponents: [{ type: "ENERGY", price: 0.4, stepSize: 1000 }] },
      ],
    };
    const out = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T10:00:00Z"),
        energyKwh: 1.2,
        durationSec: 600,
      },
      {
        startedAt: new Date("2026-12-19T10:10:00Z"),
        energyKwh: 1.3,
        durationSec: 600,
      },
    ]);
    // сумма 2,5 кВт·ч, шаг 1 кВт·ч → 3 кВт·ч × 0,40 = 1,20
    // (по периодам вышло бы 2 + 2 = 4 кВт·ч и 1,60 — водитель переплатил бы)
    expect(out.lines[0].quantity).toBe(3);
    expect(out.cpoTotal).toBe(1.2);
  });

  it("шаг времени — в секундах", () => {
    const t: CpoTariff = {
      id: "t5b",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          priceComponents: [
            { type: "ENERGY", price: 0 },
            { type: "TIME", price: 8, stepSize: 900 },
          ],
        },
      ],
    };
    const out = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T10:00:00Z"),
        energyKwh: 1,
        durationSec: 1000,
      },
    ]);
    // 1000 с → шаг 15 мин → 1800 с = 0,5 ч × 8 = 4,00
    const time = out.lines.find((line) => line.type === "TIME");
    expect(time?.quantity).toBe(0.5);
    expect(out.cpoTotal).toBe(4);
  });

  it("НДС, который передал CPO, виден в строке и в сумме", () => {
    const t: CpoTariff = {
      id: "t6",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        { priceComponents: [{ type: "ENERGY", price: 0.5, vat: 20 }] },
      ],
    };
    const out = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T10:00:00Z"),
        energyKwh: 10,
        durationSec: 600,
      },
    ]);
    // 5,00 без НДС; НДС 20 % = 1,00
    expect(out.lines[0].vat).toBe(20);
    expect(out.vatAmount).toBe(1);
  });
});

describe("priceTariff — ограничения элементов", () => {
  const dayNight: CpoTariff = {
    id: "t7",
    currency: "EUR",
    timeZone: TZ,
    elements: [
      {
        restrictions: { startTime: "22:00", endTime: "06:00" },
        priceComponents: [{ type: "ENERGY", price: 0.2 }],
      },
      { priceComponents: [{ type: "ENERGY", price: 0.5 }] },
    ],
  };

  it("ночной элемент выбирается по часовому поясу станции", () => {
    // 21:30 UTC = 22:30 в Братиславе зимой → ночь
    const night = priceTariff(dayNight, [
      {
        startedAt: new Date("2026-12-19T21:30:00Z"),
        energyKwh: 10,
        durationSec: 600,
      },
    ]);
    expect(night.cpoTotal).toBe(2);
    // 12:00 UTC = 13:00 в Братиславе → день
    const day = priceTariff(dayNight, [
      {
        startedAt: new Date("2026-12-19T12:00:00Z"),
        energyKwh: 10,
        durationSec: 600,
      },
    ]);
    expect(day.cpoTotal).toBe(5);
  });

  it("сеанс через границу тарифа считается по периодам CDR", () => {
    const out = priceTariff(dayNight, [
      {
        startedAt: new Date("2026-12-19T20:30:00Z"),
        energyKwh: 10,
        durationSec: 1800,
      },
      {
        startedAt: new Date("2026-12-19T21:30:00Z"),
        energyKwh: 10,
        durationSec: 1800,
      },
    ]);
    // день 10 × 0,50 = 5,00 плюс ночь 10 × 0,20 = 2,00 → 7,00
    expect(out.cpoTotal).toBe(7);
    expect(out.lines.map((line) => line.tariffElementIndex).sort()).toEqual([
      0, 1,
    ]);
  });

  it("выходной элемент по дню недели", () => {
    const t: CpoTariff = {
      id: "t8",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          restrictions: { dayOfWeek: ["SATURDAY", "SUNDAY"] },
          priceComponents: [{ type: "ENERGY", price: 0.25 }],
        },
        { priceComponents: [{ type: "ENERGY", price: 0.45 }] },
      ],
    };
    // 19.12.2026 — суббота
    const sat = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T12:00:00Z"),
        energyKwh: 10,
        durationSec: 600,
      },
    ]);
    expect(sat.cpoTotal).toBe(2.5);
    // 21.12.2026 — понедельник
    const mon = priceTariff(t, [
      {
        startedAt: new Date("2026-12-21T12:00:00Z"),
        energyKwh: 10,
        durationSec: 600,
      },
    ]);
    expect(mon.cpoTotal).toBe(4.5);
  });

  it("быстрый разъём дороже — ограничение по мощности", () => {
    const t: CpoTariff = {
      id: "t9",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          restrictions: { minPowerKw: 50 },
          priceComponents: [{ type: "ENERGY", price: 0.59 }],
        },
        { priceComponents: [{ type: "ENERGY", price: 0.39 }] },
      ],
    };
    const fast = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T12:00:00Z"),
        energyKwh: 10,
        durationSec: 600,
        powerKw: 120,
      },
    ]);
    expect(fast.cpoTotal).toBe(5.9);
    const slow = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T12:00:00Z"),
        energyKwh: 10,
        durationSec: 600,
        powerKw: 11,
      },
    ]);
    expect(slow.cpoTotal).toBe(3.9);
  });

  it("ограничение по дате смотрит на местную дату станции", () => {
    const t: CpoTariff = {
      id: "t11",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          restrictions: { startDate: "2026-12-20", endDate: "2026-12-31" },
          priceComponents: [{ type: "ENERGY", price: 0.1 }],
        },
        { priceComponents: [{ type: "ENERGY", price: 0.5 }] },
      ],
    };
    // 19.12 23:30 UTC — это уже 20.12 00:30 в Братиславе, акция действует
    const inside = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T23:30:00Z"),
        energyKwh: 10,
        durationSec: 600,
      },
    ]);
    expect(inside.cpoTotal).toBe(1);
    const before = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T12:00:00Z"),
        energyKwh: 10,
        durationSec: 600,
      },
    ]);
    expect(before.cpoTotal).toBe(5);
  });

  it("ограничение по объёму сеанса считается от всего сеанса", () => {
    const t: CpoTariff = {
      id: "t12",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          restrictions: { minKwh: 20 },
          priceComponents: [{ type: "ENERGY", price: 0.3 }],
        },
        { priceComponents: [{ type: "ENERGY", price: 0.45 }] },
      ],
    };
    // два периода по 12 кВт·ч: порознь ни один не дотягивает до 20, сеанс — да
    const out = priceTariff(t, [
      {
        startedAt: new Date("2026-12-19T12:00:00Z"),
        energyKwh: 12,
        durationSec: 600,
      },
      {
        startedAt: new Date("2026-12-19T12:10:00Z"),
        energyKwh: 12,
        durationSec: 600,
      },
    ]);
    expect(out.cpoTotal).toBe(7.2); // 24 × 0,30
  });
});

describe("priceTariff — отказы", () => {
  it("тариф без элементов — отказ", () => {
    expect(() =>
      priceTariff({ ...energyOnly, elements: [] }, [
        {
          startedAt: new Date("2026-12-19T12:00:00Z"),
          energyKwh: 1,
          durationSec: 60,
        },
      ]),
    ).toThrow(TariffUnknownError);
  });

  it("валюта не ISO 4217 — отказ", () => {
    expect(() =>
      priceTariff({ ...energyOnly, currency: "euro" }, [
        {
          startedAt: new Date("2026-12-19T12:00:00Z"),
          energyKwh: 1,
          durationSec: 60,
        },
      ]),
    ).toThrow(TariffUnknownError);
  });

  it("сеанс без периодов — отказ: считать нечего", () => {
    expect(() => priceTariff(energyOnly, [])).toThrow(TariffUnknownError);
  });

  it("почасовой тариф без цены за энергию считается", () => {
    // `ReferenceUnit: HOUR` в OICP — обычный продукт станции переменного тока.
    const t: CpoTariff = {
      id: "t-hour",
      currency: "EUR",
      timeZone: TZ,
      elements: [{ priceComponents: [{ type: "TIME", price: 4 }] }],
    };
    const out = priceTariff(t, [
      { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 12, durationSec: 5400 },
    ]);
    // 5400 с = 1,5 ч × 4,00 = 6,00
    expect(out.cpoTotal).toBe(6);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatchObject({ type: "TIME", quantity: 1.5, amount: 6 });
  });

  it("тариф, из которого не следует ни одна цена, — не тариф", () => {
    const t: CpoTariff = {
      id: "t10",
      currency: "EUR",
      timeZone: TZ,
      elements: [
        {
          restrictions: { minPowerKw: 150 },
          priceComponents: [{ type: "ENERGY", price: 0.6 }],
        },
      ],
    };
    expect(() =>
      priceTariff(t, [
        {
          startedAt: new Date("2026-12-19T12:00:00Z"),
          energyKwh: 10,
          durationSec: 600,
          powerKw: 11,
        },
      ]),
    ).toThrow(TariffUnknownError);
  });
});
