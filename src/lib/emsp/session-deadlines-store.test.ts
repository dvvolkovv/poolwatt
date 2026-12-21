// Сроки сеанса в деле — с базой. На боевом боксе не прогоняется:
// `poolwatt_test` там в одном Postgres с боевой базой.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";

import { PRIMARY_HUB_ID } from "./hubs";
import { openSession } from "./session-store";
import { runStopCommands } from "./oicp/stop-commands";
import { databaseNow, runSessionDeadlines } from "./session-deadlines";

const HUB = PRIMARY_HUB_ID;
const PREFIX = "test_deadlines_";
const MINUTE = 60_000;
const HOUR = 3_600_000;

const OPEN = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

let userId = "";

async function cleanup() {
  await prisma.auditLog.deleteMany({ where: { actor: "system:roaming" } }).catch(() => {});
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB, cdrId: { startsWith: PREFIX } } });
  await prisma.roamingSession.deleteMany({
    where: { hubId: HUB, sessionId: { startsWith: PREFIX } },
  });
  await prisma.hubMessage.deleteMany({ where: { correlationId: { startsWith: PREFIX } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

/** Ответ хаба «команду принял». */
function acceptedAck(sessionId: string): Response {
  return new Response(JSON.stringify({ Result: true, SessionID: sessionId, StatusCode: { Code: "000" } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function session(args: {
  name: string;
  status: "STARTING" | "COMPLETED" | "STOPPING";
  ageMs: number;
  delayNoticeAt?: Date | null;
  hubEscalatedAt?: Date | null;
  stopCommandAt?: Date | null;
}) {
  const sessionId = `${PREFIX}${args.name}`;
  const { session: row } = await openSession(
    { hubId: HUB, sessionId, userId, evseId: "SK*ABC*E1001", holdAmount: 30 },
    OPEN,
  );
  const at = new Date(Date.now() - args.ageMs);
  return prisma.roamingSession.update({
    where: { id: row.id },
    data: {
      status: args.status,
      createdAt: at,
      endedAt: args.status === "COMPLETED" ? at : null,
      delayNoticeAt: args.delayNoticeAt ?? null,
      hubEscalatedAt: args.hubEscalatedAt ?? null,
      stopCommandAt: args.stopCommandAt ?? null,
    },
  });
}

function stored(name: string) {
  return prisma.roamingSession.findUniqueOrThrow({
    where: { hubId_sessionId: { hubId: HUB, sessionId: `${PREFIX}${name}` } },
  });
}

beforeEach(async () => {
  await cleanup();
  userId = (
    await prisma.user.create({
      data: {
        username: `${PREFIX}driver`,
        email: `${PREFIX}driver@test.local`,
        emailVerified: new Date(),
      },
    })
  ).id;
  for (const [key, value] of Object.entries(OPEN)) vi.stubEnv(key, value);
});

afterAll(cleanup);

describe("время прогона", () => {
  it("берётся у базы, а не у процесса", async () => {
    const before = await databaseNow();
    const report = await runSessionDeadlines(OPEN, { send: vi.fn() });
    const after = await databaseNow();

    expect(report.now.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(report.now.getTime()).toBeLessThanOrEqual(after.getTime());
  });
});

describe("60 секунд без ответа станции", () => {
  it("сеанс уходит в отказ с названной причиной", async () => {
    await session({ name: "stale", status: "STARTING", ageMs: 2 * MINUTE });

    const report = await runSessionDeadlines(OPEN, { send: vi.fn() });

    expect(report.cancelled).toEqual([`${PREFIX}stale`]);
    const row = await stored("stale");
    expect(row.status).toBe("FAILED");
    expect(row.closeReason).toMatch(/60 секунд/);
  });

  it("холд отпустить нечем, и в журнале это написано отдельным действием", async () => {
    const row = await session({ name: "stale", status: "STARTING", ageMs: 2 * MINUTE });
    await runSessionDeadlines(OPEN, { send: vi.fn() });

    const audit = await prisma.auditLog.findFirst({
      where: { entity: "RoamingSession", entityId: row.id },
      orderBy: { at: "desc" },
    });
    // Гейт эквайринга закрыт решением владельца, исполнителя нет — и ответ
    // «отпущено» был бы неправдой.
    expect(audit?.action).toBe("roaming.session.timeout.hold-not-released");
    expect(JSON.stringify(audit?.after)).toMatch(/ACQUIRING_/);
  });

  it("минута ещё не вышла — сеанс не трогают", async () => {
    await session({ name: "fresh", status: "STARTING", ageMs: 30_000 });

    const report = await runSessionDeadlines(OPEN, { send: vi.fn() });

    expect(report.cancelled).toEqual([]);
    expect((await stored("fresh")).status).toBe("STARTING");
  });
});

describe("24 и 48 часов без итоговой записи", () => {
  it("через сутки водителю уходит письмо, и ровно одно", async () => {
    await session({ name: "waiting", status: "COMPLETED", ageMs: 25 * HOUR });
    const send = vi.fn();

    const first = await runSessionDeadlines(OPEN, { send });
    expect(first.notified).toEqual([`${PREFIX}waiting`]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].subject).toMatch(/итог/i);
    expect((await stored("waiting")).delayNoticeAt).not.toBeNull();

    const second = await runSessionDeadlines(OPEN, { send });
    expect(second.notified).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("через двое суток — обращение к оператору, и холд остаётся", async () => {
    const row = await session({ name: "stuck", status: "COMPLETED", ageMs: 49 * HOUR });

    const report = await runSessionDeadlines(OPEN, { send: vi.fn() });

    expect(report.escalated).toEqual([`${PREFIX}stuck`]);
    const after = await stored("stuck");
    expect(after.hubEscalatedAt).not.toBeNull();
    // Сумма остаётся в холде: отдать чужую энергию даром хуже, чем подержать
    // деньги ещё сутки.
    expect(after.status).toBe("COMPLETED");
    expect(Number(after.holdAmount)).toBe(30);

    const audit = await prisma.auditLog.findFirst({
      where: { entity: "RoamingSession", entityId: row.id, action: "roaming.cdr.escalated" },
    });
    expect(audit).not.toBeNull();
  });

  it("обращение тоже делается один раз", async () => {
    await session({
      name: "stuck",
      status: "COMPLETED",
      ageMs: 49 * HOUR,
      delayNoticeAt: new Date(Date.now() - 20 * HOUR),
      hubEscalatedAt: new Date(Date.now() - HOUR),
    });

    const report = await runSessionDeadlines(OPEN, { send: vi.fn() });
    expect(report.notified).toEqual([]);
    expect(report.escalated).toEqual([]);
  });

  it("письма без подтверждённой почты не уходит, а отметка всё равно ставится", async () => {
    await prisma.user.update({ where: { id: userId }, data: { emailVerified: null } });
    await session({ name: "waiting", status: "COMPLETED", ageMs: 25 * HOUR });
    const send = vi.fn();

    const report = await runSessionDeadlines(OPEN, { send });

    expect(send).not.toHaveBeenCalled();
    expect(report.notified).toEqual([`${PREFIX}waiting`]);
    expect((await stored("waiting")).delayNoticeAt).not.toBeNull();
  });
});

describe("удержание исчерпано: команда остановки", () => {
  it("сеанс в останове получает команду хабу, и ровно одну", async () => {
    const row = await session({ name: "stopping", status: "STOPPING", ageMs: MINUTE });
    const fetchMock = vi.fn<typeof fetch>(async () => acceptedAck(`${PREFIX}stopping`));

    const first = await runStopCommands(OPEN, { fetch: fetchMock });

    expect(first.stopped).toEqual([`${PREFIX}stopping`]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("authorize-remote/stop");
    expect((await stored("stopping")).stopCommandAt).not.toBeNull();

    const audit = await prisma.auditLog.findFirst({
      where: { entity: "RoamingSession", entityId: row.id, action: "roaming.session.stop.commanded" },
    });
    expect(audit).not.toBeNull();

    // Повтор команды меняет мир: второй прогон её не шлёт.
    const second = await runStopCommands(OPEN, { fetch: fetchMock });
    expect(second.stopped).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("хаб молчит — отметка не ставится, следующая минута пробует снова", async () => {
    await session({ name: "stopping", status: "STOPPING", ageMs: MINUTE });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("соединение оборвалось"))
      .mockResolvedValue(acceptedAck(`${PREFIX}stopping`));

    const first = await runStopCommands(OPEN, { fetch: fetchMock });

    expect(first.stopped).toEqual([]);
    expect(first.failed[0]).toMatchObject({ action: "sendStop" });
    expect((await stored("stopping")).stopCommandAt).toBeNull();

    const second = await runStopCommands(OPEN, { fetch: fetchMock });
    expect(second.stopped).toEqual([`${PREFIX}stopping`]);
    expect((await stored("stopping")).stopCommandAt).not.toBeNull();
  });

  it("хаб отказал — отметки тоже нет: зарядка идёт и деньги растут", async () => {
    await session({ name: "stopping", status: "STOPPING", ageMs: MINUTE });
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ Result: false, StatusCode: { Code: "200" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const report = await runStopCommands(OPEN, { fetch: fetchMock });

    expect(report.stopped).toEqual([]);
    expect(report.failed[0]?.reason).toMatch(/станция недоступна/i);
    expect((await stored("stopping")).stopCommandAt).toBeNull();
  });
});

describe("чего прогон не делает", () => {
  it("при закрытом гейте не трогает ничего", async () => {
    await session({ name: "stale", status: "STARTING", ageMs: 2 * MINUTE });
    const send = vi.fn();

    const report = await runSessionDeadlines({ ...OPEN, HUB_ROAMING: "closed" }, { send });

    expect(report).toMatchObject({ cancelled: [], notified: [], escalated: [] });
    expect(send).not.toHaveBeenCalled();
    expect((await stored("stale")).status).toBe("STARTING");
  });

  it("один упавший сеанс не отменяет остальных", async () => {
    await session({ name: "a-waiting", status: "COMPLETED", ageMs: 25 * HOUR });
    await session({ name: "b-waiting", status: "COMPLETED", ageMs: 25 * HOUR });
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error("почтовая служба молчит"))
      .mockResolvedValue(undefined);

    const report = await runSessionDeadlines(OPEN, { send });

    expect(report.failed).toHaveLength(1);
    expect(report.notified).toHaveLength(1);
  });
});
