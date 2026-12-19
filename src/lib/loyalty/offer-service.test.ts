import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  OfferRejectedError,
  publishOffer,
  readActiveOffer,
  readOfferHistory,
  readActiveOffers,
} from "./offer-service";

const PREFIX = "test-cbo-";

let operatorId = "";
let otherId = "";

async function cleanup() {
  await prisma.cashbackOfferLevel.deleteMany({
    where: { offer: { operator: { slug: { startsWith: PREFIX } } } },
  });
  await prisma.cashbackOffer.deleteMany({
    where: { operator: { slug: { startsWith: PREFIX } } },
  });
  await prisma.auditLog.deleteMany({ where: { actor: `user:${PREFIX}author` } });
  await prisma.chargerOperator.deleteMany({ where: { slug: { startsWith: PREFIX } } });
}

beforeEach(async () => {
  await cleanup();
  operatorId = (
    await prisma.chargerOperator.create({
      data: { slug: `${PREFIX}one`, displayName: "Сеть одна" },
    })
  ).id;
  otherId = (
    await prisma.chargerOperator.create({
      data: { slug: `${PREFIX}two`, displayName: "Сеть две" },
    })
  ).id;
});
afterAll(cleanup);

const publish = (over: Partial<Parameters<typeof publishOffer>[0]> = {}) =>
  publishOffer({
    seller: { operatorId },
    nomenclature: "CHARGING",
    currency: "EUR",
    levels: [
      { minVolumeKwh: 0, ratePct: 2 },
      { minVolumeKwh: 100, ratePct: 3 },
    ],
    authoredBy: `user:${PREFIX}author`,
    ...over,
  });

describe("publishOffer", () => {
  it("заводит версию со ступенями", async () => {
    const offer = await publish();
    const levels = await prisma.cashbackOfferLevel.findMany({
      where: { offerId: offer.id },
      orderBy: { minVolumeKwh: "asc" },
    });
    expect(levels.map((l) => Number(l.ratePct))).toEqual([2, 3]);
    expect(offer.activeTo).toBeNull();
  });

  it("новая версия закрывает предыдущую, а не стирает её", async () => {
    const first = await publish();
    const second = await publish({ levels: [{ minVolumeKwh: 0, ratePct: 4 }] });
    const closed = await prisma.cashbackOffer.findUniqueOrThrow({ where: { id: first.id } });
    expect(closed.activeTo).not.toBeNull();
    expect(second.activeTo).toBeNull();
    expect(await prisma.cashbackOffer.count({ where: { operatorId } })).toBe(2);
  });

  it("другая номенклатура живёт своей версией и прежнюю не трогает", async () => {
    const charging = await publish();
    await publish({ nomenclature: "POWERBANK" });
    const still = await prisma.cashbackOffer.findUniqueOrThrow({ where: { id: charging.id } });
    expect(still.activeTo).toBeNull();
  });

  it("без нулевой ступени отказывает: продажа ниже порога осталась бы без ставки", async () => {
    await expect(publish({ levels: [{ minVolumeKwh: 100, ratePct: 3 }] })).rejects.toThrow(
      OfferRejectedError,
    );
  });

  it("повторённый порог отказывает", async () => {
    await expect(
      publish({
        levels: [
          { minVolumeKwh: 0, ratePct: 2 },
          { minVolumeKwh: 0, ratePct: 3 },
        ],
      }),
    ).rejects.toThrow(OfferRejectedError);
  });

  it("ставка больше ста процентов отказывает", async () => {
    await expect(publish({ levels: [{ minVolumeKwh: 0, ratePct: 140 }] })).rejects.toThrow(
      OfferRejectedError,
    );
  });

  it("пустой список ступеней отказывает", async () => {
    await expect(publish({ levels: [] })).rejects.toThrow(OfferRejectedError);
  });

  it("неизвестная номенклатура отказывает", async () => {
    await expect(publish({ nomenclature: "ПРИДУМАННАЯ" })).rejects.toThrow(OfferRejectedError);
  });

  it("продавца без стороны не бывает", async () => {
    await expect(publish({ seller: {} })).rejects.toThrow(OfferRejectedError);
  });

  it("каждая версия оставляет строку в журнале", async () => {
    await publish();
    const audit = await prisma.auditLog.findFirst({
      where: { entity: "CashbackOffer", action: "loyalty.cashback.offer.published" },
      orderBy: { at: "desc" },
    });
    expect(audit).not.toBeNull();
    expect(audit!.actor).toBe(`user:${PREFIX}author`);
  });
});

describe("readActiveOffer", () => {
  it("отдаёт действующую версию со ступенями по возрастанию порога", async () => {
    await publish();
    const active = await readActiveOffer({ operatorId }, "CHARGING");
    expect(active!.levels.map((l) => l.minVolumeKwh)).toEqual([0, 100]);
  });

  it("ставка прошлой продажи не меняется от новой версии", async () => {
    const first = await publish();
    // Продажа случилась между двумя версиями; пауза нужна, чтобы «между» было
    // настоящим: обе версии иначе легли бы в одну миллисекунду.
    await new Promise((done) => setTimeout(done, 20));
    const saleAt = new Date();
    await new Promise((done) => setTimeout(done, 20));
    await publish({ levels: [{ minVolumeKwh: 0, ratePct: 9 }] });
    expect(first.activeFrom.getTime()).toBeLessThan(saleAt.getTime());
    const atSale = await readActiveOffer({ operatorId }, "CHARGING", saleAt);
    expect(atSale!.levels[0].ratePct).toBe(2);
    const now = await readActiveOffer({ operatorId }, "CHARGING");
    expect(now!.levels[0].ratePct).toBe(9);
  });

  it("у продавца без ставки её нет, а не ноль", async () => {
    expect(await readActiveOffer({ operatorId: otherId }, "CHARGING")).toBeNull();
  });

  it("чужая ставка не читается как своя", async () => {
    await publish();
    expect(await readActiveOffer({ operatorId: otherId }, "CHARGING")).toBeNull();
  });
});

describe("readOfferHistory и readActiveOffers", () => {
  it("история идёт новыми первыми", async () => {
    await publish();
    await publish({ levels: [{ minVolumeKwh: 0, ratePct: 4 }] });
    const history = await readOfferHistory({ operatorId });
    expect(history).toHaveLength(2);
    expect(history[0].levels[0].ratePct).toBe(4);
  });

  it("список действующих ставок видит программа", async () => {
    await publish();
    await publish({ nomenclature: "POWERBANK" });
    const rows = (await readActiveOffers()).filter((r) => r.sellerName === "Сеть одна");
    expect(rows.map((r) => r.nomenclature).sort()).toEqual(["CHARGING", "POWERBANK"]);
  });
});
