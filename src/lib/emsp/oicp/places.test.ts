// Страна и часовой пояс точки OICP.
//
// OICP передаёт страну в alpha-3, а часовой пояс не передаёт вовсе. Пояс нужен
// тарифному движку: ограничения тарифа — местные, и ошибка в поясе означает
// ночную цену по дневной ставке.

import { describe, it, expect } from "vitest";

import { alpha2Of, timeZoneOf, PlaceUnknownError } from "./places";

describe("alpha2Of", () => {
  it("переводит alpha-3 стран запуска", () => {
    expect(alpha2Of("SVK")).toBe("SK");
    expect(alpha2Of("CZE")).toBe("CZ");
    expect(alpha2Of("POL")).toBe("PL");
    expect(alpha2Of("DEU")).toBe("DE");
    expect(alpha2Of("UKR")).toBe("UA");
  });

  it("не разбирает регистр и пробелы как часть кода", () => {
    expect(alpha2Of(" svk ")).toBe("SK");
  });

  it("пропускает уже готовый alpha-2", () => {
    // Второй хаб ходит по OCPI, где страна бывает двухзначной.
    expect(alpha2Of("SK")).toBe("SK");
  });

  it("отказывается угадывать неизвестный код", () => {
    expect(() => alpha2Of("XYZ")).toThrow(PlaceUnknownError);
    expect(() => alpha2Of("")).toThrow(PlaceUnknownError);
  });
});

describe("timeZoneOf", () => {
  it("даёт пояс однопоясной страны", () => {
    expect(timeZoneOf("SK")).toBe("Europe/Bratislava");
    expect(timeZoneOf("CZ")).toBe("Europe/Prague");
    expect(timeZoneOf("UA")).toBe("Europe/Kyiv");
  });

  it("отказывается выбирать пояс многопоясной страны", () => {
    // У США и России пояс по стране не определяется, а гадание — это цена
    // ночного тарифа, выставленная днём.
    expect(() => timeZoneOf("US")).toThrow(PlaceUnknownError);
    expect(() => timeZoneOf("RU")).toThrow(PlaceUnknownError);
  });

  it("отказывается и на Испании с Португалией", () => {
    // Канары, Мадейра и Азоры живут не по времени материка, а своего кода
    // страны у них нет: «обычно это материк» деньгами не считают.
    expect(() => timeZoneOf("ES")).toThrow(PlaceUnknownError);
    expect(() => timeZoneOf("PT")).toThrow(PlaceUnknownError);
  });

  it("отказывается на неизвестной стране", () => {
    expect(() => timeZoneOf("ZZ")).toThrow(PlaceUnknownError);
  });

  it("возвращает только пояса, которые знает сама система", () => {
    // Сторож опечаток в таблице: пояс, которого не знает Intl, до движка не
    // дойдёт, а упадёт уже здесь.
    for (const country of ["SK", "CZ", "PL", "AT", "HU", "DE", "UA", "FR", "IT"]) {
      const zone = timeZoneOf(country);
      expect(() => new Intl.DateTimeFormat("en-CA", { timeZone: zone })).not.toThrow();
    }
  });
});
