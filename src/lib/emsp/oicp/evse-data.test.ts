// `EVSEDataRecord` → каталог станций ядра.
//
// Главное расхождение протокола и ядра: в OICP нет станции, есть точка с
// плоским списком разъёмов. Станция собирается группировкой, и от ключа
// группировки зависит, не развалится ли один двор на две точки на карте.

import { describe, it, expect } from "vitest";

import { toCatalogue, statusOf } from "./evse-data";
import type { OicpEvseDataRecord } from "./types";

const base: OicpEvseDataRecord = {
  EvseID: "SK*ABC*E100",
  OperatorID: "SK*ABC",
  OperatorName: "Nabíjačky s.r.o.",
  ChargingStationNames: [
    { lang: "sk", value: "Aupark" },
    { lang: "en", value: "Aupark Mall" },
  ],
  Address: {
    Country: "SVK",
    City: "Bratislava",
    Street: "Einsteinova",
    HouseNum: "18",
    PostalCode: "85101",
  },
  GeoCoordinates: { DecimalDegree: { Latitude: "48.1234", Longitude: "17.1056" } },
  Plugs: ["Type 2 Outlet"],
  ChargingFacilities: [{ PowerType: "AC_3_PHASE", Power: 22, Voltage: 400, Amperage: 32 }],
  AuthenticationModes: ["NFC RFID Classic", "REMOTE"],
  IsOpen24Hours: true,
};

describe("toCatalogue — сторона и станция", () => {
  it("называет сторону по OperatorID", () => {
    const out = toCatalogue([base], { hubId: "hubject" });
    expect(out.groups).toHaveLength(1);
    expect(out.groups[0].party).toMatchObject({
      hubId: "hubject",
      countryCode: "SK",
      partyId: "ABC",
      role: "CPO",
      name: "Nabíjačky s.r.o.",
      status: "UNKNOWN",
    });
  });

  it("переводит страну, пояс, адрес и координаты", () => {
    const location = toCatalogue([base], { hubId: "hubject" }).groups[0].locations[0];
    expect(location).toMatchObject({
      name: "Aupark Mall",
      address: "Einsteinova 18",
      city: "Bratislava",
      postalCode: "85101",
      countryCode: "SK",
      latitude: 48.1234,
      longitude: 17.1056,
      timeZone: "Europe/Bratislava",
    });
    expect(location.evses).toHaveLength(1);
    expect(location.evses[0]).toMatchObject({ evseId: "SK*ABC*E100", maxPowerKw: 22 });
    expect(location.evses[0].capabilities).toEqual(["RFID_READER", "REMOTE_START_STOP_CAPABLE"]);
  });

  it("читает координаты и в виде Google, и числами", () => {
    const google = toCatalogue(
      [{ ...base, GeoCoordinates: { Google: { Coordinates: "48.1234 17.1056" } } }],
      { hubId: "hubject" },
    ).groups[0].locations[0];
    expect(google).toMatchObject({ latitude: 48.1234, longitude: 17.1056 });

    const numbers = toCatalogue(
      [{ ...base, GeoCoordinates: { DecimalDegree: { Latitude: 48.1234, Longitude: 17.1056 } } }],
      { hubId: "hubject" },
    ).groups[0].locations[0];
    expect(numbers).toMatchObject({ latitude: 48.1234, longitude: 17.1056 });
  });
});

describe("toCatalogue — группировка точек в станцию", () => {
  it("собирает точки одного ChargingPoolID в одну станцию", () => {
    const out = toCatalogue(
      [
        { ...base, EvseID: "SK*ABC*E100", ChargingPoolID: "SK*ABC*P1" },
        { ...base, EvseID: "SK*ABC*E101", ChargingPoolID: "SK*ABC*P1" },
      ],
      { hubId: "hubject" },
    );
    expect(out.groups[0].locations).toHaveLength(1);
    expect(out.groups[0].locations[0].locationId).toBe("pool:SK*ABC*P1");
    expect(out.groups[0].locations[0].evses.map((e) => e.evseId)).toEqual([
      "SK*ABC*E100",
      "SK*ABC*E101",
    ]);
  });

  it("без пула собирает по оператору и адресу, а не по координатам", () => {
    // Шестой знак координаты у двух точек одного двора различается почти
    // всегда — по координатам станция развалилась бы на две.
    const out = toCatalogue(
      [
        base,
        {
          ...base,
          EvseID: "SK*ABC*E101",
          GeoCoordinates: { DecimalDegree: { Latitude: "48.123411", Longitude: "17.105622" } },
        },
      ],
      { hubId: "hubject" },
    );
    expect(out.groups[0].locations).toHaveLength(1);
    expect(out.groups[0].locations[0].locationId).toMatch(/^addr:[0-9a-f]{16}$/);
  });

  it("даёт один и тот же locationId на повторной выгрузке", () => {
    const first = toCatalogue([base], { hubId: "hubject" }).groups[0].locations[0].locationId;
    const second = toCatalogue([base], { hubId: "hubject" }).groups[0].locations[0].locationId;
    expect(second).toBe(first);
  });

  it("разных операторов не смешивает", () => {
    const out = toCatalogue(
      [base, { ...base, EvseID: "CZ*XYZ*E1", OperatorID: "CZ*XYZ", OperatorName: "Jiný" }],
      { hubId: "hubject" },
    );
    expect(out.groups).toHaveLength(2);
    expect(out.groups.map((g) => g.party.partyId).sort()).toEqual(["ABC", "XYZ"]);
  });
});

describe("toCatalogue — чего не принимаем", () => {
  const cases: [string, OicpEvseDataRecord][] = [
    ["нет EvseID", { ...base, EvseID: undefined }],
    ["нет OperatorID", { ...base, OperatorID: undefined }],
    ["оператор телефонным номером", { ...base, OperatorID: "+421*822" }],
    ["нет координат", { ...base, GeoCoordinates: undefined }],
    ["координаты вне допустимого", {
      ...base,
      GeoCoordinates: { DecimalDegree: { Latitude: "95", Longitude: "17" } },
    }],
    ["нет города", { ...base, Address: { ...base.Address, City: undefined } }],
    ["неизвестная страна", { ...base, Address: { ...base.Address, Country: "XYZ" } }],
    ["страна без одного пояса", { ...base, Address: { ...base.Address, Country: "ESP" } }],
  ];

  for (const [reason, record] of cases) {
    it(`пропускает точку с причиной: ${reason}`, () => {
      const out = toCatalogue([record], { hubId: "hubject" });
      expect(out.groups).toEqual([]);
      expect(out.skipped).toHaveLength(1);
      expect(out.skipped[0].reason).toBeTruthy();
    });
  }

  it("берёт явный пояс станции, если CPO его передал", () => {
    // Тогда и многопоясная страна проходит: пояс не угадан, а назван. Канары —
    // ровно тот случай, ради которого Испании нет в таблице поясов.
    const out = toCatalogue(
      [{ ...base, Address: { ...base.Address, Country: "ESP", Timezone: "Atlantic/Canary" } }],
      { hubId: "hubject" },
    );
    expect(out.groups[0].locations[0].timeZone).toBe("Atlantic/Canary");
  });

  it("не принимает выдуманный пояс", () => {
    const out = toCatalogue(
      [{ ...base, Address: { ...base.Address, Timezone: "Europe/Poolwatt" } }],
      { hubId: "hubject" },
    );
    expect(out.skipped).toHaveLength(1);
  });

  it("сообщает о названиях разъёмов, которых не знает", () => {
    const out = toCatalogue([{ ...base, Plugs: ["Tesla Connector"] }], { hubId: "hubject" });
    expect(out.unknownPlugs).toEqual([{ evseId: "SK*ABC*E100", plugs: ["Tesla Connector"] }]);
    // Сама точка в каталоге: розетка настоящая.
    expect(out.groups[0].locations[0].evses[0].connectors).toHaveLength(1);
  });
});

describe("statusOf", () => {
  it("переводит состояния точки", () => {
    expect(statusOf({ EvseID: "E1", EvseStatus: "Available" })).toMatchObject({
      evseId: "E1",
      status: "AVAILABLE",
    });
    expect(statusOf({ EvseID: "E1", EvseStatus: "Occupied" }).status).toBe("OCCUPIED");
    expect(statusOf({ EvseID: "E1", EvseStatus: "Reserved" }).status).toBe("RESERVED");
    expect(statusOf({ EvseID: "E1", EvseStatus: "OutOfService" }).status).toBe("OUTOFSERVICE");
    expect(statusOf({ EvseID: "E1", EvseStatus: "Unknown" }).status).toBe("UNKNOWN");
  });

  it("«точка не найдена» не считает ни свободной, ни сломанной", () => {
    // Это ответ о хабе, а не о зарядной точке: ни «свободна», ни «не работает»
    // не были бы правдой. Из каталога точку не убираем — убирает только полная
    // выгрузка.
    const out = statusOf({ EvseID: "E1", EvseStatus: "EvseNotFound" });
    expect(out.status).toBe("UNKNOWN");
    expect(out.note).toMatch(/хаб/i);
  });

  it("незнакомое слово состояния не выдаёт за известное", () => {
    const out = statusOf({ EvseID: "E1", EvseStatus: "Blinking" });
    expect(out.status).toBe("UNKNOWN");
    expect(out.note).toContain("Blinking");
  });

  it("без EvseID отказывает", () => {
    expect(() => statusOf({ EvseStatus: "Available" })).toThrow();
  });
});
