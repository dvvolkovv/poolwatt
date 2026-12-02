// §47: второй фактор требуется от сотрудника — у кого есть роль в сети.
//
// Водителя это не касается: ТЗ такого от него не требует, а запереть человека
// в его же кошельке из-за требования, которого к нему не предъявляли, было бы
// нашей выдумкой, а не §47.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { ensureBuiltInRoles } from "@/lib/staff/staff-service";
import { codeAt, stepFor } from "./totp";
import { beginEnrolment, confirmEnrolment } from "./two-factor";
import { requiresTwoFactor, staffTwoFactorState } from "./staff-gate";

const PREFIX = "test_2fagate_";
let driverId: string;
let staffId: string;
let operatorId: string;

beforeAll(async () => {
  const driver = await prisma.user.create({
    data: { username: `${PREFIX}driver`, passwordHash: "x" },
  });
  const staff = await prisma.user.create({
    data: { username: `${PREFIX}engineer`, passwordHash: "x" },
  });
  driverId = driver.id;
  staffId = staff.id;

  const operator = await prisma.chargerOperator.create({
    data: { displayName: `${PREFIX}network`, slug: `${PREFIX}network` },
  });
  operatorId = operator.id;
  const roles = await ensureBuiltInRoles(operatorId);
  const engineer = roles.find((role) => role.name === "ENGINEER")!;
  await prisma.employee.create({
    data: { operatorId, userId: staffId, roleId: engineer.id },
  });
});

beforeEach(async () => {
  await prisma.twoFactorRecoveryCode.deleteMany({
    where: { userId: { in: [driverId, staffId] } },
  });
  await prisma.userTwoFactor.deleteMany({
    where: { userId: { in: [driverId, staffId] } },
  });
});

afterAll(async () => {
  await prisma.employee.deleteMany({ where: { operatorId } });
  await prisma.staffRole.deleteMany({ where: { operatorId } });
  await prisma.chargerOperator.deleteMany({ where: { id: operatorId } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("requiresTwoFactor", () => {
  it("сотруднику сети — да", async () => {
    expect(await requiresTwoFactor(staffId)).toBe(true);
  });

  it("водителю — нет", async () => {
    expect(await requiresTwoFactor(driverId)).toBe(false);
  });

  it("своя роль из набора прав — тоже сотрудник", async () => {
    const custom = await prisma.staffRole.create({
      data: { operatorId, name: `${PREFIX}own`, permissions: ["points.read"] },
    });
    const user = await prisma.user.create({
      data: { username: `${PREFIX}custom`, passwordHash: "x" },
    });
    await prisma.employee.create({
      data: { operatorId, userId: user.id, roleId: custom.id },
    });
    expect(await requiresTwoFactor(user.id)).toBe(true);
  });
});

describe("staffTwoFactorState", () => {
  it("водитель — не сотрудник, и его не спрашивают", async () => {
    expect(await staffTwoFactorState(driverId)).toBe("not_staff");
  });

  it("сотрудник без фактора обязан его включить", async () => {
    expect(await staffTwoFactorState(staffId)).toBe("enrol_required");
  });

  it("незавершённое включение не считается включённым", async () => {
    await beginEnrolment(staffId, "engineer@example.com");
    expect(await staffTwoFactorState(staffId)).toBe("enrol_required");
  });

  it("включённый фактор открывает рабочие страницы", async () => {
    const { secret } = await beginEnrolment(staffId, "engineer@example.com");
    await confirmEnrolment(staffId, codeAt(secret, stepFor(Date.now())));
    expect(await staffTwoFactorState(staffId)).toBe("ready");
  });
});
