// §15 «Авторизация: OAuth 2.0 для пользователей» — личный токен доступа.
//
// Главное, что проверяется: секрет показан один раз и в базе лежит хешем;
// отозванный и просроченный токен не пускают; право `staff` не выдаётся тому,
// кто не включил второй фактор §47 — иначе токен был бы дорогой в обход
// второго фактора.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { codeAt, stepFor } from "@/lib/two-factor/totp";
import { beginEnrolment, confirmEnrolment } from "@/lib/two-factor/two-factor";
import {
  MAX_TOKENS_PER_USER,
  SCOPES,
  TokenError,
  listTokens,
  mintToken,
  revokeToken,
  verifyUserToken,
} from "./token-service";

const PREFIX = "test_apitoken_";
let driverId: string;
let staffId: string;
let ownerId: string;
let operatorId: string;

beforeAll(async () => {
  driverId = (
    await prisma.user.create({ data: { username: `${PREFIX}driver`, passwordHash: "x" } })
  ).id;
  staffId = (
    await prisma.user.create({ data: { username: `${PREFIX}staff`, passwordHash: "x" } })
  ).id;
  ownerId = (
    await prisma.user.create({ data: { username: `${PREFIX}owner`, passwordHash: "x" } })
  ).id;

  const operator = await prisma.chargerOperator.create({
    data: {
      slug: `${PREFIX}net`,
      displayName: `${PREFIX}net`,
      claimedById: ownerId,
      claimedAt: new Date(),
    },
  });
  operatorId = operator.id;
  const role = await prisma.staffRole.create({
    data: { operatorId, name: "ENGINEER", permissions: ["workorders.read"], builtIn: true },
  });
  await prisma.employee.create({
    data: { operatorId, userId: staffId, roleId: role.id },
  });
});

beforeEach(async () => {
  await prisma.userApiToken.deleteMany({
    where: { userId: { in: [driverId, staffId, ownerId] } },
  });
  await prisma.twoFactorRecoveryCode.deleteMany({
    where: { userId: { in: [staffId, ownerId] } },
  });
  await prisma.userTwoFactor.deleteMany({ where: { userId: { in: [staffId, ownerId] } } });
});

afterAll(async () => {
  await prisma.employee.deleteMany({ where: { operatorId } });
  await prisma.staffRole.deleteMany({ where: { operatorId } });
  await prisma.chargerOperator.deleteMany({ where: { id: operatorId } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("mintToken", () => {
  it("выдаёт секрет один раз, в базе — хеш", async () => {
    const minted = await mintToken(driverId, { name: "car", scopes: ["read"] });
    expect(minted.token).toMatch(/^pwt_u_[A-Za-z0-9_-]{32,}$/);
    const row = await prisma.userApiToken.findUniqueOrThrow({ where: { id: minted.id } });
    expect(row.tokenHash).not.toContain(minted.token);
    expect(minted.token).toContain(row.prefix);
  });

  it("права сохраняются как даны, и только известные", async () => {
    const minted = await mintToken(driverId, { name: "car", scopes: ["read", "charge"] });
    expect(minted.scopes).toEqual(["read", "charge"]);
    await expect(
      mintToken(driverId, { name: "bad", scopes: ["everything"] as never }),
    ).rejects.toThrow(TokenError);
  });

  it("без имени и без прав токена не бывает", async () => {
    await expect(mintToken(driverId, { name: " ", scopes: ["read"] })).rejects.toThrow(TokenError);
    await expect(mintToken(driverId, { name: "x", scopes: [] })).rejects.toThrow(TokenError);
  });

  it("право staff требует включённого второго фактора §47", async () => {
    await expect(
      mintToken(staffId, { name: "van", scopes: ["staff"] }),
    ).rejects.toThrow(TokenError);

    const { secret } = await beginEnrolment(staffId, "staff@example.com");
    await confirmEnrolment(staffId, codeAt(secret, stepFor(Date.now())));
    const minted = await mintToken(staffId, { name: "van", scopes: ["staff"] });
    expect(minted.scopes).toEqual(["staff"]);
  });

  it("водителю право staff ни к чему и не выдаётся", async () => {
    await expect(
      mintToken(driverId, { name: "car", scopes: ["staff"] }),
    ).rejects.toThrow(TokenError);
  });

  it("владелец сети берёт право staff, хотя в штате его нет", async () => {
    // Кабинет сети §28–§31 — работа в сети, и ключ к нему тот же `staff`.
    // Владелец при этом не `Employee`: он заявил сеть, а себя в штат не внёс.
    const { secret } = await beginEnrolment(ownerId, "owner@example.com");
    await confirmEnrolment(ownerId, codeAt(secret, stepFor(Date.now())));
    const minted = await mintToken(ownerId, { name: "network", scopes: ["staff"] });
    expect(minted.scopes).toEqual(["staff"]);
  });

  it("больше двадцати токенов на человека не держим", async () => {
    for (let i = 0; i < MAX_TOKENS_PER_USER; i++) {
      await mintToken(driverId, { name: `t${i}`, scopes: ["read"] });
    }
    await expect(mintToken(driverId, { name: "one more", scopes: ["read"] })).rejects.toThrow(
      TokenError,
    );
  });

  it("пишет в журнал аудита", async () => {
    const minted = await mintToken(driverId, { name: "car", scopes: ["read"] });
    const entries = await prisma.auditLog.findMany({
      where: { entity: "UserApiToken", entityId: minted.id },
    });
    expect(entries.map((e) => e.action)).toContain("api_token.minted");
  });
});

describe("verifyUserToken", () => {
  it("узнаёт свой секрет и возвращает человека с его правами", async () => {
    const minted = await mintToken(driverId, { name: "car", scopes: ["read", "book"] });
    const seen = await verifyUserToken(minted.token);
    expect(seen?.userId).toBe(driverId);
    expect(seen?.scopes).toEqual(["read", "book"]);
    expect(seen?.username).toBe(`${PREFIX}driver`);
  });

  it("чужой и испорченный секрет не проходят", async () => {
    const minted = await mintToken(driverId, { name: "car", scopes: ["read"] });
    expect(await verifyUserToken(`${minted.token}x`)).toBeNull();
    expect(await verifyUserToken("pwt_u_nonsense")).toBeNull();
    expect(await verifyUserToken("")).toBeNull();
  });

  it("отозванный токен перестаёт работать сразу", async () => {
    const minted = await mintToken(driverId, { name: "car", scopes: ["read"] });
    await revokeToken(driverId, minted.id);
    expect(await verifyUserToken(minted.token)).toBeNull();
  });

  it("просроченный токен не пускают", async () => {
    const minted = await mintToken(driverId, {
      name: "car",
      scopes: ["read"],
      expiresInDays: 1,
    });
    await prisma.userApiToken.update({
      where: { id: minted.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await verifyUserToken(minted.token)).toBeNull();
  });

  it("отметка о последнем использовании ставится не чаще раза в минуту", async () => {
    const minted = await mintToken(driverId, { name: "car", scopes: ["read"] });
    await verifyUserToken(minted.token);
    const first = (
      await prisma.userApiToken.findUniqueOrThrow({ where: { id: minted.id } })
    ).lastUsedAt;
    expect(first).not.toBeNull();

    await verifyUserToken(minted.token);
    const second = (
      await prisma.userApiToken.findUniqueOrThrow({ where: { id: minted.id } })
    ).lastUsedAt;
    expect(second?.getTime()).toBe(first?.getTime());
  });
});

describe("listTokens и revokeToken", () => {
  it("свои токены видны без секретов, чужие не видны", async () => {
    await mintToken(driverId, { name: "car", scopes: ["read"] });
    await mintToken(staffId, { name: "van", scopes: ["read"] });
    const mine = await listTokens(driverId);
    expect(mine).toHaveLength(1);
    expect(mine[0].name).toBe("car");
    expect(JSON.stringify(mine)).not.toContain("tokenHash");
  });

  it("отозвать можно только своё", async () => {
    const minted = await mintToken(driverId, { name: "car", scopes: ["read"] });
    await expect(revokeToken(staffId, minted.id)).rejects.toThrow(TokenError);
    await revokeToken(driverId, minted.id);
    const mine = await listTokens(driverId);
    expect(mine[0].revokedAt).not.toBeNull();
  });
});

describe("SCOPES", () => {
  it("права названы по делу, а не «всё»", () => {
    expect(SCOPES).toEqual([
      "read", "charge", "trade", "book", "coop", "account", "staff", "analytics",
      "wholesale",
    ]);
  });
});
