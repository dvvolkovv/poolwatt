// Куда едем: разбор ответа Nominatim. Сеть в тестах не трогается.

import { describe, it, expect } from "vitest";
import { parsePlaces, parseCoordinates } from "./geocode";

const RECORDED = [
  {
    place_id: 1,
    lat: "48.2083537",
    lon: "16.3725042",
    display_name: "Wien, Österreich",
    type: "city",
  },
  {
    place_id: 2,
    lat: "bad",
    lon: "16.0",
    display_name: "Broken",
  },
];

describe("parsePlaces", () => {
  it("читает место с координатами и именем", () => {
    const places = parsePlaces(RECORDED);
    expect(places).toHaveLength(1);
    expect(places[0].label).toBe("Wien, Österreich");
    expect(places[0].lat).toBeCloseTo(48.2083537, 5);
    expect(places[0].lng).toBeCloseTo(16.3725042, 5);
  });

  it("мусор вместо ответа — пусто", () => {
    expect(parsePlaces(null)).toEqual([]);
    expect(parsePlaces({})).toEqual([]);
    expect(parsePlaces([{ lat: "1" }])).toEqual([]);
  });
});

describe("parseCoordinates", () => {
  it("понимает «48.15, 17.11», как их пишет человек", () => {
    expect(parseCoordinates("48.15, 17.11")).toEqual({ lat: 48.15, lng: 17.11 });
    expect(parseCoordinates("48.15 17.11")).toEqual({ lat: 48.15, lng: 17.11 });
    expect(parseCoordinates("-33.9,18.4")).toEqual({ lat: -33.9, lng: 18.4 });
  });

  it("не принимает названия и числа вне земли", () => {
    expect(parseCoordinates("Wien")).toBeNull();
    expect(parseCoordinates("91, 17")).toBeNull();
    expect(parseCoordinates("48.15, 200")).toBeNull();
    expect(parseCoordinates("")).toBeNull();
  });
});
