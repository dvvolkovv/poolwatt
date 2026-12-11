// Cooperative service — ТЗ §2 ("Кооператив — владелец накопителей"), §7,
// §16.10 (income pro rata, one member one vote), §24.1 (KYC gates use of
// received kWh), US-10 and US-21.
//
// The arithmetic lives in coop.ts; this layer is persistence, gating and the
// audit trail. Every state change a member can see in the app — joining,
// share changes, a payout, a closed vote — is written to AuditLog per §16.11.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { Db } from "./audit";
import { writeAudit } from "./audit";
import { num } from "./decimal";
import { distributeIncome, sharePercent, tallyVotes, type OptionTally } from "./coop";
import { roundMoney } from "./precision";

export interface CreateCooperativeInput {
  companyId: string;
  zoneId: string;
  name: string;
  actorUserId: string;
}

export async function createCooperative(input: CreateCooperativeInput, db: Db = prisma) {
  const company = await db.company.findUnique({ where: { id: input.companyId } });
  if (!company) throw new Error(`Company not found: ${input.companyId}`);
  if (company.type !== "COOPERATIVE") {
    throw new Error(`Company ${company.legalName} is not of type COOPERATIVE`);
  }

  const coop = await db.cooperative.create({
    data: { companyId: input.companyId, zoneId: input.zoneId, name: input.name },
  });
  await writeAudit(db, {
    actor: input.actorUserId,
    entity: "Cooperative",
    entityId: coop.id,
    action: "coop.create",
    after: { name: coop.name, zoneId: coop.zoneId },
  });
  return coop;
}

export interface AddMemberInput {
  coopId: string;
  userId: string;
  shares: number;
  actorUserId: string;
}

/**
 * Admit a member, or return the existing membership unchanged. Shares are
 * never silently overwritten here — a stake change goes through
 * setMemberShares so it leaves an audit entry with its before/after.
 */
export async function addMember(input: AddMemberInput, db: Db = prisma) {
  const existing = await db.coopMember.findUnique({
    where: { coopId_userId: { coopId: input.coopId, userId: input.userId } },
  });
  if (existing) return existing;

  const shares = Math.max(0, Math.trunc(input.shares));
  const member = await db.coopMember.create({
    data: { coopId: input.coopId, userId: input.userId, shares },
  });
  await writeAudit(db, {
    actor: input.actorUserId,
    entity: "CoopMember",
    entityId: member.id,
    action: "coop.member.add",
    after: { userId: member.userId, shares: member.shares, status: member.status },
  });
  return member;
}

/** §24.1 — KYC is what turns a pending membership into a voting, trading one. */
export async function verifyMemberKyc(
  input: { memberId: string; actorUserId: string },
  db: Db = prisma,
) {
  const before = await db.coopMember.findUniqueOrThrow({ where: { id: input.memberId } });
  const member = await db.coopMember.update({
    where: { id: input.memberId },
    data: { status: "ACTIVE", kycVerifiedAt: new Date() },
  });
  await writeAudit(db, {
    actor: input.actorUserId,
    entity: "CoopMember",
    entityId: member.id,
    action: "coop.member.kyc",
    before: { status: before.status },
    after: { status: member.status },
  });
  return member;
}

export async function setMemberShares(
  input: { memberId: string; shares: number; actorUserId: string },
  db: Db = prisma,
) {
  const shares = Math.max(0, Math.trunc(input.shares));
  const before = await db.coopMember.findUniqueOrThrow({ where: { id: input.memberId } });
  const member = await db.coopMember.update({
    where: { id: input.memberId },
    data: { shares },
  });
  await writeAudit(db, {
    actor: input.actorUserId,
    entity: "CoopMember",
    entityId: member.id,
    action: "coop.member.shares",
    before: { shares: before.shares },
    after: { shares: member.shares },
  });
  return member;
}

export interface RecordPayoutInput {
  coopId: string;
  periodStart: Date;
  periodEnd: Date;
  incomeAmount: number;
  actorUserId: string;
  note?: string;
}

/**
 * Close an income period: split it across the active members by shares and
 * store the split. Stored rather than recomputed, so a later share change
 * cannot rewrite what a member was already told they earned (US-10
 * "история выплат").
 */
export async function recordPayout(input: RecordPayoutInput, db: Db = prisma) {
  const duplicate = await db.coopPayout.findUnique({
    where: {
      coopId_periodStart_periodEnd: {
        coopId: input.coopId,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
      },
    },
  });
  if (duplicate) {
    throw new Error(
      `Cooperative ${input.coopId} already has a payout for ${input.periodStart.toISOString()}..${input.periodEnd.toISOString()}`,
    );
  }

  const coop = await db.cooperative.findUniqueOrThrow({
    where: { id: input.coopId },
    include: { zone: { select: { currency: true } } },
  });
  const members = await db.coopMember.findMany({
    where: { coopId: input.coopId, status: "ACTIVE" },
    orderBy: { joinedAt: "asc" },
  });

  const allocations = distributeIncome(
    input.incomeAmount,
    members.map((m) => ({ memberId: m.id, shares: m.shares })),
  );
  const totalShares = members.reduce((sum, m) => sum + Math.max(0, m.shares), 0);

  const payout = await db.coopPayout.create({
    data: {
      coopId: input.coopId,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      incomeAmount: new Prisma.Decimal(roundMoney(input.incomeAmount)),
      currency: coop.zone.currency,
      totalShares,
      note: input.note,
      allocations: {
        create: allocations.map((a) => ({
          memberId: a.memberId,
          shares: a.shares,
          amount: new Prisma.Decimal(a.amount),
        })),
      },
    },
  });

  await writeAudit(db, {
    actor: input.actorUserId,
    entity: "CoopPayout",
    entityId: payout.id,
    action: "coop.payout.record",
    after: {
      incomeAmount: roundMoney(input.incomeAmount),
      totalShares,
      allocations: allocations.map((a) => ({ memberId: a.memberId, amount: a.amount })),
    },
  });
  return payout;
}

export interface MemberPayoutView {
  payoutId: string;
  periodStart: Date;
  periodEnd: Date;
  shares: number;
  amount: number;
  currency: string;
  paidAt: Date | null;
  /** §21 — чем заплатили: кошелёк Poolwatt или смарт-контракт. */
  rail: "INTERNAL" | "CONTRACT" | null;
}

export interface MemberSharesView {
  coopId: string;
  coopName: string;
  memberId: string;
  status: string;
  shares: number;
  totalShares: number;
  sharePercent: number | null;
  currency: string;
  /** Sum of every allocation ever made to this member. */
  incomeToDate: number;
  /** Allocations not yet marked paid out. */
  pendingIncome: number;
  payouts: MemberPayoutView[];
}

/** GET /v1/coop/{id}/shares/me — US-10. null when the user is not a member. */
export async function readMemberShares(
  coopId: string,
  userId: string,
  db: Db = prisma,
): Promise<MemberSharesView | null> {
  const member = await db.coopMember.findUnique({
    where: { coopId_userId: { coopId, userId } },
    include: {
      coop: { include: { zone: { select: { currency: true } } } },
      allocations: {
        include: { payout: true },
        orderBy: { payout: { periodStart: "desc" } },
      },
    },
  });
  if (!member) return null;

  const activeMembers = await db.coopMember.findMany({
    where: { coopId, status: "ACTIVE" },
    select: { shares: true },
  });
  const totalShares = activeMembers.reduce((sum, m) => sum + Math.max(0, m.shares), 0);

  const payouts: MemberPayoutView[] = member.allocations.map((a) => ({
    payoutId: a.payoutId,
    periodStart: a.payout.periodStart,
    periodEnd: a.payout.periodEnd,
    shares: a.shares,
    amount: num(a.amount),
    currency: a.payout.currency,
    paidAt: a.paidAt,
    rail: (a.rail ?? null) as "INTERNAL" | "CONTRACT" | null,
  }));

  return {
    coopId,
    coopName: member.coop.name,
    memberId: member.id,
    status: member.status,
    shares: member.shares,
    totalShares,
    sharePercent: sharePercent(member.shares, totalShares),
    currency: member.coop.zone.currency,
    incomeToDate: roundMoney(payouts.reduce((sum, p) => sum + p.amount, 0)),
    pendingIncome: roundMoney(
      payouts.filter((p) => p.paidAt == null).reduce((sum, p) => sum + p.amount, 0),
    ),
    payouts,
  };
}

export interface OpenVoteInput {
  coopId: string;
  question: string;
  options: string[];
  closesAt: Date;
  actorUserId: string;
}

export async function openVote(input: OpenVoteInput, db: Db = prisma) {
  const options = input.options.map((o) => o.trim()).filter((o) => o.length > 0);
  if (options.length < 2) throw new Error("A vote needs at least two options");

  const vote = await db.coopVote.create({
    data: {
      coopId: input.coopId,
      question: input.question,
      options,
      closesAt: input.closesAt,
    },
  });
  await writeAudit(db, {
    actor: input.actorUserId,
    entity: "CoopVote",
    entityId: vote.id,
    action: "coop.vote.open",
    after: { question: vote.question, options, closesAt: vote.closesAt },
  });
  return vote;
}

/**
 * Cast or change a ballot. One member, one vote: the (voteId, memberId)
 * unique constraint means a second ballot updates the first rather than
 * adding a second voice, and shares are deliberately not consulted.
 */
export async function castBallot(
  input: { voteId: string; userId: string; option: string },
  db: Db = prisma,
) {
  const vote = await db.coopVote.findUniqueOrThrow({ where: { id: input.voteId } });
  if (vote.status === "CLOSED") throw new Error(`Vote ${vote.id} is closed`);
  if (vote.closesAt.getTime() <= Date.now()) throw new Error(`Vote ${vote.id} is closed`);
  if (!vote.options.includes(input.option)) {
    throw new Error(`"${input.option}" is not an option on this vote`);
  }

  const member = await db.coopMember.findUnique({
    where: { coopId_userId: { coopId: vote.coopId, userId: input.userId } },
  });
  if (!member) throw new Error("Only members of the cooperative may vote");
  if (member.status !== "ACTIVE") {
    throw new Error("Only KYC-verified (ACTIVE) members may vote");
  }

  return db.coopBallot.upsert({
    where: { voteId_memberId: { voteId: vote.id, memberId: member.id } },
    update: { option: input.option },
    create: { voteId: vote.id, memberId: member.id, option: input.option },
  });
}

export interface VoteOutcome {
  voteId: string;
  tallies: OptionTally[];
  totalVotes: number;
  winner: string | null;
}

/** US-21 — "результаты видны после закрытия голосования". */
export async function closeVote(
  input: { voteId: string; actorUserId: string },
  db: Db = prisma,
): Promise<VoteOutcome> {
  const vote = await db.coopVote.findUniqueOrThrow({
    where: { id: input.voteId },
    include: { ballots: { orderBy: { castAt: "asc" } } },
  });

  const result = tallyVotes(
    vote.ballots.map((b) => ({ memberId: b.memberId, option: b.option })),
    vote.options,
  );

  await db.coopVote.update({
    where: { id: vote.id },
    data: { status: "CLOSED", closedAt: new Date(), winner: result.winner },
  });
  await writeAudit(db, {
    actor: input.actorUserId,
    entity: "CoopVote",
    entityId: vote.id,
    action: "coop.vote.close",
    after: { tallies: result.tallies, totalVotes: result.totalVotes, winner: result.winner },
  });

  return { voteId: vote.id, ...result };
}

/** Read a closed vote's published result; null while it is still open. */
export async function readVoteOutcome(voteId: string, db: Db = prisma): Promise<VoteOutcome | null> {
  const vote = await db.coopVote.findUniqueOrThrow({
    where: { id: voteId },
    include: { ballots: true },
  });
  if (vote.status !== "CLOSED") return null;
  const result = tallyVotes(
    vote.ballots.map((b) => ({ memberId: b.memberId, option: b.option })),
    vote.options,
  );
  return { voteId: vote.id, ...result };
}

export interface MyCooperative {
  coopId: string;
  coopName: string;
  zoneCode: string;
  currency: string;
  memberStatus: string;
  shares: number;
  sharePercent: number | null;
  /** Open votes the member has not answered yet — the reason to open the page. */
  openVotes: number;
}

/** US-10 — the cooperatives this person is in. Empty is an answer, not a fault. */
export async function readMyCooperatives(
  userId: string,
  db: Db = prisma,
): Promise<MyCooperative[]> {
  const memberships = await db.coopMember.findMany({
    where: { userId },
    orderBy: { joinedAt: "asc" },
    include: {
      coop: { include: { zone: { select: { code: true, currency: true } } } },
    },
  });
  if (memberships.length === 0) return [];

  const coopIds = memberships.map((m) => m.coopId);
  const activeMembers = await db.coopMember.findMany({
    where: { coopId: { in: coopIds }, status: "ACTIVE" },
    select: { coopId: true, shares: true },
  });
  const totals = new Map<string, number>();
  for (const m of activeMembers) {
    totals.set(m.coopId, (totals.get(m.coopId) ?? 0) + Math.max(0, m.shares));
  }

  const now = new Date();
  return Promise.all(
    memberships.map(async (m) => ({
      coopId: m.coopId,
      coopName: m.coop.name,
      zoneCode: m.coop.zone.code,
      currency: m.coop.zone.currency,
      memberStatus: m.status,
      shares: m.shares,
      sharePercent: sharePercent(m.shares, totals.get(m.coopId) ?? 0),
      openVotes: await db.coopVote.count({
        where: {
          coopId: m.coopId,
          status: "OPEN",
          closesAt: { gt: now },
          ballots: { none: { memberId: m.id } },
        },
      }),
    })),
  );
}

export interface MemberVoteView {
  id: string;
  question: string;
  options: string[];
  status: string;
  closesAt: Date;
  closedAt: Date | null;
  /** The option this member chose, if they have. */
  myOption: string | null;
  /** US-21 — null while the vote is open: nobody sees the score early. */
  result: VoteOutcome | null;
}

/**
 * US-21 — the votes of one cooperative as a member sees them.
 *
 * While a vote is open there is no tally and no sight of anybody else's
 * ballot: the last member to vote must not be able to read the outcome off
 * the page before deciding.
 */
export async function readMemberVotes(
  coopId: string,
  userId: string,
  db: Db = prisma,
): Promise<MemberVoteView[]> {
  const member = await db.coopMember.findUnique({
    where: { coopId_userId: { coopId, userId } },
    select: { id: true },
  });

  const votes = await db.coopVote.findMany({
    where: { coopId },
    orderBy: [{ status: "asc" }, { closesAt: "desc" }],
    take: 50,
    include: member
      ? { ballots: { where: { memberId: member.id }, select: { option: true } } }
      : undefined,
  });

  return Promise.all(
    votes.map(async (vote) => ({
      id: vote.id,
      question: vote.question,
      options: vote.options,
      status: vote.status,
      closesAt: vote.closesAt,
      closedAt: vote.closedAt,
      myOption:
        "ballots" in vote && Array.isArray(vote.ballots) ? (vote.ballots[0]?.option ?? null) : null,
      result: vote.status === "CLOSED" ? await readVoteOutcome(vote.id, db) : null,
    })),
  );
}

/**
 * US-10 — "доход за период". An allocation belongs to the period of its
 * payout, not to the day it was processed: income for March is income for
 * March even if the board approved it in May.
 */
export async function readIncomeForPeriod(
  coopId: string,
  userId: string,
  from: Date,
  to: Date,
  db: Db = prisma,
): Promise<{ amount: number; payouts: number; currency: string } | null> {
  const member = await db.coopMember.findUnique({
    where: { coopId_userId: { coopId, userId } },
    include: { coop: { include: { zone: { select: { currency: true } } } } },
  });
  if (!member) return null;

  const allocations = await db.coopPayoutAllocation.findMany({
    where: {
      memberId: member.id,
      // Overlapping the window, so a payout spanning a month boundary counts
      // in both months rather than vanishing from one.
      payout: { periodStart: { lt: to }, periodEnd: { gt: from } },
    },
    select: { amount: true },
  });

  return {
    amount: roundMoney(allocations.reduce((sum, a) => sum + num(a.amount), 0)),
    payouts: allocations.length,
    currency: member.coop.zone.currency,
  };
}

// ─── Председатель: созыв собрания и паи (ТЗ §10, §21, O-7) ────────────────
//
// Правила не было вовсе: `openVote`, `closeVote` и `setMemberShares`
// существовали без охраны, потому что их не звал ни один экран — голосование
// заводили в базе руками. Как только у них появились методы `/v1`, понадобился
// ответ на «кто», и он здесь: владелец компании кооператива (§2 «кооператив —
// это юридическое лицо») и оператор платформы. Чужой кооператив и
// несуществующий отвечают одинаково, иначе по ответу можно было бы
// перечислять кооперативы.

export interface CoopChairView {
  coopId: string;
  coopName: string;
  companyId: string;
  companyName: string;
  currency: string;
}

export async function assertCoopChair(
  coopId: string,
  userId: string,
  db: Db = prisma,
): Promise<CoopChairView> {
  const coop = await db.cooperative.findUnique({
    where: { id: coopId },
    include: {
      company: { select: { id: true, legalName: true, ownerUserId: true } },
      zone: { select: { currency: true } },
    },
  });
  if (!coop) throw new Error("Cooperative not found");

  if (coop.company.ownerUserId !== userId) {
    const actor = await db.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (actor?.role !== "ADMIN") throw new Error("Cooperative not found");
  }

  return {
    coopId: coop.id,
    coopName: coop.name,
    companyId: coop.company.id,
    companyName: coop.company.legalName,
    currency: coop.zone.currency,
  };
}

/** §21 — показывать ли члену ссылку на страницу председателя. */
export async function isCoopChair(
  coopId: string,
  userId: string,
  db: Db = prisma,
): Promise<boolean> {
  try {
    await assertCoopChair(coopId, userId, db);
    return true;
  } catch {
    return false;
  }
}

export interface CoopBoardMember {
  memberId: string;
  userId: string;
  username: string;
  name: string | null;
  status: string;
  shares: number;
  sharePercent: number | null;
  kycVerifiedAt: Date | null;
  joinedAt: Date;
}

export interface CoopBoard extends CoopChairView {
  totalShares: number;
  members: CoopBoardMember[];
}

/** §21 — реестр паёв, каким его видит председатель. */
export async function readCoopBoard(
  coopId: string,
  userId: string,
  db: Db = prisma,
): Promise<CoopBoard> {
  const chair = await assertCoopChair(coopId, userId, db);
  const members = await db.coopMember.findMany({
    where: { coopId },
    orderBy: [{ shares: "desc" }, { joinedAt: "asc" }],
    include: { user: { select: { id: true, username: true, name: true } } },
  });

  // Доля считается от паёв активных членов — так же, как её считает выплата
  // §16.10. Иначе председатель видел бы одну долю, а в выплате вышла бы другая.
  const totalShares = members
    .filter((m) => m.status === "ACTIVE")
    .reduce((sum, m) => sum + m.shares, 0);

  return {
    ...chair,
    totalShares,
    members: members.map((m) => ({
      memberId: m.id,
      userId: m.user.id,
      username: m.user.username,
      name: m.user.name,
      status: m.status,
      shares: m.shares,
      sharePercent: m.status === "ACTIVE" ? sharePercent(m.shares, totalShares) : null,
      kycVerifiedAt: m.kycVerifiedAt,
      joinedAt: m.joinedAt,
    })),
  };
}

/**
 * §21 — председатель правит паи члена.
 *
 * `memberId` сверяется с кооперативом: без этого председателю кооператива A
 * хватило бы чужого `memberId`, чтобы переписать паи в кооперативе B.
 */
export async function updateMemberShares(
  input: { coopId: string; userId: string; memberId: string; shares: number },
  db: Db = prisma,
) {
  await assertCoopChair(input.coopId, input.userId, db);
  const member = await db.coopMember.findUnique({
    where: { id: input.memberId },
    select: { coopId: true },
  });
  if (!member || member.coopId !== input.coopId) throw new Error("Member not found");

  return setMemberShares(
    { memberId: input.memberId, shares: input.shares, actorUserId: input.userId },
    db,
  );
}

/** §21 — созыв собрания: вопрос, варианты и день, когда голосование закроется. */
export async function openMeeting(
  input: { coopId: string; userId: string; question: string; options: string[]; closesAt: Date },
  db: Db = prisma,
) {
  await assertCoopChair(input.coopId, input.userId, db);
  if (input.closesAt.getTime() <= Date.now()) {
    throw new Error("A vote must close in the future");
  }
  return openVote(
    {
      coopId: input.coopId,
      question: input.question,
      options: input.options,
      closesAt: input.closesAt,
      actorUserId: input.userId,
    },
    db,
  );
}

/** §21 — председатель закрывает голосование и публикует итог. */
export async function closeMeeting(
  input: { coopId: string; userId: string; voteId: string },
  db: Db = prisma,
): Promise<VoteOutcome> {
  await assertCoopChair(input.coopId, input.userId, db);
  const vote = await db.coopVote.findUnique({
    where: { id: input.voteId },
    select: { coopId: true, status: true },
  });
  if (!vote || vote.coopId !== input.coopId) throw new Error("Vote not found");
  if (vote.status === "CLOSED") throw new Error("Vote is already closed");

  return closeVote({ voteId: input.voteId, actorUserId: input.userId }, db);
}

export interface ChairMeetingView {
  id: string;
  question: string;
  options: string[];
  status: string;
  closesAt: Date;
  closedAt: Date | null;
  ballots: number;
  /** §21 — итог только у закрытого: открытое не показывает счёт никому. */
  result: VoteOutcome | null;
}

/** §21 — собрания кооператива, какими их видит председатель. */
export async function readChairMeetings(
  coopId: string,
  userId: string,
  db: Db = prisma,
): Promise<ChairMeetingView[]> {
  await assertCoopChair(coopId, userId, db);
  const votes = await db.coopVote.findMany({
    where: { coopId },
    orderBy: [{ status: "asc" }, { closesAt: "desc" }],
    take: 50,
    include: { _count: { select: { ballots: true } } },
  });

  return Promise.all(
    votes.map(async (vote) => ({
      id: vote.id,
      question: vote.question,
      options: vote.options,
      status: vote.status,
      closesAt: vote.closesAt,
      closedAt: vote.closedAt,
      ballots: vote._count.ballots,
      result: vote.status === "CLOSED" ? await readVoteOutcome(vote.id, db) : null,
    })),
  );
}
