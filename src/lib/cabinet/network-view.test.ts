// Кто и что видит в кабинете сети зарядок — ТЗ §28, §29, §47.
//
// Правило §47 («сотруднику отдают часть сети») до 2026-12-09 жило внутри
// страницы пунктов, и метод `/v1` не мог его переспросить, не скопировав.
// Здесь проверяется ровно оно, плюс список «мои сети».

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { maySeePoint, readMyNetworks, readNetworkPoints } from "./network-view";

const PREFIX = "test_netview_";
const SLUG = `${PREFIX}net`;

let ownerId: string;
let staffId: string;
let strangerId: string;
let operatorId: string;
let openPointId: string;
let scopedPointId: string;

async function wipe() {
  await prisma.employee.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.staffRole.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();

  const user = (name: string) =>
    prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } });
  ownerId = (await user("owner")).id;
  staffId = (await user("staff")).id;
  strangerId = (await user("stranger")).id;

  operatorId = (
    await prisma.chargerOperator.create({
      data: {
        slug: SLUG,
        displayName: "Net view network",
        claimedById: ownerId,
        claimedAt: new Date(),
        pricePerKwh: 0.42,
        priceCurrency: "EUR",
        priceUpdatedAt: new Date(),
      },
    })
  ).id;

  const point = (name: string) =>
    prisma.acceptancePoint.create({
      data: {
        operatorId,
        type: "CHARGING_STATION",
        name,
        status: "PUBLISHED",
        publishedAt: new Date(),
        country: "SK",
        city: "Bratislava",
        latitude: 48.15,
        longitude: 17.1,
        paymentMethods: ["TOKEN"],
        connectors: {
          create: [{ type: "CCS2", powerKw: 150, currentAc: false, quantity: 2 }],
        },
      },
    });

  openPointId = (await point("Net view open")).id;
  scopedPointId = (await point("Net view scoped")).id;

  const role = await prisma.staffRole.create({
    data: { operatorId, name: "Engineer", permissions: ["points.read"] },
  });
  await prisma.employee.create({
    data: { operatorId, userId: staffId, roleId: role.id, pointIds: [scopedPointId] },
  });
});

afterAll(async () => {
  await wipe();
});

describe("readMyNetworks", () => {
  it("отдаёт заявленную сеть с ценой и числом пунктов", async () => {
    const rows = await readMyNetworks(ownerId);
    expect(rows).toHaveLength(1);
    expect(rows[0].slug).toBe(SLUG);
    expect(rows[0].pricePerKwh).toBe(0.42);
    expect(rows[0].currency).toBe("EUR");
    expect(rows[0].points).toBe(2);
  });

  it("чужих сетей в списке нет", async () => {
    expect(await readMyNetworks(strangerId)).toEqual([]);
  });
});

describe("readNetworkPoints", () => {
  it("владелец видит все пункты сети", async () => {
    const rows = await readNetworkPoints(operatorId, { id: ownerId, role: "USER" });
    expect(rows?.map((p) => p.id).sort()).toEqual([openPointId, scopedPointId].sort());
    expect(rows?.[0].connectors).toBe(1);
  });

  it("сотрудник видит только отданные ему пункты (§47)", async () => {
    const rows = await readNetworkPoints(operatorId, { id: staffId, role: "USER" });
    expect(rows?.map((p) => p.id)).toEqual([scopedPointId]);
  });

  it("посторонний не видит ничего", async () => {
    expect(await readNetworkPoints(operatorId, { id: strangerId, role: "USER" })).toBeNull();
  });

  it("оператор платформы видит всё", async () => {
    const rows = await readNetworkPoints(operatorId, { id: strangerId, role: "ADMIN" });
    expect(rows).toHaveLength(2);
  });

  it("несуществующая сеть — это null, а не пустой список", async () => {
    expect(await readNetworkPoints("no-such-network", { id: ownerId, role: "USER" })).toBeNull();
  });
});

describe("maySeePoint", () => {
  it("владельцу видно любой пункт его сети", async () => {
    expect(
      await maySeePoint(operatorId, openPointId, { id: ownerId, role: "USER" }, ownerId),
    ).toBe(true);
  });

  it("сотруднику видно только отданный пункт (§47)", async () => {
    const user = { id: staffId, role: "USER" as const };
    expect(await maySeePoint(operatorId, scopedPointId, user, ownerId)).toBe(true);
    expect(await maySeePoint(operatorId, openPointId, user, ownerId)).toBe(false);
  });

  it("постороннему не видно ничего", async () => {
    expect(
      await maySeePoint(operatorId, openPointId, { id: strangerId, role: "USER" }, ownerId),
    ).toBe(false);
  });
});
