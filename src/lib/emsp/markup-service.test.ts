import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  MarkupRuleRejectedError,
  publishRule,
  readActiveRules,
  readRuleHistory,
  retireRule,
} from "./markup-service";

const AUTHOR = "user:test-markup-author";

async function cleanup() {
  await prisma.markupRule.deleteMany({ where: { authoredBy: AUTHOR } });
  await prisma.auditLog.deleteMany({ where: { actor: AUTHOR } });
}

beforeEach(cleanup);
afterAll(cleanup);

const publish = (over: Partial<Parameters<typeof publishRule>[0]> = {}) =>
  publishRule({
    name: "Словакия, постоянный ток",
    countryCode: "SK",
    stationKind: "DC",
    percent: 15,
    authoredBy: AUTHOR,
    ...over,
  });

describe("publishRule", () => {
  it("издаёт правило", async () => {
    const rule = await publish();
    expect(Number(rule.percent)).toBe(15);
    expect(rule.activeTo).toBeNull();
  });

  it("правило с теми же условиями закрывает прежнее", async () => {
    const first = await publish();
    await publish({ percent: 12 });
    const closed = await prisma.markupRule.findUniqueOrThrow({ where: { id: first.id } });
    expect(closed.activeTo).not.toBeNull();
  });

  it("правило с другими условиями прежнее не трогает", async () => {
    const first = await publish();
    await publish({ name: "Чехия", countryCode: "CZ", percent: 20 });
    const still = await prisma.markupRule.findUniqueOrThrow({ where: { id: first.id } });
    expect(still.activeTo).toBeNull();
  });

  it("ставка больше ста процентов отклоняется", async () => {
    await expect(publish({ percent: 140 })).rejects.toThrow(MarkupRuleRejectedError);
  });

  it("отрицательная надбавка отклоняется", async () => {
    await expect(publish({ perKwh: -1 })).rejects.toThrow(MarkupRuleRejectedError);
  });

  it("перевёрнутая вилка цены отклоняется", async () => {
    await expect(publish({ cpoPriceFrom: 0.5, cpoPriceTo: 0.2 })).rejects.toThrow(
      MarkupRuleRejectedError,
    );
  });

  it("правило без имени отклоняется", async () => {
    await expect(publish({ name: " " })).rejects.toThrow(MarkupRuleRejectedError);
  });

  it("неизвестный род станции отклоняется", async () => {
    await expect(publish({ stationKind: "ПАРОВОЙ" })).rejects.toThrow(MarkupRuleRejectedError);
  });

  it("оставляет строку в журнале", async () => {
    const rule = await publish();
    const audit = await prisma.auditLog.findFirst({
      where: { entity: "MarkupRule", entityId: rule.id },
    });
    expect(audit?.action).toBe("markup.rule.published");
  });
});

describe("readActiveRules", () => {
  it("отдаёт действующие правила, включая базовое", async () => {
    await publish();
    const rules = await readActiveRules();
    expect(rules.some((r) => r.name === "Базовая ставка" && r.percent === 18)).toBe(true);
    expect(rules.some((r) => r.countryCode === "SK" && r.percent === 15)).toBe(true);
  });

  it("закрытое правило в действующих не значится", async () => {
    await publish();
    await publish({ percent: 12 });
    const rules = await readActiveRules();
    expect(rules.filter((r) => r.countryCode === "SK")).toHaveLength(1);
  });

  it("читает состояние на момент времени", async () => {
    const first = await publish();
    await new Promise((done) => setTimeout(done, 20));
    const between = new Date();
    await new Promise((done) => setTimeout(done, 20));
    await publish({ percent: 12 });
    const then = await readActiveRules(between);
    expect(then.find((r) => r.id === first.id)?.percent).toBe(15);
    const now = await readActiveRules();
    expect(now.find((r) => r.id === first.id)).toBeUndefined();
  });
});

describe("retireRule", () => {
  it("снимает правило с действия и пишет журнал", async () => {
    const rule = await publish();
    await retireRule(rule.id, AUTHOR);
    const closed = await prisma.markupRule.findUniqueOrThrow({ where: { id: rule.id } });
    expect(closed.activeTo).not.toBeNull();
    const audit = await prisma.auditLog.findFirst({
      where: { entity: "MarkupRule", entityId: rule.id, action: "markup.rule.retired" },
    });
    expect(audit).not.toBeNull();
  });

  it("снятое правило вторично не снимается", async () => {
    const rule = await publish();
    await retireRule(rule.id, AUTHOR);
    await expect(retireRule(rule.id, AUTHOR)).rejects.toThrow(MarkupRuleRejectedError);
  });
});

describe("readRuleHistory", () => {
  it("идёт новыми первыми", async () => {
    await publish();
    await publish({ percent: 12 });
    const history = (await readRuleHistory()).filter((r) => r.authoredBy === AUTHOR);
    expect(history[0].percent).toBe(12);
  });
});
