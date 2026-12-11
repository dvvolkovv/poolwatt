// Кто созывает собрание и правит паи — ТЗ §10, §21, O-7.
//
// Правила не существовало: `openVote`, `closeVote` и `setMemberShares` никто
// не охранял, потому что их не звал ни один экран. Здесь проверяется ровно
// оно: председатель — владелец компании кооператива, чужой кооператив
// отвечает «не найден», а паи правятся только внутри своего.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  assertCoopChair,
  castBallot,
  closeMeeting,
  openMeeting,
  readChairMeetings,
  readCoopBoard,
  updateMemberShares,
} from "./coop-service";

const PREFIX = "test_coopchair_";
const ZONE_CODE = "TESTCOOPCHAIR";

let zoneId: string;
let coopId: string;
let otherCoopId: string;
let chairId: string;
let memberUserId: string;
let strangerId: string;
let adminId: string;
let memberId: string;
let otherMemberId: string;

async function wipe() {
  await prisma.coopBallot.deleteMany({
    where: { vote: { coop: { name: { startsWith: PREFIX } } } },
  });
  await prisma.coopVote.deleteMany({ where: { coop: { name: { startsWith: PREFIX } } } });
  await prisma.coopMember.deleteMany({ where: { coop: { name: { startsWith: PREFIX } } } });
  await prisma.cooperative.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.company.deleteMany({ where: { regNumber: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();
  zoneId = (
    await prisma.gridZone.upsert({
      where: { code: ZONE_CODE },
      update: {},
      create: { code: ZONE_CODE, country: "SK", name: "Coop chair zone", currency: "EUR" },
    })
  ).id;

  const user = async (name: string, role: "USER" | "ADMIN" = "USER") =>
    (
      await prisma.user.upsert({
        where: { username: `${PREFIX}${name}` },
        update: { role },
        create: { username: `${PREFIX}${name}`, passwordHash: "x", role },
      })
    ).id;
  chairId = await user("chair");
  memberUserId = await user("member");
  strangerId = await user("stranger");
  adminId = await user("admin", "ADMIN");
});

beforeEach(async () => {
  await wipe();

  const company = async (suffix: string, ownerUserId: string) =>
    (
      await prisma.company.create({
        data: {
          legalName: `${PREFIX}company-${suffix}`,
          country: "SK",
          regNumber: `${PREFIX}${suffix}`,
          type: "COOPERATIVE",
          kybStatus: "APPROVED",
          ownerUserId,
        },
      })
    ).id;

  coopId = (
    await prisma.cooperative.create({
      data: { companyId: await company("own", chairId), zoneId, name: `${PREFIX}coop` },
    })
  ).id;
  otherCoopId = (
    await prisma.cooperative.create({
      data: { companyId: await company("other", strangerId), zoneId, name: `${PREFIX}other` },
    })
  ).id;

  memberId = (
    await prisma.coopMember.create({
      data: { coopId, userId: memberUserId, shares: 30, status: "ACTIVE", kycVerifiedAt: new Date() },
    })
  ).id;
  await prisma.coopMember.create({
    data: { coopId, userId: chairId, shares: 70, status: "ACTIVE", kycVerifiedAt: new Date() },
  });
  otherMemberId = (
    await prisma.coopMember.create({
      data: { coopId: otherCoopId, userId: strangerId, shares: 10, status: "ACTIVE" },
    })
  ).id;
});

afterAll(async () => {
  await wipe();
  await prisma.gridZone.deleteMany({ where: { code: ZONE_CODE } });
});

describe("assertCoopChair", () => {
  it("владелец компании кооператива — председатель", async () => {
    const chair = await assertCoopChair(coopId, chairId);
    expect(chair.coopId).toBe(coopId);
    expect(chair.currency).toBe("EUR");
  });

  it("оператор платформы тоже", async () => {
    await expect(assertCoopChair(coopId, adminId)).resolves.toMatchObject({ coopId });
  });

  it("член без компании — не председатель", async () => {
    await expect(assertCoopChair(coopId, memberUserId)).rejects.toThrow(/not found/i);
  });

  it("чужой кооператив и несуществующий отвечают одинаково", async () => {
    const foreign = await assertCoopChair(otherCoopId, strangerId);
    expect(foreign.coopId).toBe(otherCoopId);
    await expect(assertCoopChair(otherCoopId, chairId)).rejects.toThrow("Cooperative not found");
    await expect(assertCoopChair("nosuchcoop", chairId)).rejects.toThrow("Cooperative not found");
  });
});

describe("readCoopBoard", () => {
  it("паи и доли считаются от активных членов", async () => {
    const board = await readCoopBoard(coopId, chairId);
    expect(board.totalShares).toBe(100);
    expect(board.members).toHaveLength(2);
    expect(board.members[0].shares).toBe(70);
    expect(board.members[0].sharePercent).toBeCloseTo(70, 5);
  });

  it("член, который ещё не прошёл KYC, в итог паёв не входит", async () => {
    await prisma.coopMember.create({
      data: { coopId, userId: strangerId, shares: 900, status: "PENDING" },
    });
    const board = await readCoopBoard(coopId, chairId);
    expect(board.totalShares).toBe(100);
    const pending = board.members.find((m) => m.userId === strangerId);
    expect(pending?.sharePercent).toBeNull();
  });

  it("не председателю реестр не отдаётся", async () => {
    await expect(readCoopBoard(coopId, memberUserId)).rejects.toThrow(/not found/i);
  });
});

describe("updateMemberShares", () => {
  it("председатель меняет паи, и это попадает в журнал §16.11", async () => {
    await updateMemberShares({ coopId, userId: chairId, memberId, shares: 45 });
    const member = await prisma.coopMember.findUniqueOrThrow({ where: { id: memberId } });
    expect(member.shares).toBe(45);

    const entry = await prisma.auditLog.findFirst({
      where: { entity: "CoopMember", entityId: memberId, action: "coop.member.shares" },
      orderBy: { at: "desc" },
    });
    expect(entry?.actor).toBe(chairId);
  });

  it("чужой член не правится даже своим председателем", async () => {
    await expect(
      updateMemberShares({ coopId, userId: chairId, memberId: otherMemberId, shares: 1 }),
    ).rejects.toThrow("Member not found");
    const untouched = await prisma.coopMember.findUniqueOrThrow({ where: { id: otherMemberId } });
    expect(untouched.shares).toBe(10);
  });

  it("отрицательные паи становятся нулём, а не долгом", async () => {
    await updateMemberShares({ coopId, userId: chairId, memberId, shares: -5 });
    const member = await prisma.coopMember.findUniqueOrThrow({ where: { id: memberId } });
    expect(member.shares).toBe(0);
  });
});

describe("openMeeting / closeMeeting", () => {
  const tomorrow = () => new Date(Date.now() + 24 * 3600_000);

  it("председатель созывает собрание", async () => {
    const vote = await openMeeting({
      coopId,
      userId: chairId,
      question: "Купить второй накопитель?",
      options: ["Да", "Нет"],
      closesAt: tomorrow(),
    });
    expect(vote.status).toBe("OPEN");
    expect(vote.options).toEqual(["Да", "Нет"]);
  });

  it("собрание, которое уже закрылось, созвать нельзя", async () => {
    await expect(
      openMeeting({
        coopId,
        userId: chairId,
        question: "Задним числом?",
        options: ["Да", "Нет"],
        closesAt: new Date(Date.now() - 1000),
      }),
    ).rejects.toThrow(/future/i);
  });

  it("одного варианта недостаточно", async () => {
    await expect(
      openMeeting({
        coopId,
        userId: chairId,
        question: "Только да?",
        options: ["Да"],
        closesAt: tomorrow(),
      }),
    ).rejects.toThrow(/two options/i);
  });

  it("член созвать собрание не может", async () => {
    await expect(
      openMeeting({
        coopId,
        userId: memberUserId,
        question: "Можно?",
        options: ["Да", "Нет"],
        closesAt: tomorrow(),
      }),
    ).rejects.toThrow(/not found/i);
  });

  it("закрытие публикует итог и второй раз не проходит", async () => {
    const vote = await openMeeting({
      coopId,
      userId: chairId,
      question: "Купить второй накопитель?",
      options: ["Да", "Нет"],
      closesAt: tomorrow(),
    });
    await castBallot({ voteId: vote.id, userId: memberUserId, option: "Да" });
    await castBallot({ voteId: vote.id, userId: chairId, option: "Да" });

    const outcome = await closeMeeting({ coopId, userId: chairId, voteId: vote.id });
    expect(outcome.winner).toBe("Да");
    expect(outcome.totalVotes).toBe(2);

    await expect(
      closeMeeting({ coopId, userId: chairId, voteId: vote.id }),
    ).rejects.toThrow(/already closed/i);
  });

  it("голосование чужого кооператива не закрывается", async () => {
    const vote = await openMeeting({
      coopId: otherCoopId,
      userId: strangerId,
      question: "Чужой вопрос",
      options: ["Да", "Нет"],
      closesAt: tomorrow(),
    });
    await expect(
      closeMeeting({ coopId, userId: chairId, voteId: vote.id }),
    ).rejects.toThrow("Vote not found");
  });
});

describe("собрания, какими их видит председатель", () => {
  const tomorrow = () => new Date(Date.now() + 24 * 3600_000);

  it("показывает свои голосования и число поданных бюллетеней", async () => {
    const vote = await openMeeting({
      coopId,
      userId: chairId,
      question: "Где поставить следующий накопитель?",
      options: ["Село", "Город"],
      closesAt: tomorrow(),
    });
    await castBallot({ voteId: vote.id, userId: memberUserId, option: "Село" });

    const meetings = await readChairMeetings(coopId, chairId);
    expect(meetings).toHaveLength(1);
    expect(meetings[0]).toMatchObject({ id: vote.id, status: "OPEN", ballots: 1, result: null });
  });

  it("итог появляется только у закрытого — §21", async () => {
    const vote = await openMeeting({
      coopId,
      userId: chairId,
      question: "Закрыть ли год?",
      options: ["Да", "Нет"],
      closesAt: tomorrow(),
    });
    await castBallot({ voteId: vote.id, userId: memberUserId, option: "Да" });
    expect((await readChairMeetings(coopId, chairId))[0].result).toBeNull();

    await closeMeeting({ coopId, userId: chairId, voteId: vote.id });
    expect((await readChairMeetings(coopId, chairId))[0].result?.winner).toBe("Да");
  });

  it("чужому кооперативу — «не найден»", async () => {
    await expect(readChairMeetings(coopId, strangerId)).rejects.toThrow("Cooperative not found");
  });
});
