// Генератор тел хаба — задача 1.2.3 этапа 1.
//
// Проверяется не «тело похоже на OICP», а «тело разбирается тем самым
// разбором, который стоит в шлюзе». Генератор, чьи тела понимает только он
// сам, мерил бы скорость разбора выдуманного протокола.

import { describe, expect, it } from "vitest";

import { readAcknowledgement } from "../oicp/commands";
import { toMeasuredCdr } from "../oicp/cdr";
import { statusOf, toCatalogue } from "../oicp/evse-data";
import {
  evseDataRecordsOf,
  evsePricingOf,
  evseStatusRecordsOf,
  pricingProductDataOf,
} from "../oicp/envelope";
import { readChargingNotification } from "../oicp/notifications";
import { evseTariffIds, toTariffs } from "../oicp/pricing";

import {
  acknowledgementBody,
  cdrBatches,
  chargingNotificationBody,
  evseDataBatches,
  evseIdAt,
  evsePricingBatches,
  evseStatusBatches,
  pricingProductBody,
} from "./hub-bodies";

const HUB = "load-probe";

function allRecords<T>(batches: Generator<{ body: unknown; records: number }>, read: (body: unknown) => T[]): T[] {
  const out: T[] = [];
  for (const batch of batches) out.push(...read(batch.body));
  return out;
}

describe("выгрузка станций", () => {
  it("разбирается настоящим разбором конверта и даёт заказанное число точек", () => {
    const records = allRecords(evseDataBatches({ evses: 5, batchSize: 2 }), evseDataRecordsOf);
    expect(records).toHaveLength(5);

    const catalogue = toCatalogue(records, { hubId: HUB });
    expect(catalogue.skipped).toEqual([]);
    const evses = catalogue.groups.flatMap((g) => g.locations.flatMap((l) => l.evses));
    expect(evses).toHaveLength(5);
  });

  it("режет выгрузку на пачки заказанного размера", () => {
    const sizes = [...evseDataBatches({ evses: 5, batchSize: 2 })].map((b) => b.records);
    expect(sizes).toEqual([2, 2, 1]);
  });

  it("делит точки между операторами, и каждый оператор — своя сторона", () => {
    const records = allRecords(evseDataBatches({ evses: 6, operators: 3 }), evseDataRecordsOf);
    const catalogue = toCatalogue(records, { hubId: HUB });
    expect(catalogue.groups).toHaveLength(3);
    for (const group of catalogue.groups) expect(group.party.role).toBe("CPO");
  });

  it("собирает несколько точек одной станции в одну станцию", () => {
    const records = allRecords(
      evseDataBatches({ evses: 6, operators: 1, evsesPerPool: 3 }),
      evseDataRecordsOf,
    );
    const catalogue = toCatalogue(records, { hubId: HUB });
    expect(catalogue.groups[0].locations).toHaveLength(2);
  });

  it("от одного семени — одни и те же тела, от разных — разные", () => {
    const body = (seed: number) =>
      JSON.stringify([...evseDataBatches({ evses: 4, seed })].map((b) => b.body));
    expect(body(1)).toBe(body(1));
    expect(body(1)).not.toBe(body(2));
  });

  it("не держит всю выгрузку в памяти: первая пачка миллиарда точек приходит сразу", () => {
    const started = Date.now();
    const first = evseDataBatches({ evses: 1_000_000_000, batchSize: 100 }).next();
    expect(first.done).toBe(false);
    expect(first.value?.records).toBe(100);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("портит заказанную долю записей — и ровно теми причинами, которые ждёт разбор", () => {
    const records = allRecords(
      evseDataBatches({ evses: 100, spoilRate: 0.5 }),
      evseDataRecordsOf,
    );
    const catalogue = toCatalogue(records, { hubId: HUB });
    expect(catalogue.skipped).toHaveLength(50);

    const reasons = new Set(catalogue.skipped.map((s) => s.reason));
    expect([...reasons].some((r) => r.includes("координат"))).toBe(true);
    expect([...reasons].some((r) => r.includes("OperatorID"))).toBe(true);
  });

  it("незнакомый разъём — отдельный заказ: точка остаётся, разъём помечен", () => {
    const records = allRecords(
      evseDataBatches({ evses: 10, unknownPlugRate: 0.5 }),
      evseDataRecordsOf,
    );
    const catalogue = toCatalogue(records, { hubId: HUB });
    expect(catalogue.skipped).toEqual([]);
    expect(catalogue.unknownPlugs).toHaveLength(5);
  });
});

describe("выгрузка состояний", () => {
  it("разбирается и называет те же точки, что и выгрузка станций", () => {
    const plan = { evses: 4 };
    const statuses = allRecords(evseStatusBatches(plan), evseStatusRecordsOf);
    expect(statuses.map((s) => s.EvseID)).toEqual([0, 1, 2, 3].map((i) => evseIdAt(plan, i)));
    for (const record of statuses) expect(statusOf(record).note).toBeUndefined();
  });

  it("по заказу присылает состояние, которого адаптер не знает", () => {
    const statuses = allRecords(
      evseStatusBatches({ evses: 10, unknownStatusRate: 0.2 }),
      evseStatusRecordsOf,
    );
    const noted = statuses.map(statusOf).filter((s) => s.note);
    expect(noted).toHaveLength(2);
    for (const status of noted) expect(status.status).toBe("UNKNOWN");
  });
});

describe("выгрузка цен", () => {
  it("продукты разбираются и переводятся в тарифы без отклонённых", () => {
    const products = pricingProductDataOf(pricingProductBody({ evses: 4, operators: 2 }));
    expect(products).toHaveLength(2);
    for (const product of products) {
      const result = toTariffs(product, { hubId: HUB });
      expect(result.rejected).toEqual([]);
      expect(result.tariffs.length).toBeGreaterThan(0);
    }
  });

  it("привязка точек к продуктам разбирается и даёт тариф каждой точке", () => {
    const plan = { evses: 4, operators: 2 };
    const pricing = allRecords(evsePricingBatches(plan), evsePricingOf);
    const links = evseTariffIds(pricing);
    expect(links).toHaveLength(4);
    for (const link of links) expect(link.tariffIds.length).toBeGreaterThan(0);
  });

  it("каждый тариф привязки существует среди переведённых продуктов", () => {
    const plan = { evses: 4, operators: 2 };
    const known = new Set(
      pricingProductDataOf(pricingProductBody(plan)).flatMap((product) =>
        toTariffs(product, { hubId: HUB }).tariffs.map((t) => t.tariffId),
      ),
    );
    const links = evseTariffIds(allRecords(evsePricingBatches(plan), evsePricingOf));
    for (const link of links) {
      for (const tariffId of link.tariffIds) expect(known.has(tariffId)).toBe(true);
    }
  });
});

describe("итоговые записи", () => {
  it("разбираются настоящим разбором и несут объём", () => {
    const batches = [...cdrBatches({ count: 3 })];
    const records = batches.flatMap((b) => b.body);
    expect(records).toHaveLength(3);
    for (const record of records) {
      const measured = toMeasuredCdr(record.record, { hubId: HUB });
      expect(measured.totalEnergyKwh).toBeGreaterThan(0);
      expect(measured.cdrId).toBe(measured.sessionId);
    }
  });

  it("повторяет заказанную долю записей — тем же номером сеанса", () => {
    const records = [...cdrBatches({ count: 100, duplicateRate: 0.05 })].flatMap((b) => b.body);
    expect(records).toHaveLength(100);

    const duplicates = records.filter((r) => r.duplicate);
    expect(duplicates).toHaveLength(5);

    const firstSeen = new Set<string>();
    for (const record of records) {
      const sessionId = String(record.record.SessionID);
      expect(firstSeen.has(sessionId)).toBe(record.duplicate);
      firstSeen.add(sessionId);
    }
  });

  it("повтор несёт ровно те же числа: иначе проверялась бы не идемпотентность", () => {
    const records = [...cdrBatches({ count: 20, duplicateRate: 0.05 })].flatMap((b) => b.body);
    const duplicate = records.find((r) => r.duplicate);
    const original = records.find(
      (r) => !r.duplicate && r.record.SessionID === duplicate?.record.SessionID,
    );
    expect(original).toBeDefined();
    expect(duplicate?.record).toEqual(original?.record);
  });
});

describe("уведомления и ответы хаба", () => {
  it("четыре вида уведомления разбираются и двигают сеанс туда, куда рисует диаграмма", () => {
    const events = (["Start", "Progress", "End", "Error"] as const).map((type) => {
      const body = chargingNotificationBody({ type, sessionId: "s-1", evseId: "SK*P00*E1" });
      return readChargingNotification(body).event;
    });
    expect(events).toEqual(["startAccepted", null, "cableUnplugged", "startRejected"]);
  });

  it("согласие и отказ хаба читаются транспортом как согласие и отказ", () => {
    expect(readAcknowledgement(acknowledgementBody({ accepted: true })).accepted).toBe(true);

    const refusal = readAcknowledgement(acknowledgementBody({ accepted: false, code: "202" }));
    expect(refusal.accepted).toBe(false);
    expect(refusal.code).toBe("202");
    expect(refusal.reason).toContain("занята");
  });
});
