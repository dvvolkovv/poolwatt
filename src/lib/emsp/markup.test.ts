import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { resolveMarkup } from "./markup";
import { publishRule } from "./markup-service";

const AUTHOR = "user:test-markup-resolve";

async function cleanup() {
  await prisma.markupRule.deleteMany({ where: { authoredBy: AUTHOR } });
  await prisma.auditLog.deleteMany({ where: { actor: AUTHOR } });
}

beforeEach(cleanup);
afterAll(cleanup);

const context = {
  country: "SK",
  operatorId: "SK*ABC",
  stationKind: "DC",
  cpoPricePerKwh: 0.39,
};

describe("resolveMarkup", () => {
  it("по базовому правилу владельца даёт 18 %", async () => {
    expect(await resolveMarkup(context)).toEqual({ percent: 18, perKwh: 0, perSession: 0 });
  });

  it("точное правило экономиста перебивает базовое", async () => {
    await publishRule({
      name: "Словакия, постоянный ток",
      countryCode: "SK",
      stationKind: "DC",
      percent: 12,
      authoredBy: AUTHOR,
    });
    expect((await resolveMarkup(context))?.percent).toBe(12);
  });

  it("правило по уровню цены берётся, когда цена известна", async () => {
    await publishRule({
      name: "Дешёвая энергия",
      cpoPriceFrom: 0.3,
      cpoPriceTo: 0.5,
      percent: 22,
      authoredBy: AUTHOR,
    });
    expect((await resolveMarkup(context))?.percent).toBe(22);
    // Цены нет — условие вилки невыполнимо, и остаётся базовая ставка.
    expect((await resolveMarkup({ ...context, cpoPricePerKwh: null }))?.percent).toBe(18);
  });

  it("чужая страна под словацкое правило не попадает", async () => {
    await publishRule({
      name: "Словакия",
      countryCode: "SK",
      percent: 12,
      authoredBy: AUTHOR,
    });
    expect((await resolveMarkup({ ...context, country: "CZ" }))?.percent).toBe(18);
  });

  it("пустая таблица — наценки нет вовсе, а не ноль", async () => {
    const base = await prisma.markupRule.findMany({ where: { activeTo: null } });
    await prisma.markupRule.updateMany({
      where: { id: { in: base.map((r) => r.id) } },
      data: { activeTo: new Date() },
    });
    try {
      expect(await resolveMarkup(context)).toBeNull();
    } finally {
      await prisma.markupRule.updateMany({
        where: { id: { in: base.map((r) => r.id) } },
        data: { activeTo: null },
      });
    }
  });
});
