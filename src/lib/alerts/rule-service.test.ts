// §30 «Уведомления» — пороги цены и заряда.
//
// Главное, что проверяется: срабатывание — это переход. Пока цена держится
// выше порога, письмо одно; вернулась — правило перевзводится и в следующий
// раз скажет снова. И чужой объект — не твой порог.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  AlertRuleError,
  MAX_RULES_PER_USER,
  createRule,
  deleteRule,
  evaluateRules,
  listRules,
  notifyPendingRuleEvents,
} from "./rule-service";

const PREFIX = "test_alertrule_";
let ownerId: string;
let strangerId: string;
let zoneId: string;
let companyId: string;
let storageId: string;
let solarId: string;

beforeAll(async () => {
  const owner = await prisma.user.create({
    data: {
      username: `${PREFIX}owner`,
      passwordHash: "x",
      email: `${PREFIX}owner@example.com`,
      emailVerified: new Date(),
    },
  });
  const stranger = await prisma.user.create({
    data: { username: `${PREFIX}stranger`, passwordHash: "x" },
  });
  ownerId = owner.id;
  strangerId = stranger.id;

  const zone = await prisma.gridZone.create({
    data: {
      code: `${PREFIX}zone`,
      country: "SK",
      name: "Test zone",
      currency: "EUR",
      intervalMinutes: 15,
      spotPrice: "0.1800",
      spotPriceAt: new Date(),
    },
  });
  zoneId = zone.id;

  const company = await prisma.company.create({
    data: {
      legalName: `${PREFIX}co`,
      country: "SK",
      regNumber: `${PREFIX}1`,
      type: "PRODUCER",
      ownerUserId: ownerId,
    },
  });
  companyId = company.id;

  const storage = await prisma.asset.create({
    data: {
      companyId,
      kind: "STORAGE",
      name: "Powerbank",
      capacityKw: "10",
      storageKwh: "40",
      storedKwh: "20",
      gridZoneId: zoneId,
      status: "ACTIVE",
    },
  });
  storageId = storage.id;

  const solar = await prisma.asset.create({
    data: {
      companyId,
      kind: "SOLAR",
      name: "Roof",
      capacityKw: "8",
      gridZoneId: zoneId,
      status: "ACTIVE",
    },
  });
  solarId = solar.id;
});

beforeEach(async () => {
  await prisma.alertRuleEvent.deleteMany({ where: { rule: { userId: { in: [ownerId, strangerId] } } } });
  await prisma.alertRule.deleteMany({ where: { userId: { in: [ownerId, strangerId] } } });
  await prisma.gridZone.update({
    where: { id: zoneId },
    data: { spotPrice: "0.1800", spotPriceAt: new Date() },
  });
  await prisma.asset.update({ where: { id: storageId }, data: { storedKwh: "20" } });
});

afterAll(async () => {
  await prisma.weatherExpectation.deleteMany({ where: { asset: { companyId } } });
  await prisma.meterReading.deleteMany({ where: { asset: { companyId } } });
  await prisma.asset.deleteMany({ where: { companyId } });
  await prisma.company.deleteMany({ where: { id: companyId } });
  await prisma.gridZone.deleteMany({ where: { id: zoneId } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("createRule", () => {
  it("порог цены по зоне ставит любой вошедший: цена зоны публична", async () => {
    const rule = await createRule(strangerId, {
      kind: "PRICE_ABOVE",
      zoneId,
      threshold: 0.25,
    });
    expect(rule.kind).toBe("PRICE_ABOVE");
    expect(Number(rule.threshold)).toBe(0.25);
  });

  it("порог заряда — только владельцу объекта", async () => {
    const rule = await createRule(ownerId, {
      kind: "SOC_BELOW",
      assetId: storageId,
      threshold: 20,
    });
    expect(rule.assetId).toBe(storageId);
    await expect(
      createRule(strangerId, { kind: "SOC_BELOW", assetId: storageId, threshold: 20 }),
    ).rejects.toThrow(AlertRuleError);
  });

  it("у объекта без ёмкости заряда порога не бывает", async () => {
    await expect(
      createRule(ownerId, { kind: "SOC_ABOVE", assetId: solarId, threshold: 90 }),
    ).rejects.toThrow(AlertRuleError);
  });

  it("порог цены без зоны и порог заряда без объекта отвергаются", async () => {
    await expect(
      createRule(ownerId, { kind: "PRICE_ABOVE", threshold: 1 }),
    ).rejects.toThrow(AlertRuleError);
    await expect(
      createRule(ownerId, { kind: "SOC_ABOVE", threshold: 90 }),
    ).rejects.toThrow(AlertRuleError);
  });

  it("проценты заряда — от нуля до ста", async () => {
    await expect(
      createRule(ownerId, { kind: "SOC_ABOVE", assetId: storageId, threshold: 140 }),
    ).rejects.toThrow(AlertRuleError);
  });

  it("правил у человека не больше двадцати: каждое — это письмо", async () => {
    for (let i = 0; i < MAX_RULES_PER_USER; i++) {
      await createRule(ownerId, { kind: "PRICE_ABOVE", zoneId, threshold: 0.1 + i / 100 });
    }
    await expect(
      createRule(ownerId, { kind: "PRICE_ABOVE", zoneId, threshold: 9 }),
    ).rejects.toThrow(AlertRuleError);
  });

  it("свои правила видны, чужие — нет", async () => {
    await createRule(ownerId, { kind: "PRICE_BELOW", zoneId, threshold: 0.05 });
    await createRule(strangerId, { kind: "PRICE_BELOW", zoneId, threshold: 0.06 });
    const mine = await listRules(ownerId);
    expect(mine).toHaveLength(1);
    expect(Number(mine[0].threshold)).toBe(0.05);
  });

  it("удалить можно только своё", async () => {
    const rule = await createRule(ownerId, { kind: "PRICE_BELOW", zoneId, threshold: 0.05 });
    await expect(deleteRule(strangerId, rule.id)).rejects.toThrow(AlertRuleError);
    await deleteRule(ownerId, rule.id);
    expect(await listRules(ownerId)).toHaveLength(0);
  });
});

describe("evaluateRules", () => {
  it("цена выше порога срабатывает один раз, пока держится", async () => {
    await createRule(ownerId, { kind: "PRICE_ABOVE", zoneId, threshold: 0.15 });
    expect(await evaluateRules()).toBe(1);
    expect(await evaluateRules()).toBe(0);
    const events = await prisma.alertRuleEvent.count({
      where: { rule: { userId: ownerId } },
    });
    expect(events).toBe(1);
  });

  it("вернулась ниже — правило перевзводится и говорит снова", async () => {
    await createRule(ownerId, { kind: "PRICE_ABOVE", zoneId, threshold: 0.15 });
    expect(await evaluateRules()).toBe(1);
    await prisma.gridZone.update({ where: { id: zoneId }, data: { spotPrice: "0.1000" } });
    expect(await evaluateRules()).toBe(0);
    await prisma.gridZone.update({ where: { id: zoneId }, data: { spotPrice: "0.2000" } });
    expect(await evaluateRules()).toBe(1);
    expect(
      await prisma.alertRuleEvent.count({ where: { rule: { userId: ownerId } } }),
    ).toBe(2);
  });

  it("цена ниже порога — своё правило", async () => {
    await createRule(ownerId, { kind: "PRICE_BELOW", zoneId, threshold: 0.05 });
    expect(await evaluateRules()).toBe(0);
    await prisma.gridZone.update({ where: { id: zoneId }, data: { spotPrice: "0.0400" } });
    expect(await evaluateRules()).toBe(1);
  });

  it("накопитель, заряженный до порога", async () => {
    await createRule(ownerId, { kind: "SOC_ABOVE", assetId: storageId, threshold: 90 });
    expect(await evaluateRules()).toBe(0);
    await prisma.asset.update({ where: { id: storageId }, data: { storedKwh: "38" } });
    const fired = await evaluateRules();
    expect(fired).toBe(1);
    const event = await prisma.alertRuleEvent.findFirstOrThrow({
      where: { rule: { userId: ownerId } },
    });
    expect(Number(event.value)).toBe(95);
  });

  it("накопитель, разряженный до порога", async () => {
    await createRule(ownerId, { kind: "SOC_BELOW", assetId: storageId, threshold: 20 });
    expect(await evaluateRules()).toBe(0);
    await prisma.asset.update({ where: { id: storageId }, data: { storedKwh: "4" } });
    expect(await evaluateRules()).toBe(1);
  });

  it("выключенное правило молчит", async () => {
    const rule = await createRule(ownerId, { kind: "PRICE_ABOVE", zoneId, threshold: 0.15 });
    await prisma.alertRule.update({ where: { id: rule.id }, data: { active: false } });
    expect(await evaluateRules()).toBe(0);
  });

  it("зона без цены не срабатывает: нечего сравнивать", async () => {
    await prisma.gridZone.update({ where: { id: zoneId }, data: { spotPrice: null } });
    await createRule(ownerId, { kind: "PRICE_ABOVE", zoneId, threshold: 0.15 });
    expect(await evaluateRules()).toBe(0);
  });
});

describe("notifyPendingRuleEvents", () => {
  it("письмо уходит один раз, и только после отправки событие закрыто", async () => {
    await createRule(ownerId, { kind: "PRICE_ABOVE", zoneId, threshold: 0.15 });
    await evaluateRules();

    const sent: { to: string; subject: string }[] = [];
    const count = await notifyPendingRuleEvents({
      sendTo: async (to, subject) => {
        sent.push({ to, subject });
      },
    });
    expect(count).toBe(1);
    expect(sent[0].to).toBe(`${PREFIX}owner@example.com`);
    expect(sent[0].subject).toContain("Poolwatt");

    expect(await notifyPendingRuleEvents({ sendTo: async () => {} })).toBe(0);
  });

  it("сбой почты оставляет письмо должным", async () => {
    await createRule(ownerId, { kind: "PRICE_ABOVE", zoneId, threshold: 0.15 });
    await evaluateRules();
    await expect(
      notifyPendingRuleEvents({
        sendTo: async () => {
          throw new Error("provider down");
        },
      }),
    ).resolves.toBe(0);
    const still = await prisma.alertRuleEvent.count({
      where: { rule: { userId: ownerId }, notifiedAt: null },
    });
    expect(still).toBe(1);
  });

  it("человеку без подтверждённой почты писать некуда — событие не теряется", async () => {
    await createRule(strangerId, { kind: "PRICE_ABOVE", zoneId, threshold: 0.15 });
    await evaluateRules();
    expect(await notifyPendingRuleEvents({ sendTo: async () => {} })).toBe(0);
    expect(
      await prisma.alertRuleEvent.count({
        where: { rule: { userId: strangerId }, notifiedAt: null },
      }),
    ).toBe(1);
  });
});

// §30 «Выработка ниже прогноза на X %» — поверх погодного ожидания §5.
describe("GENERATION_BELOW_FORECAST", () => {
  let solarId: string;

  beforeAll(async () => {
    solarId = (
      await prisma.asset.create({
        data: {
          companyId,
          gridZoneId: zoneId,
          kind: "SOLAR",
          name: "Sunny roof",
          capacityKw: "10",
          latitude: 48.15,
          longitude: 17.11,
          status: "ACTIVE",
        },
      })
    ).id;
  });

  beforeEach(async () => {
    await prisma.weatherExpectation.deleteMany({ where: { assetId: solarId } });
    await prisma.meterReading.deleteMany({ where: { assetId: solarId } });
  });

  it("объекту без прогноза такого порога не бывает", async () => {
    await expect(
      createRule(ownerId, {
        kind: "GENERATION_BELOW_FORECAST",
        assetId: storageId,
        threshold: 30,
      }),
    ).rejects.toThrow(AlertRuleError);
  });

  it("недобор ниже порога молчит, выше — срабатывает один раз", async () => {
    await createRule(ownerId, {
      kind: "GENERATION_BELOW_FORECAST",
      assetId: solarId,
      threshold: 40,
    });
    const intervalStart = new Date("2026-06-01T10:00:00.000Z");
    await prisma.weatherExpectation.create({
      data: { assetId: solarId, intervalStart, expectedKwh: "8.000" },
    });
    // Добрали 6 из 8 — недобор 25 %, порог 40 %: молчит.
    await prisma.meterReading.create({
      data: {
        assetId: solarId,
        zoneId,
        intervalStart,
        intervalEnd: new Date(intervalStart.getTime() + 3_600_000),
        energyKwh: "6.000",
        source: "manual",
        validationStatus: "VALID",
      },
    });
    expect(await evaluateRules()).toBe(0);

    // Теперь 3 из 8 — недобор 62 %.
    await prisma.meterReading.update({
      where: { assetId_kind_intervalStart: { assetId: solarId, kind: "GENERATION", intervalStart } },
      data: { energyKwh: "3.000" },
    });
    expect(await evaluateRules()).toBe(1);
    expect(await evaluateRules()).toBe(0);
    const event = await prisma.alertRuleEvent.findFirstOrThrow({
      where: { rule: { kind: "GENERATION_BELOW_FORECAST" } },
    });
    expect(Number(event.value)).toBeCloseTo(62.5, 1);
  });

  it("без показания за интервал сравнивать нечего", async () => {
    await createRule(ownerId, {
      kind: "GENERATION_BELOW_FORECAST",
      assetId: solarId,
      threshold: 40,
    });
    await prisma.weatherExpectation.create({
      data: {
        assetId: solarId,
        intervalStart: new Date("2026-06-02T10:00:00.000Z"),
        expectedKwh: "8.000",
      },
    });
    expect(await evaluateRules()).toBe(0);
  });
});
