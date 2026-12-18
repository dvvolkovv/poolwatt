import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

import type { DecisionLogger } from "./subscription-service";
import {
  AnalyticsQuotaError,
  AnalyticsSubscriptionError,
  activeSubscription,
  chargeRequest,
  decideSubscription,
  expireSubscriptions,
  readSubscriptionQueue,
  requestSubscription,
} from "./subscription-service";

const PREFIX = "analytics-sub-";

let userId = "";
let otherId = "";
let adminId = "";

async function cleanup() {
  await prisma.analyticsSubscription.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.adminAuditLog.deleteMany({
    where: { targetType: "AnalyticsSubscription", actorId: { in: [adminId] } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await cleanup();
  const [a, b, c] = await Promise.all([
    prisma.user.create({ data: { username: PREFIX + "buyer", passwordHash: null } }),
    prisma.user.create({ data: { username: PREFIX + "other", passwordHash: null } }),
    prisma.user.create({
      data: { username: PREFIX + "admin", passwordHash: null, role: "ADMIN" },
    }),
  ]);
  userId = a.id;
  otherId = b.id;
  adminId = c.id;
});

/**
 * Тот же писатель, какой подставляет действие админки: строка пишется внутри
 * транзакции решения. Служба сама `admin-log` импортировать не может — его
 * читает только граница запроса (сторож `client-address-imports.test.ts`).
 */
const logger =
  (actorId: string): DecisionLogger =>
  (tx, rows) =>
    recordAdminAction(
      {
        actor: { userId: actorId, ip: null },
        action: "analytics.subscription.decided",
        targetType: "AnalyticsSubscription",
        targetId: rows.after.id,
        before: rows.before,
        after: rows.after,
        details: rows.details,
      },
      tx,
    );

afterAll(cleanup);

beforeEach(async () => {
  await prisma.analyticsSubscription.deleteMany({
    where: { userId: { in: [userId, otherId] } },
  });
});

describe("заявка на подписку", () => {
  it("заводится и ждёт решения оператора", async () => {
    const row = await requestSubscription(userId, "pro", "дата-центр в Кошице");
    expect(row.status).toBe("REQUESTED");
    expect(row.plan).toBe("pro");
    expect(row.expiresAt).toBeNull();
    // Заявка — это ещё не доступ.
    expect(await activeSubscription(userId)).toBeNull();
  });

  it("вторая заявка при открытой отказывает", async () => {
    await requestSubscription(userId, "pro", null);
    await expect(requestSubscription(userId, "enterprise", null)).rejects.toThrow(
      AnalyticsSubscriptionError,
    );
  });

  it("чужой план — отказ", async () => {
    await expect(
      // @ts-expect-error — проверяется именно отказ на чужое имя плана
      requestSubscription(userId, "golden", null),
    ).rejects.toThrow();
  });

  it("слишком длинное объяснение обрезается отказом, а не молча", async () => {
    await expect(requestSubscription(userId, "pro", "я".repeat(2001))).rejects.toThrow(
      AnalyticsSubscriptionError,
    );
  });
});

describe("решение оператора", () => {
  it("выдаёт доступ на названный срок и пишет строку в журнал", async () => {
    const row = await requestSubscription(userId, "pro", null);
    const decided = await decideSubscription(
      adminId,
      row.id,
      { decision: "approve", days: 30 },
      logger(adminId),
    );
    expect(decided.status).toBe("ACTIVE");
    expect(decided.expiresAt).toBeInstanceOf(Date);

    const active = await activeSubscription(userId);
    expect(active?.plan.key).toBe("pro");
    expect(active?.limits.historyDays).toBe(365);

    const log = await prisma.adminAuditLog.findFirst({
      where: { targetType: "AnalyticsSubscription", targetId: row.id },
      orderBy: { createdAt: "desc" },
    });
    expect(log?.action).toBe("analytics.subscription.decided");
    expect(log?.actorId).toBe(adminId);
    expect(log?.details).toMatchObject({ decision: "approve", days: 30 });
  });

  it("отказ закрывает заявку и доступа не даёт", async () => {
    const row = await requestSubscription(userId, "pro", null);
    const decided = await decideSubscription(adminId, row.id, {
      decision: "reject",
      note: "нет сведений о заявителе",
    });
    expect(decided.status).toBe("REJECTED");
    expect(decided.expiresAt).toBeNull();
    expect(await activeSubscription(userId)).toBeNull();
    // После отказа можно подать заново: запрет был на две открытые сразу.
    await expect(requestSubscription(userId, "pro", null)).resolves.toBeTruthy();
  });

  it("дважды решить одну заявку нельзя", async () => {
    const row = await requestSubscription(userId, "pro", null);
    await decideSubscription(adminId, row.id, { decision: "approve", days: 30 });
    await expect(
      decideSubscription(adminId, row.id, { decision: "reject" }),
    ).rejects.toThrow(AnalyticsSubscriptionError);
  });

  it("срок должен быть назван числом суток в разумных пределах", async () => {
    const row = await requestSubscription(userId, "pro", null);
    await expect(
      decideSubscription(adminId, row.id, { decision: "approve", days: 0 }),
    ).rejects.toThrow(AnalyticsSubscriptionError);
    await expect(
      decideSubscription(adminId, row.id, { decision: "approve", days: 4000 }),
    ).rejects.toThrow(AnalyticsSubscriptionError);
  });
});

describe("срок подписки", () => {
  it("просроченная подписка доступа не даёт", async () => {
    const row = await requestSubscription(userId, "pro", null);
    await decideSubscription(adminId, row.id, { decision: "approve", days: 30 });
    await prisma.analyticsSubscription.update({
      where: { id: row.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await activeSubscription(userId)).toBeNull();
  });

  // Уборку зовёт воркер раз в час. Она не закрывает доступ — его закрывает
  // сверка срока на обращении, — а снимает с просроченной подписки пометку
  // «действует»: иначе очередь оператора показывала бы её живой, и заявитель
  // не мог бы попросить новую.
  it("уборка проставляет EXPIRED и освобождает учётку для новой заявки", async () => {
    const row = await requestSubscription(userId, "pro", null);
    await decideSubscription(adminId, row.id, { decision: "approve", days: 30 });
    await prisma.analyticsSubscription.update({
      where: { id: row.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expect(await expireSubscriptions()).toBe(1);
    const after = await prisma.analyticsSubscription.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(after.status).toBe("EXPIRED");

    // Прежняя заявка больше не держит место: можно просить следующую.
    await expect(requestSubscription(userId, "pro", null)).resolves.toBeTruthy();
  });

  it("действующую подписку уборка не трогает", async () => {
    const row = await requestSubscription(userId, "pro", null);
    await decideSubscription(adminId, row.id, { decision: "approve", days: 30 });
    expect(await expireSubscriptions()).toBe(0);
    expect(await activeSubscription(userId)).not.toBeNull();
  });
});

describe("учёт обращений", () => {
  async function activeFor(id: string, plan: "explorer" | "pro" = "explorer") {
    const row = await requestSubscription(id, plan, null);
    await decideSubscription(adminId, row.id, { decision: "approve", days: 30 });
    return row.id;
  }

  it("считает обращения по суткам и отдаёт остаток", async () => {
    const id = await activeFor(userId);
    const first = await chargeRequest(id, "explorer");
    expect(first.used).toBe(1);
    expect(first.left).toBe(99);
    const second = await chargeRequest(id, "explorer");
    expect(second.used).toBe(2);
  });

  it("держит предел плана и отказывает за ним", async () => {
    const id = await activeFor(userId);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    await prisma.analyticsUsage.create({
      data: { subscriptionId: id, day: today, requests: 100 },
    });
    await expect(chargeRequest(id, "explorer")).rejects.toThrow(AnalyticsQuotaError);
  });

  it("два одновременных обращения на границе не проходят оба", async () => {
    const id = await activeFor(userId);
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    await prisma.analyticsUsage.create({
      data: { subscriptionId: id, day: today, requests: 99 },
    });

    const results = await Promise.allSettled([
      chargeRequest(id, "explorer"),
      chargeRequest(id, "explorer"),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);

    const usage = await prisma.analyticsUsage.findFirst({
      where: { subscriptionId: id, day: today },
    });
    expect(usage?.requests).toBe(100);
  });

  it("у каждой подписки свой счётчик", async () => {
    const mine = await activeFor(userId);
    const theirs = await activeFor(otherId);
    await chargeRequest(mine, "explorer");
    const his = await chargeRequest(theirs, "explorer");
    expect(his.used).toBe(1);
  });
});

describe("очередь оператора", () => {
  it("показывает заявки прежде выданных подписок", async () => {
    const mine = await requestSubscription(userId, "pro", null);
    const theirs = await requestSubscription(otherId, "explorer", null);
    await decideSubscription(adminId, theirs.id, { decision: "approve", days: 30 });

    const queue = await readSubscriptionQueue();
    const ids = queue.map((row) => row.id);
    expect(ids).toContain(mine.id);
    expect(ids).toContain(theirs.id);
    expect(ids.indexOf(mine.id)).toBeLessThan(ids.indexOf(theirs.id));
    expect(queue.find((r) => r.id === mine.id)?.username).toContain(PREFIX);
  });
});
