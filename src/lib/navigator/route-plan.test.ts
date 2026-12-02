// §32.1 — «приложение предлагает станции по пути с учётом … введённого
// запаса хода». Геометрия коридора и достижимость, без базы.
//
// Маршрут здесь — прямая от начала к концу: дорожного маршрутизатора у нас
// нет, и выдумывать его (или объявлять, что у нас есть дороги) было бы
// неправдой. Коридор вокруг прямой — честное приближение «по пути», и на
// экране так и написано.

import { describe, it, expect } from "vitest";
import { planAlongRoute, projectOntoRoute } from "./route-plan";

// Братислава → Вена, около 55 км на запад.
const FROM = { lat: 48.15, lng: 17.11 };
const TO = { lat: 48.21, lng: 16.37 };

const point = (
  id: string,
  lat: number,
  lng: number,
): { id: string; latitude: number; longitude: number } => ({ id, latitude: lat, longitude: lng });

describe("projectOntoRoute", () => {
  it("точка на середине прямой: половина пути, ноль в сторону", () => {
    const middle = { lat: (FROM.lat + TO.lat) / 2, lng: (FROM.lng + TO.lng) / 2 };
    const got = projectOntoRoute(FROM, TO, middle);
    expect(got.progressKm).toBeGreaterThan(20);
    expect(got.progressKm).toBeLessThan(35);
    expect(got.detourKm).toBeLessThan(1);
  });

  it("точка в начале — нулевой путь", () => {
    const got = projectOntoRoute(FROM, TO, FROM);
    expect(got.progressKm).toBeCloseTo(0, 1);
    expect(got.detourKm).toBeCloseTo(0, 1);
  });

  it("точка в стороне от прямой даёт отклонение", () => {
    const aside = { lat: FROM.lat + 0.2, lng: (FROM.lng + TO.lng) / 2 };
    const got = projectOntoRoute(FROM, TO, aside);
    expect(got.detourKm).toBeGreaterThan(15);
  });

  it("точка за концом маршрута прижимается к концу", () => {
    const beyond = { lat: TO.lat, lng: TO.lng - 0.5 };
    const got = projectOntoRoute(FROM, TO, beyond);
    const total = projectOntoRoute(FROM, TO, TO).progressKm;
    expect(got.progressKm).toBeCloseTo(total, 1);
    expect(got.detourKm).toBeGreaterThan(20);
  });
});

describe("planAlongRoute", () => {
  const onTheWay = [
    point("near", 48.17, 16.95), // ~12 км от начала
    point("mid", 48.19, 16.7), // ~30 км
    point("far", 48.2, 16.45), // ~49 км
    point("aside", 47.6, 16.7), // далеко в стороне
  ];

  it("оставляет только то, что в коридоре, и выстраивает по пути", () => {
    const plan = planAlongRoute({ from: FROM, to: TO, rangeKm: 200, points: onTheWay });
    expect(plan.stops.map((s) => s.id)).toEqual(["near", "mid", "far"]);
    expect(plan.stops[0].progressKm).toBeLessThan(plan.stops[1].progressKm);
  });

  it("запаса хватает до конца — остановка не нужна", () => {
    const plan = planAlongRoute({ from: FROM, to: TO, rangeKm: 200, points: onTheWay });
    expect(plan.needsStop).toBe(false);
    expect(plan.recommendedId).toBeNull();
  });

  it("запаса не хватает — советует самый далёкий достижимый пункт", () => {
    const plan = planAlongRoute({ from: FROM, to: TO, rangeKm: 40, points: onTheWay });
    expect(plan.needsStop).toBe(true);
    // 40 км запаса минус десятая на резерв — дальше «mid» не уехать.
    expect(plan.recommendedId).toBe("mid");
    expect(plan.stops.find((s) => s.id === "far")?.reachable).toBe(false);
  });

  it("достижимость считается с резервом: ровно на нуле не приезжают", () => {
    const plan = planAlongRoute({ from: FROM, to: TO, rangeKm: 50, points: onTheWay });
    const far = plan.stops.find((s) => s.id === "far")!;
    // 49 км пути при 50 км запаса — резерв 10 % этого не прощает.
    expect(far.reachable).toBe(false);
  });

  it("запас хода не назван — считаем, что хватает, и просто показываем путь", () => {
    const plan = planAlongRoute({ from: FROM, to: TO, rangeKm: null, points: onTheWay });
    expect(plan.needsStop).toBe(false);
    expect(plan.stops.every((s) => s.reachable)).toBe(true);
  });

  it("узкий коридор отсекает дальние от прямой", () => {
    const plan = planAlongRoute({
      from: FROM,
      to: TO,
      rangeKm: 200,
      corridorKm: 5,
      points: [...onTheWay, point("edge", 48.27, 16.7)],
    });
    expect(plan.stops.map((s) => s.id)).not.toContain("edge");
  });

  it("пустой список — пустой план, а не исключение", () => {
    const plan = planAlongRoute({ from: FROM, to: TO, rangeKm: 100, points: [] });
    expect(plan.stops).toEqual([]);
    expect(plan.distanceKm).toBeGreaterThan(40);
  });
});
