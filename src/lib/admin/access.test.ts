import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { isPlatformOperator } from "./access";

const PREFIX = "test_adminaccess_";

describe("isPlatformOperator", () => {
  let adminId: string;
  let userId: string;

  async function cleanup() {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  }

  beforeAll(async () => {
    await cleanup();
    adminId = (
      await prisma.user.create({
        data: { username: PREFIX + "admin", passwordHash: "x", role: "ADMIN" },
      })
    ).id;
    userId = (
      await prisma.user.create({
        data: { username: PREFIX + "plain", passwordHash: "x" },
      })
    ).id;
  });

  afterAll(cleanup);

  it("признаёт оператора платформы", async () => {
    expect(await isPlatformOperator(adminId)).toBe(true);
  });

  it("не признаёт обычную учётную запись", async () => {
    expect(await isPlatformOperator(userId)).toBe(false);
  });

  // Роль живёт в базе, а в куке входа — её снимок на момент входа. Права,
  // выданные позже, обязаны действовать сразу, без повторного входа.
  it("видит роль, выданную после входа, без нового входа", async () => {
    await prisma.user.update({ where: { id: userId }, data: { role: "ADMIN" } });
    expect(await isPlatformOperator(userId)).toBe(true);
  });

  it("на несуществующей учётной записи отвечает «нет», а не падает", async () => {
    expect(await isPlatformOperator("no-such-user")).toBe(false);
  });
});
