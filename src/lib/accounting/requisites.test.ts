// Реквизиты сети для налоговых документов — ТЗ §46, US-46.
//
// Правило «реквизиты правит только владелец, читает и бухгалтер §47» до этого
// прогона жило внутри серверного действия страницы. Здесь проверяется оно и
// то, ради чего реквизиты существуют: ставка НДС и номера счетов попадают в
// документ, поэтому их изменение остаётся в журнале аудита.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { RequisitesError, readRequisites, saveRequisites } from "./requisites";

const PREFIX = "test_requisites_";
const SLUG = `${PREFIX}net`;

let ownerId: string;
let accountantId: string;
let engineerId: string;
let strangerId: string;
let operatorId: string;

async function wipe() {
  await prisma.operatorAccounting.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.employee.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.staffRole.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();

  const user = (name: string) =>
    prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } });
  ownerId = (await user("owner")).id;
  accountantId = (await user("accountant")).id;
  engineerId = (await user("engineer")).id;
  strangerId = (await user("stranger")).id;

  operatorId = (
    await prisma.chargerOperator.create({
      data: {
        slug: SLUG,
        displayName: "Requisites network",
        claimedById: ownerId,
        claimedAt: new Date(),
      },
    })
  ).id;

  const role = async (name: string, permissions: string[]) =>
    prisma.staffRole.create({ data: { operatorId, name, permissions } });
  const accountant = await role("ACCOUNTANT", ["points.read", "finance.read"]);
  const engineer = await role("ENGINEER", ["points.read", "workorders.write"]);
  await prisma.employee.create({
    data: { operatorId, userId: accountantId, roleId: accountant.id },
  });
  await prisma.employee.create({
    data: { operatorId, userId: engineerId, roleId: engineer.id },
  });
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("saveRequisites", () => {
  it("владелец сохраняет реквизиты; код страны приводится к верхнему регистру", async () => {
    const saved = await saveRequisites(operatorId, ownerId, false, {
      legalName: "Requisites s.r.o.",
      regNumber: "12345678",
      vatNumber: "SK1234567890",
      addressLine: "Hlavná 1",
      city: "Košice",
      country: "sk",
      vatRatePct: 20,
      taxNote: null,
      datevConsultantNo: null,
      datevClientNo: null,
      revenueAccount: "8400",
      counterAccount: "1200",
      fiscalYearStart: null,
      bmdClientNo: null,
    });
    expect(saved.country).toBe("SK");
    // Начало финансового года без ответа — январь, а не пустота.
    expect(saved.fiscalYearStart).toBe(1);

    const audit = await prisma.auditLog.findFirst({
      where: {
        entity: "OperatorAccounting",
        entityId: operatorId,
        action: "accounting.requisites.saved",
      },
    });
    expect(audit).not.toBeNull();
  });

  it("второй раз — правка той же записи, а не вторая", async () => {
    await saveRequisites(operatorId, ownerId, false, { vatRatePct: 10 });
    expect(await prisma.operatorAccounting.count({ where: { operatorId } })).toBe(1);
    const row = await prisma.operatorAccounting.findUniqueOrThrow({ where: { operatorId } });
    expect(Number(row.vatRatePct)).toBe(10);
    // Не присланное поле остаётся прежним: правка одной ставки не стирает адрес.
    expect(row.legalName).toBe("Requisites s.r.o.");
  });

  it("бухгалтеру §47 править нельзя — реквизиты это подпись сети", async () => {
    await expect(
      saveRequisites(operatorId, accountantId, false, { vatRatePct: 0 }),
    ).rejects.toThrow(RequisitesError);
  });

  it("чужому — нельзя, и несуществующей сети тоже", async () => {
    await expect(saveRequisites(operatorId, strangerId, false, {})).rejects.toThrow(
      RequisitesError,
    );
    await expect(saveRequisites("nope", ownerId, false, {})).rejects.toThrow(RequisitesError);
  });

  it("ставка НДС вне ноля-ста не сохраняется: это неверный документ", async () => {
    await expect(
      saveRequisites(operatorId, ownerId, false, { vatRatePct: 120 }),
    ).rejects.toThrow(RequisitesError);
  });
});

describe("readRequisites", () => {
  it("владелец и бухгалтер §47 читают; инженер и чужой — нет", async () => {
    expect(await readRequisites(operatorId, ownerId, false)).not.toBeNull();
    expect(await readRequisites(operatorId, accountantId, false)).not.toBeNull();
    expect(await readRequisites(operatorId, engineerId, false)).toBeNull();
    expect(await readRequisites(operatorId, strangerId, false)).toBeNull();
  });

  it("сеть без заполненных реквизитов — не отказ, а пустая карточка", async () => {
    const other = await prisma.chargerOperator.create({
      data: {
        slug: `${SLUG}2`,
        displayName: "Requisites network two",
        claimedById: ownerId,
        claimedAt: new Date(),
      },
    });
    const view = await readRequisites(other.id, ownerId, false);
    expect(view).not.toBeNull();
    expect(view!.requisites).toBeNull();
    await prisma.chargerOperator.delete({ where: { id: other.id } });
  });
});
