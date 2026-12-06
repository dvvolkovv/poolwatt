import { describe, expect, it } from "vitest";
import { Prisma, ReservationStatus } from "@prisma/client";
import { reservationView } from "./reservation-view";

const ROW = {
  id: "res1",
  pointId: "p1",
  connectorId: "c1",
  status: ReservationStatus.CREATED,
  eta: new Date("2026-12-06T15:00:00.000Z"),
  windowStart: new Date("2026-12-06T15:00:00.000Z"),
  windowEnd: new Date("2026-12-06T15:15:00.000Z"),
  feeFiat: new Prisma.Decimal("0.50"),
  guaranteeFiat: new Prisma.Decimal("5.00"),
  noShowPenaltyFiat: new Prisma.Decimal("1.00"),
  freeCancelMinutes: 30,
  currency: "EUR",
  extendCount: 1,
  createdAt: new Date("2026-12-06T14:40:00.000Z"),
};

describe("reservationView", () => {
  it("отдаёт деньги числами, а не строками Decimal", () => {
    const v = reservationView(ROW);
    expect(v.feeFiat).toBe(0.5);
    expect(v.guaranteeFiat).toBe(5);
    expect(v.noShowPenaltyFiat).toBe(1);
  });

  it("отдаёт время строками ISO в UTC — так читает любой клиент", () => {
    const v = reservationView(ROW);
    expect(v.windowStart).toBe("2026-12-06T15:00:00.000Z");
    expect(v.windowEnd).toBe("2026-12-06T15:15:00.000Z");
    expect(v.eta).toBe("2026-12-06T15:00:00.000Z");
  });

  it("несёт всё, по чему клиент решает, что показать", () => {
    expect(reservationView(ROW)).toEqual({
      id: "res1",
      pointId: "p1",
      connectorId: "c1",
      status: "CREATED",
      eta: "2026-12-06T15:00:00.000Z",
      windowStart: "2026-12-06T15:00:00.000Z",
      windowEnd: "2026-12-06T15:15:00.000Z",
      feeFiat: 0.5,
      guaranteeFiat: 5,
      noShowPenaltyFiat: 1,
      freeCancelMinutes: 30,
      currency: "EUR",
      extendCount: 1,
      createdAt: "2026-12-06T14:40:00.000Z",
    });
  });

  // Кошелёк и внутренние ссылки наружу не ходят: клиенту они ни о чём не
  // говорят, а в чужих руках это лишнее знание об устройстве счетов.
  it("не отдаёт идентификатор кошелька", () => {
    const v = reservationView({ ...ROW, walletId: "w1" } as typeof ROW);
    expect(JSON.stringify(v)).not.toContain("w1");
  });
});
