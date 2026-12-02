import { describe, it, expect } from "vitest";
import { distanceKm } from "./areas";
import {
  accuracyCircle,
  accuracyRadiusM,
  MAX_ACCURACY_M,
  MIN_ACCURACY_M,
  movedEnough,
} from "./me-position";

const BRATISLAVA = { lat: 48.1486, lng: 17.1077 };

describe("accuracyRadiusM", () => {
  it("маленькую погрешность поднимает до минимума: кружок в метр не виден", () => {
    expect(accuracyRadiusM(3)).toBe(MIN_ACCURACY_M);
  });

  it("огромную погрешность обрезает: круг на полгорода только мешает", () => {
    expect(accuracyRadiusM(50_000)).toBe(MAX_ACCURACY_M);
  });

  it("обычную погрешность оставляет как есть", () => {
    expect(accuracyRadiusM(42)).toBe(42);
  });

  it("без погрешности берёт минимум, а не ноль", () => {
    expect(accuracyRadiusM(null)).toBe(MIN_ACCURACY_M);
    expect(accuracyRadiusM(undefined)).toBe(MIN_ACCURACY_M);
    expect(accuracyRadiusM(Number.NaN)).toBe(MIN_ACCURACY_M);
  });
});

describe("accuracyCircle", () => {
  it("замкнутый многоугольник", () => {
    const circle = accuracyCircle({ ...BRATISLAVA, accuracyM: 100 });
    const ring = circle.geometry.coordinates[0];
    expect(ring.length).toBeGreaterThan(16);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it("каждая вершина — на радиусе погрешности от точки", () => {
    const radius = 250;
    const circle = accuracyCircle({ ...BRATISLAVA, accuracyM: radius });
    for (const [lng, lat] of circle.geometry.coordinates[0]) {
      const metres = distanceKm(BRATISLAVA, { lat, lng }) * 1000;
      expect(metres).toBeGreaterThan(radius * 0.97);
      expect(metres).toBeLessThan(radius * 1.03);
    }
  });

  it("на широте Вильнюса круг остаётся кругом, а не овалом", () => {
    const vilnius = { lat: 54.6872, lng: 25.2797, accuracyM: 500 };
    const ring = accuracyCircle(vilnius).geometry.coordinates[0];
    const metres = ring.map(
      ([lng, lat]) => distanceKm(vilnius, { lat, lng }) * 1000,
    );
    expect(Math.max(...metres) - Math.min(...metres)).toBeLessThan(25);
  });
});

describe("movedEnough", () => {
  it("первая засечка — всегда движение", () => {
    expect(movedEnough(null, { ...BRATISLAVA, accuracyM: 20 })).toBe(true);
  });

  it("дрожание в метр не считается движением", () => {
    const was = { ...BRATISLAVA, accuracyM: 20 };
    const now = { lat: BRATISLAVA.lat + 0.000005, lng: BRATISLAVA.lng, accuracyM: 20 };
    expect(movedEnough(was, now)).toBe(false);
  });

  it("шаг в десять метров — движение", () => {
    const was = { ...BRATISLAVA, accuracyM: 20 };
    const now = { lat: BRATISLAVA.lat + 0.0001, lng: BRATISLAVA.lng, accuracyM: 20 };
    expect(movedEnough(was, now)).toBe(true);
  });

  it("изменившаяся погрешность — тоже повод перерисовать круг", () => {
    const was = { ...BRATISLAVA, accuracyM: 20 };
    expect(movedEnough(was, { ...BRATISLAVA, accuracyM: 90 })).toBe(true);
  });
});
