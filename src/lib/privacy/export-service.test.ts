// §10 GDPR — «выгрузка своих данных» (право на переносимость, ст. 20).
//
// Главное, что проверяется: выгружается своё и только своё, и в выгрузке нет
// того, что не принадлежит человеку, а охраняет его — хеш пароля, секрет
// второго фактора, хеши кодов восстановления.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { beginEnrolment } from "@/lib/two-factor/two-factor";
import { exportPersonalData } from "./export-service";

const PREFIX = "test_export_";
let meId: string;
let otherId: string;
let zoneId: string;

beforeAll(async () => {
  const me = await prisma.user.create({
    data: {
      username: `${PREFIX}me`,
      passwordHash: "$2a$12$notarealhashbutlongenough000000000000000000000000000",
      email: `${PREFIX}me@example.com`,
      name: "Anna Example",
      preferredLocale: "sk",
    },
  });
  const other = await prisma.user.create({
    data: { username: `${PREFIX}other`, passwordHash: "x" },
  });
  meId = me.id;
  otherId = other.id;

  const zone = await prisma.gridZone.create({
    data: {
      code: `${PREFIX}zone`,
      country: "SK",
      name: "Export zone",
      currency: "EUR",
      spotPrice: "0.2000",
      spotPriceAt: new Date(),
    },
  });
  zoneId = zone.id;

  await prisma.wallet.create({
    data: { ownerUserId: meId, zoneId, kwhBalance: "7.500", fiatBalance: "12.34" },
  });
  await prisma.wallet.create({
    data: { ownerUserId: otherId, zoneId, kwhBalance: "99.000" },
  });
  await prisma.alertRule.create({
    data: { userId: meId, kind: "PRICE_ABOVE", zoneId, threshold: "0.2500" },
  });
  await prisma.alertRule.create({
    data: { userId: otherId, kind: "PRICE_BELOW", zoneId, threshold: "0.0100" },
  });
  await beginEnrolment(meId, `${PREFIX}me`);
});

afterAll(async () => {
  await prisma.alertRule.deleteMany({ where: { userId: { in: [meId, otherId] } } });
  await prisma.wallet.deleteMany({ where: { zoneId } });
  await prisma.gridZone.deleteMany({ where: { id: zoneId } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("exportPersonalData", () => {
  it("отдаёт профиль человека его словами", async () => {
    const data = await exportPersonalData(meId);
    expect(data.account.username).toBe(`${PREFIX}me`);
    expect(data.account.email).toBe(`${PREFIX}me@example.com`);
    expect(data.account.name).toBe("Anna Example");
    expect(data.account.preferredLocale).toBe("sk");
  });

  it("говорит, когда и по какому праву выгрузка сделана", async () => {
    const data = await exportPersonalData(meId);
    expect(data.about.lawfulBasis).toContain("GDPR");
    expect(Date.parse(data.about.exportedAt)).not.toBeNaN();
  });

  it("выгружает кошельки, пороги и прочее своё", async () => {
    const data = await exportPersonalData(meId);
    expect(data.wallets).toHaveLength(1);
    expect(data.wallets[0].kwhBalance).toBe("7.5");
    expect(data.alertRules).toHaveLength(1);
    expect(data.alertRules[0].kind).toBe("PRICE_ABOVE");
  });

  it("чужого в выгрузке нет", async () => {
    const data = await exportPersonalData(meId);
    expect(JSON.stringify(data)).not.toContain(`${PREFIX}other`);

    // Чужое ищется по строкам выгрузки, а не поиском «99» по всему тексту:
    // «99» попадается в миллисекундах отметки времени, и проверка падала в
    // каждый сотый прогон по причине, к чужим данным отношения не имеющей.
    expect(data.wallets.map((w) => w.kwhBalance)).toEqual(["7.5"]);
    expect(data.alertRules.map((r) => r.kind)).toEqual(["PRICE_ABOVE"]);
    expect(data.alertRules.map((r) => r.threshold)).toEqual(["0.25"]);
  });

  // Выгрузка — это то, что человек унесёт с собой: хеш пароля и секрет
  // второго фактора защищают его аккаунт, а не описывают его, и в чужих руках
  // они оружие.
  it("в выгрузке нет ни хеша пароля, ни секрета второго фактора", async () => {
    const data = await exportPersonalData(meId);
    const text = JSON.stringify(data);
    expect(text).not.toContain("$2a$");
    expect(text.toLowerCase()).not.toContain("passwordhash");
    expect(text.toLowerCase()).not.toContain("secretenc");
    expect(text.toLowerCase()).not.toContain("codehash");
  });

  it("про второй фактор сказано, что он включён, без самого секрета", async () => {
    const data = await exportPersonalData(meId);
    expect(data.security.twoFactor).toBe("enrolment started, not confirmed");
  });

  it("незнакомый человек — пусто, а не чужое", async () => {
    await expect(exportPersonalData("no-such-user")).rejects.toThrow();
  });

  it("пишет в журнал аудита: выгрузка — событие приватности", async () => {
    await exportPersonalData(meId);
    const entries = await prisma.auditLog.findMany({
      where: { entity: "User", entityId: meId, action: "privacy.export" },
    });
    expect(entries.length).toBeGreaterThan(0);
  });
});
