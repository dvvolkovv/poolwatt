// Команда остановки сеансам, у которых исчерпано удержание — порог 100 % ТЗ.
//
// Решение остановить принимает приёмник уведомлений: он переводит сеанс в
// STOPPING, как только деньги водителя дошли до удержания. Исходящий вызов из
// ответа хабу не делается — хаб ждёт нашего ответа, а чужой узел может молчать
// тридцать секунд, — поэтому команду шлёт прогон воркера.
//
// Почему этот прогон живёт в адаптере, а не рядом со сроками сеанса: ядро шлюза
// знает про протокол ровно один раз (`driver-filters.ts` → словарь разъёмов),
// и так обещает документ архитектуры. Решение «кому слать» — чистое
// (`pendingActions` в `session-deadlines.ts`); здесь только протокол.

import { writeAudit } from "@/lib/exchange/audit";
import { hubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import { pendingActions } from "../session-deadlines";
import type { RoamingSessionState } from "../session-state";

import { postToHub } from "./client";
import { buildRemoteStop, readAcknowledgement } from "./commands";
import { providerIdOf } from "./endpoints";
import type { OicpAcknowledgement } from "./types";

type Env = Record<string, string | undefined>;

export type StopCommandReport = {
  /** Кому ушла команда — по сеансу на строку, не больше одной на сеанс. */
  stopped: string[];
  failed: { sessionId: string; reason: string }[];
};

export async function runStopCommands(
  env: Env = process.env,
  deps: { fetch?: typeof fetch } = {},
): Promise<StopCommandReport> {
  const report: StopCommandReport = { stopped: [], failed: [] };
  if (!hubRoamingOpen(env)) return report;

  const rows = await prisma.roamingSession.findMany({
    where: { status: "STOPPING", stopCommandAt: null },
    select: {
      id: true,
      hubId: true,
      sessionId: true,
      status: true,
      evseId: true,
      createdAt: true,
      updatedAt: true,
      endedAt: true,
      delayNoticeAt: true,
      hubEscalatedAt: true,
      stopCommandAt: true,
      cdr: { select: { id: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  const now = new Date();
  for (const row of rows) {
    // Решение — у ядра, и спрашивается оно по той же строке: итог, пришедший
    // между запросом и отправкой, останавливать уже нечего.
    const actions = pendingActions(
      {
        id: row.id,
        sessionId: row.sessionId,
        status: row.status as RoamingSessionState,
        createdAt: row.createdAt,
        endedAt: row.endedAt,
        updatedAt: row.updatedAt,
        delayNoticeAt: row.delayNoticeAt,
        hubEscalatedAt: row.hubEscalatedAt,
        stopCommandAt: row.stopCommandAt,
        hasCdr: row.cdr !== null,
      },
      now,
    );
    if (!actions.includes("sendStop")) continue;

    try {
      await commandStop(
        { hubId: row.hubId, rowId: row.id, sessionId: row.sessionId, evseId: row.evseId },
        env,
        deps,
      );
      report.stopped.push(row.sessionId);
    } catch (error) {
      // Один сеанс не отменяет остальных: следующая минута попробует снова.
      report.failed.push({
        sessionId: row.sessionId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return report;
}

/**
 * Отметка `stopCommandAt` ставится **только после согласия хаба**. Хаб молчит
 * или отказывает — отметки нет, и следующая минута попробует снова: зарядка в
 * это время идёт, а деньги водителя растут. Транспорт команду не повторяет ни
 * разу (`NEVER_RETRY`), поэтому повтор здесь — решение прогона, а не сети, и
 * виден он строкой в журнале обмена.
 */
async function commandStop(
  input: { hubId: string; rowId: string; sessionId: string; evseId: string },
  env: Env,
  deps: { fetch?: typeof fetch },
): Promise<void> {
  const response = await postToHub(
    {
      hubId: input.hubId,
      module: "Commands",
      endpoint: "authorizeRemoteStop",
      action: "authorizeRemoteStop",
      correlationId: input.sessionId,
      body: buildRemoteStop({
        providerId: providerIdOf(env),
        evseId: input.evseId,
        sessionId: input.sessionId,
      }),
    },
    env,
    { fetch: deps.fetch },
  );

  const ack = readAcknowledgement((response.body ?? {}) as OicpAcknowledgement);
  if (!ack.accepted) {
    throw new Error(`хаб не принял команду остановки: ${ack.reason}`);
  }

  await prisma.$transaction(async (tx) => {
    await tx.roamingSession.update({
      where: { id: input.rowId },
      data: { stopCommandAt: new Date() },
    });
    await writeAudit(tx, {
      actor: "system:roaming",
      entity: "RoamingSession",
      entityId: input.rowId,
      action: "roaming.session.stop.commanded",
      after: {
        sessionId: input.sessionId,
        evseId: input.evseId,
        reason: "удержание исчерпано",
        hubCode: ack.code,
      },
    });
  });
}
