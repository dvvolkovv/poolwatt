#!/usr/bin/env tsx
// The grid worker — ТЗ §6 and §16.4 (automatic interval close), §16.11
// (daily reconciliation of the token registry).
//
// Standalone Node entrypoint, so it loads both .env files explicitly:
// `import "dotenv/config"` only picks up .env, and DATABASE_URL lives in
// .env.local (see CLAUDE.md "dotenv + .env.local").

import { config as loadDotenv } from "dotenv";

loadDotenv({ path: ".env" });
loadDotenv({ path: ".env.local", override: true });

import cron from "node-cron";
import { prisma } from "@/lib/prisma";
import { closeInterval } from "@/lib/exchange/interval-close-service";
import { dispatchZone, withdrawStaleOffers } from "@/lib/exchange/dispatch-service";
import { dispatchStorage } from "@/lib/storage/release-service";
import { closeLots, deliverLots } from "@/lib/storage/lot-service";
import { detectLinkLoss, notifyPendingAlerts } from "@/lib/exchange/asset-alerts";
import { evaluateRules, notifyPendingRuleEvents } from "@/lib/alerts/rule-service";
import { refreshExpectations } from "@/lib/weather/expectation-service";
import {
  notifyPendingWorkOrders,
  openWorkOrdersForAlerts,
} from "@/lib/work/work-order-service";
import {
  closeExpiredReservations,
  notifyClosedReservations,
  remindAboutClosingWindow,
} from "@/lib/reservations/reservation-service";
import { reconcileRegistry } from "@/lib/exchange/reconciliation-service";
import { purgeIdempotencyRecords } from "@/lib/exchange/idempotency";
import { expireStaleSessions } from "@/lib/exchange/charge-session";
import { expireUnpaidSessions, stallPlwtSessions } from "@/lib/plwt/hold-service";
import { escalateOverdueTickets, closeResolvedTickets } from "@/lib/work/ticket-sla";
import { notifyRecoveredTickets } from "@/lib/work/ticket-recovery";
import { notifyPendingRefunds } from "@/lib/work/refund-mail";
import { expireGrants, sweepPendingAwards } from "@/lib/marketing/campaign-engine";
import { issueBirthdayGifts } from "@/lib/marketing/birthday";
import { notifyPendingGrants } from "@/lib/marketing/gift-mail";
import { notifyPendingRestockRequests } from "@/lib/warehouse/restock-mail";
import { applyCurrentSpotToAllZones, refreshAllZoneSpots } from "@/lib/exchange/spot-service";
import { intervalStartFor } from "@/lib/exchange/zone-service";
import { startTelemetrySubscriber } from "./mqtt";
import { notifyPendingReceipts } from "@/lib/receipts/receipt-delivery";
import { purgeConnectorStatusLog } from "@/lib/points/connector-status";
import { purgeWebAuthnChallenges } from "@/lib/webauthn/device-keys";
import { errorBrief, purgeLoginEvents } from "@/lib/audit/login-events";
import { warmHotTiles } from "@/lib/points/tile-warmer";
import { expireSubscriptions } from "@/lib/analytics/subscription-service";
import { hubRoamingOpen } from "@/lib/exchange/gates";
import { PRIMARY_HUB_ID } from "@/lib/emsp/hubs";
import { pullCatalogue, pullPricing, pullStatuses } from "@/lib/emsp/oicp/sync";
import { runSessionDeadlines } from "@/lib/emsp/session-deadlines";
import { runStopCommands } from "@/lib/emsp/oicp/stop-commands";
import {
  freshnessLine,
  readStuckSessions,
  readSyncFreshness,
  staleSummary,
} from "@/lib/emsp/hub-sync-health";

function log(...args: unknown[]) {
  console.log(`[worker]`, ...args);
}

/**
 * Settle the intervals that have ended — ТЗ §16.4, §30, US-28.
 *
 * Three steps per zone, in this order:
 *
 * 1. Offer the market share of the interval that just ended (§30 sale rules).
 *    Energy is minted from readings that only arrive after the interval is
 *    over, so this is the first moment it can be sold at all.
 * 2. Take down the offers made one interval earlier that nobody took.
 * 3. Close that earlier interval: whatever is now free is routed to storage
 *    or the aggregator (§16.4).
 *
 * So an offer gets exactly one interval to find a buyer, and §16.4 catches
 * what it does not — the dispatcher delays routing by one interval, it never
 * cancels it. Each zone has its own interval length (§18).
 */
export async function runIntervalClose(now = new Date()): Promise<void> {
  const zones = await prisma.gridZone.findMany();
  for (const zone of zones) {
    const step = zone.intervalMinutes * 60 * 1000;
    const currentStart = intervalStartFor(now, zone.intervalMinutes);
    const endedStart = new Date(currentStart.getTime() - step);
    const earlierStart = new Date(endedStart.getTime() - step);

    try {
      const dispatched = await dispatchZone(zone.id, endedStart);
      if (dispatched.offeredKwh > 0) {
        log(
          `${zone.code} ${dispatched.intervalStart}: offered=${dispatched.offeredKwh} kWh from ${dispatched.offers.length} asset(s)`,
        );
      }
    } catch (err) {
      console.error(`[worker] dispatch failed for ${zone.code}:`, err);
    }

    try {
      // Этап 4 единого ТЗ: дорогой час — время отдать запас. Отдельным шагом
      // от продажи выработки: запас в хранилище лежит без привязки к
      // интервалу, и его судьба не зависит от того, что намайнил последний.
      const storage = await dispatchStorage(zone.id, endedStart);
      if (storage.releasedKwh > 0) {
        log(
          `${zone.code} ${storage.intervalStart}: released=${storage.releasedKwh} kWh from storage of ${storage.releases.length} asset(s)`,
        );
      }
    } catch (err) {
      console.error(`[worker] storage dispatch failed for ${zone.code}:`, err);
    }

    try {
      // Этап 4 единого ТЗ: лот хранилища — обещание на окно, и исполняется оно
      // долями, по интервалу за раз. Отдельным шагом от диспетчера: тот решает
      // «отдавать ли вообще», а здесь энергия уже обещана покупателю.
      const lots = await deliverLots(zone.id, endedStart);
      const movedKwh = lots.reduce((sum, row) => sum + row.amountKwh, 0);
      if (lots.length > 0) {
        log(
          `${zone.code} ${endedStart.toISOString()}: lots=${lots.length} delivered=${movedKwh} kWh`,
        );
      }
    } catch (err) {
      console.error(`[worker] lot delivery failed for ${zone.code}:`, err);
    }

    try {
      await withdrawStaleOffers(zone.id, earlierStart);
      const result = await closeInterval(zone.id, earlierStart);
      if (result.allocations > 0 || result.expiredOrders > 0) {
        log(
          `${zone.code} ${result.intervalStart}: expired=${result.expiredOrders} unsold=${result.unsoldKwh} stored=${result.storedKwh} routed=${result.routedKwh}`,
        );
      }
    } catch (err) {
      console.error(`[worker] interval close failed for ${zone.code}:`, err);
    }
  }
}

/**
 * §16.11 — the nightly check of the registry against the readings it was
 * issued from. Four checks, a recorded run, and mail to the operator on
 * drift; nothing is ever repaired here.
 */
export async function runReconciliation(): Promise<void> {
  const outcome = await reconcileRegistry({ scope: "daily" });
  const summary = outcome.checks
    .map((c) => `${c.name}=${c.drifts.length}/${c.checked}`)
    .join(" ");
  if (outcome.ok) {
    log(`reconciliation: no drift (${summary})`);
    return;
  }
  // Drift means a bug upstream, so it is reported loudly and never auto-fixed.
  console.error(
    `[worker] RECONCILIATION DRIFT: ${outcome.driftCount} finding(s) — ${summary}. ` +
      `See /admin/reconciliation (run ${outcome.runId}).`,
  );
}

/**
 * §6, §16.5 — pull the day-ahead curve for every zone on the feed. Silent
 * while ENTSOE_TOKEN is unset: zones then keep their manual reference.
 */
export async function runSpotRefresh(): Promise<void> {
  const results = await refreshAllZoneSpots();
  for (const { zone, result } of results) {
    if (result.status === "refreshed") {
      log(`spot ${zone}: stored=${result.stored} applied=${result.applied ?? "none"}`);
    } else if (result.status === "failed") {
      // Not fatal: the previous reference stands, the corridor keeps working.
      console.error(`[worker] spot ${zone} failed: ${result.error}`);
    }
  }
}

/** Move each zone onto the reference of the interval it is in. */
export async function runSpotApply(): Promise<void> {
  const moved = await applyCurrentSpotToAllZones();
  if (moved > 0) log(`spot: ${moved} zone(s) moved to the current interval`);
}

/**
 * §5 — «сравнение с … погодными данными».
 *
 * Прогноз забирается заранее и кладётся в `WeatherExpectation`: показание
 * проверяется в момент, когда оно пришло, и обращение по сети внутри приёма
 * телеметрии поставило бы её в зависимость от чужой доступности. Неудача
 * оставляет прежний прогноз — устаревшее ожидание лучше, чем никакого.
 */
export async function runWeatherRefresh(): Promise<void> {
  try {
    const written = await refreshExpectations();
    if (written > 0) log(`weather: ${written} interval expectation(s) stored`);
  } catch (err) {
    console.error("[worker] weather refresh failed:", err);
  }
}

/**
 * §30 / US-29 — "push и email в течение минуты после события".
 *
 * Runs every minute: it finds equipment that has gone quiet and tells people
 * about every alarm that still owes a notification, including ones raised a
 * moment ago by telemetry ingestion.
 */
/**
 * §27 — карта остаётся тёплой. Владелец 2026-12-02 попросил «чтобы он их
 * мониторил хотя бы один раз в минуту … или сделать так, чтобы он не
 * создавал лишний трафик»: мониторит сервер, по одному прямоугольнику за
 * минуту, и телефон водителя при этом молчит.
 */
export async function runTileWarm(): Promise<void> {
  try {
    const { warmed, stations } = await warmHotTiles();
    if (warmed) {
      log(
        `map: warmed ${warmed.south.toFixed(2)},${warmed.west.toFixed(2)} → ` +
          `${stations} station(s)`,
      );
    }
  } catch (err) {
    // Отказ зеркала Overpass — повод попробовать в следующую минуту.
    console.error("[worker] map tile warm failed:", err);
  }
}

export async function runAlertSweep(now = new Date()): Promise<void> {
  try {
    const raised = await detectLinkLoss(now);
    if (raised > 0) log(`alerts: ${raised} asset(s) went quiet`);
  } catch (err) {
    console.error("[worker] link-loss detection failed:", err);
  }
  try {
    const notified = await notifyPendingAlerts();
    if (notified > 0) log(`alerts: ${notified} notification(s) sent`);
  } catch (err) {
    console.error("[worker] alert notification failed:", err);
  }

  // §30 «Уведомления» — пороги, которые человек поставил сам: цена в зоне и
  // заряд накопителя. Переход через порог — такая же новость, как авария, и
  // живёт в том же проходе: раз в минуту, письмо должно уйти.
  try {
    const fired = await evaluateRules(now);
    if (fired > 0) log(`thresholds: ${fired} crossing(s)`);
  } catch (err) {
    console.error("[worker] threshold evaluation failed:", err);
  }
  try {
    const told = await notifyPendingRuleEvents();
    if (told > 0) log(`thresholds: ${told} notification(s) sent`);
  } catch (err) {
    console.error("[worker] threshold notification failed:", err);
  }

  // §48 / US-48 — an alarm becomes a work order, and the engineer hears about
  // it in the same minute.
  try {
    const opened = await openWorkOrdersForAlerts();
    if (opened > 0) log(`work orders: ${opened} opened from alarms`);
  } catch (err) {
    console.error("[worker] opening work orders failed:", err);
  }
  try {
    const told = await notifyPendingWorkOrders();
    if (told > 0) log(`work orders: ${told} notification(s) sent`);
  } catch (err) {
    console.error("[worker] work order notification failed:", err);
  }

  // §46 / US-45 — "чек формируется в течение минуты после зарядки": the
  // inline attempt happens in the payment path, and this is what makes the
  // minute hold when that attempt failed.
  try {
    const sent = await notifyPendingReceipts();
    if (sent > 0) log(`receipts: ${sent} delivered`);
  } catch (err) {
    console.error("[worker] receipt delivery failed:", err);
  }

  // §45 / US-41 — "начисление в течение минуты после завершения зарядки".
  // The inline attempt runs in the payment path; this is what makes the
  // minute hold when it failed, and what tells the driver about the gift.
  try {
    const looked = await sweepPendingAwards();
    if (looked.length > 0) log(`campaigns: ${looked.length} charge(s) evaluated`);
  } catch (err) {
    console.error("[worker] campaign award sweep failed:", err);
  }
  try {
    const told = await notifyPendingGrants();
    if (told > 0) log(`campaigns: ${told} gift notification(s) sent`);
  } catch (err) {
    console.error("[worker] gift notification failed:", err);
  }

  // §35 / US-33 — a booking whose window has closed with nobody there.
  try {
    const closed = await closeExpiredReservations(now);
    if (closed > 0) log(`reservations: ${closed} closed as no-show`);
  } catch (err) {
    console.error("[worker] closing reservations failed:", err);
  }
  try {
    const told = await notifyClosedReservations();
    if (told > 0) log(`reservations: ${told} notification(s) sent`);
  } catch (err) {
    console.error("[worker] reservation notification failed:", err);
  }

  // §49 / US-50 — a store below its minimum raised a request; tell whoever
  // keeps it. The request itself was written in the same transaction as the
  // movement that caused it, so nothing here can lose one.
  try {
    const told = await notifyPendingRestockRequests();
    if (told > 0) log(`stock: ${told} restock notification(s) sent`);
  } catch (err) {
    console.error("[worker] restock notification failed:", err);
  }

  // §32.4 / US-31 — ten minutes before the window closes, offer to extend.
  try {
    const told = await remindAboutClosingWindow();
    if (told > 0) log(`reservations: ${told} closing reminder(s) sent`);
  } catch (err) {
    console.error("[worker] closing reminder failed:", err);
  }

  // §22.9 / US-20 — a session the equipment never reported holds a connector
  // and the driver's money. The same minute window the bookings use.
  try {
    const swept = await expireStaleSessions(now);
    if (swept > 0) log(`charging: ${swept} session(s) expired with nothing delivered`);
  } catch (err) {
    console.error("[worker] expiring charge sessions failed:", err);
  }

  // Поручение 2026-12-15, раздел 4 — сеанс PLWT тоже не вечен. Две причины
  // закрыть его без участия оракула: за десять минут никто не оплатил (денег
  // не двигалось вовсе) и пятнадцать минут нет показаний. Удержание в сети от
  // этого не трогается: его закрывает оракул, а после срока — сама сеть.
  try {
    const expired = await expireUnpaidSessions(now);
    if (expired > 0) log(`plwt: ${expired} session(s) nobody paid for`);
  } catch (err) {
    console.error("[worker] expiring PLWT sessions failed:", err);
  }
  try {
    const stalled = await stallPlwtSessions(now);
    if (stalled > 0) log(`plwt: ${stalled} session(s) stopped with no meter reports`);
  } catch (err) {
    console.error("[worker] stopping stalled PLWT sessions failed:", err);
  }

  // §48 "SLA по приоритету; эскалация" — a ticket nobody answered inside the
  // agreed time is raised one step and the network hears about it, once.
  try {
    const raised = await escalateOverdueTickets(now);
    if (raised > 0) log(`support: ${raised} ticket(s) escalated past their response time`);
  } catch (err) {
    console.error("[worker] escalating tickets failed:", err);
  }

  // §51 "после ремонта клиент получает уведомление, что станция снова
  // работает".
  try {
    const told = await notifyRecoveredTickets(now);
    if (told > 0) log(`support: ${told} reporter(s) told the station works again`);
  } catch (err) {
    console.error("[worker] recovery notices failed:", err);
  }

  // §51 «Ошибочное списание — возврат после проверки поддержкой»: о самом
  // возврате водителю говорит письмо, экран заявки говорит то же.
  try {
    const told = await notifyPendingRefunds(now);
    if (told > 0) log(`support: ${told} refund notification(s) sent`);
  } catch (err) {
    console.error("[worker] refund notification failed:", err);
  }

  // A resolved ticket nobody argued with closes by itself; an argument
  // reopens it, which is why this waits a week.
  try {
    const closed = await closeResolvedTickets(now);
    if (closed > 0) log(`support: ${closed} resolved ticket(s) closed`);
  } catch (err) {
    console.error("[worker] closing resolved tickets failed:", err);
  }
}

/**
 * §43 — "Сгорает по истечении срока; сгоревший объём возвращается в бюджет
 * кампании партнёра." Hourly is enough: a grant's life is counted in days,
 * and an hour of grace costs the partner nothing.
 */
export async function runGrantExpiry(): Promise<void> {
  const expired = await expireGrants();
  if (expired.length > 0) log(`campaigns: ${expired.length} gift(s) expired`);
}

/**
 * §42 "день рождения клиента" — once a day, early, so the gift is waiting
 * when the person wakes up. Running it twice gives nothing twice: the key of
 * the gift is the year (`birthday.ts`).
 */
export async function runBirthdayGifts(): Promise<void> {
  const granted = await issueBirthdayGifts();
  if (granted.length > 0) log(`campaigns: ${granted.length} birthday gift(s) issued`);
}

/** §15 — the replay log is a log, not a financial record: 30 days is plenty. */
export async function runIdempotencyPurge(): Promise<void> {
  const removed = await purgeIdempotencyRecords();
  if (removed > 0) log(`idempotency: purged ${removed} expired record(s)`);
}

// §27 — журнал занятости нужен карточке на семь дней; держим тридцать.
export async function runConnectorLogPurge(): Promise<void> {
  const removed = await purgeConnectorStatusLog();
  if (removed > 0) log(`connector status log: purged ${removed} row(s)`);
}

// §25 — просроченный вызов WebAuthn не нужен никому.
export async function runWebAuthnChallengePurge(): Promise<void> {
  const removed = await purgeWebAuthnChallenges();
  if (removed > 0) log(`webauthn: purged ${removed} expired challenge(s)`);
}

// ред. 7 §1 — журнал входов держится 180 дней. Это единственное удаление из
// журналов на всём сайте: ни админка, ни /api, ни /v1 строк журнала не правят
// и не удаляют. `AuditLog` и `AdminAuditLog` не убираются вовсе — там след
// денег и прав, и срок им назначает владелец.
//
// Уборка — пачками по времени базы (ревью 7b, Б11), и её сбой не роняет ни
// воркер, ни соседние уборки: в лог — только имя и код ошибки.
export async function runLoginEventPurge(): Promise<void> {
  try {
    const removed = await purgeLoginEvents();
    if (removed > 0) log(`login events: purged ${removed} row(s) older than 180 days`);
  } catch (error) {
    const { name, code } = errorBrief(error);
    log(`login events: purge failed (${name}${code ? ` ${code}` : ""})`);
  }
}

// Этап 4 единого ТЗ — закрытие окон лотов хранилищ. Доступ к деньгам это не
// открывает и не закрывает: поставка идёт по интервалам, а здесь только
// возвращается остаток резерва за непоставленное и лот перестаёт висеть
// проданным. Поэтому раз в час, а не каждую минуту.
export async function runLotClose(): Promise<void> {
  try {
    const { settled, expired } = await closeLots();
    if (settled > 0 || expired > 0) {
      log(`lots: ${settled} settled, ${expired} expired`);
    }
  } catch (err) {
    console.error("[worker] lot close failed:", err);
  }
}

// Этап 5 «в» — срок подписки на аналитику. Доступ закрывается не этой уборкой:
// `activeSubscription` сверяет срок на каждом обращении, иначе час до уборки был
// бы часом бесплатного доступа. Здесь только проставляется `EXPIRED`, чтобы
// очередь оператора не показывала просроченную подписку действующей.
export async function runAnalyticsExpiry(): Promise<void> {
  const closed = await expireSubscriptions();
  if (closed > 0) log(`analytics: ${closed} subscription(s) expired`);
}


// ---------------------------------------------------------------------------
// Шлюз eMSP, этап 1 — задачи 1.1.9 и 1.1.10. До 20 декабря воркер шлюз не
// трогал вовсе: три выгрузки каталога были написаны и покрыты тестами, но
// звать их было некому, а `dueActions` отвечал, что пора делать, и никто не
// спрашивал.
//
// **Закрытый гейт — тихий пропуск.** Расписание, которое каждые пять минут
// ломится в закрытый гейт, за год оставит в журнале десятки тысяч отказов и ни
// одной станции. При закрытом гейте разговора с хабом нет вовсе, значит нечему
// и падать.

/** Суточная выгрузка: сначала станции, потом цены. */
export async function runRoamingCatalogueSync(): Promise<void> {
  if (!hubRoamingOpen()) return;

  try {
    const result = await pullCatalogue({ hubId: PRIMARY_HUB_ID });
    const upserted = result.parties.reduce((sum, p) => sum + p.locations, 0);
    log(
      `roaming catalogue: ${result.records} record(s), ${(result.bodyBytes / 1024 / 1024).toFixed(1)} MiB streamed, ` +
        `${result.parties.length} CPO, ${upserted} upserted, ` +
        `${result.swept.locations} gone, ${result.skippedTotal} skipped`,
    );
  } catch (err) {
    console.error("[worker] roaming catalogue pull failed:", err);
  }

  // Своим try: упавшая выгрузка станций не отменяет цен, и наоборот. Порядок
  // всё же важен — привязать разъём к тарифу, которого в каталоге нет, значит
  // обещать расчёт, которого не будет.
  try {
    const pricing = await pullPricing({ hubId: PRIMARY_HUB_ID });
    log(
      `roaming pricing: ${pricing.tariffs} tariff(s), ${pricing.connectors} connector(s), ` +
        `${pricing.rejected.length} rejected`,
    );
  } catch (err) {
    console.error("[worker] roaming pricing pull failed:", err);
  }

  await logRoamingFreshness();
}

/** Доступность точек — выгрузка ТЗ «каждые 5 минут». */
export async function runRoamingStatusSync(): Promise<void> {
  if (!hubRoamingOpen()) return;

  try {
    const result = await pullStatuses({ hubId: PRIMARY_HUB_ID });
    if (result.applied > 0 || result.unknownTotal > 0) {
      log(
        `roaming statuses: ${result.applied} applied, ` +
          `${result.unknownTotal} unknown EVSE(s)`,
      );
    }
  } catch (err) {
    console.error("[worker] roaming status pull failed:", err);
  }
}

/** Сроки сеанса: 60 секунд, 24 и 48 часов. Время берёт у базы, не у процесса. */
export async function runRoamingDeadlines(): Promise<void> {
  try {
    const report = await runSessionDeadlines();
    if (
      report.cancelled.length > 0 ||
      report.notified.length > 0 ||
      report.escalated.length > 0 ||
      report.failed.length > 0
    ) {
      log(
        `roaming deadlines: ${report.cancelled.length} cancelled, ` +
          `${report.notified.length} notified, ${report.escalated.length} escalated, ` +
          `${report.failed.length} failed`,
      );
      for (const failure of report.failed) {
        log(`roaming deadlines: ${failure.sessionId} ${failure.action} — ${failure.reason}`);
      }
    }
  } catch (err) {
    console.error("[worker] roaming deadlines failed:", err);
  }
}

/**
 * Команда остановки сеансам, у которых исчерпано удержание (порог 100 % ТЗ).
 * Решение принял приёмник уведомлений, а исходящий вызов делается отсюда: в
 * ответе хабу чужой узел может молчать тридцать секунд.
 */
export async function runRoamingStopCommands(): Promise<void> {
  try {
    const report = await runStopCommands();
    if (report.stopped.length > 0 || report.failed.length > 0) {
      log(`roaming stop commands: ${report.stopped.length} sent, ${report.failed.length} failed`);
      for (const failure of report.failed) {
        log(`roaming stop commands: ${failure.sessionId} — ${failure.reason}`);
      }
    }
  } catch (err) {
    console.error("[worker] roaming stop commands failed:", err);
  }
}

/**
 * Возраст последней удачной выгрузки и сеансы без итога — обе величины раздела
 * «Мониторинг» документа архитектуры. Источник правды один: журнал обмена.
 */
async function logRoamingFreshness(): Promise<void> {
  try {
    const now = new Date();
    const rows = await readSyncFreshness(PRIMARY_HUB_ID, now);
    const summary = staleSummary(rows);
    const stuck = await readStuckSessions(PRIMARY_HUB_ID, now);
    log(
      `roaming freshness${summary.ok ? "" : " (ПРОСРОЧЕНО)"}: ${freshnessLine(rows)}; ` +
        `сеансов без итога >24ч ${stuck.overDay}, >48ч ${stuck.overTwoDays}`,
    );
  } catch (err) {
    console.error("[worker] roaming freshness read failed:", err);
  }
}

async function main() {
  log(`starting. cwd=${process.cwd()}`);

  // Every 5 minutes: the shortest zone interval is 15 min, so this closes an
  // interval within 5 minutes of its end — inside the §17 budget of "до токена
  // 5 минут после конца интервала".
  cron.schedule("*/5 * * * *", () => {
    void runIntervalClose();
    void runSpotApply();
  });

  // §30 / US-29 — an alarm has to reach the engineer within a minute.
  cron.schedule("* * * * *", () => {
    void runAlertSweep();
    void runTileWarm();
    // Этап 1, 1.1.10 — порог ТЗ в 60 секунд мельче минуты не бывает.
    void runRoamingDeadlines();
    // Этап 1 — остановка на 100 % удержания. О стоимости мы узнаём только из
    // очередного уведомления хаба, а они приходят раз в несколько минут:
    // минута воркера на этом фоне не видна.
    void runRoamingStopCommands();
  });

  // Этап 1, 1.1.9 — доступность чужих точек: выгрузка ТЗ «каждые 5 минут».
  cron.schedule("*/5 * * * *", () => {
    void runRoamingStatusSync();
  });

  // Этап 1, 1.1.9 — полная суточная выгрузка станций и цен, в 03:50: после
  // сверки реестра и уборок, чтобы ночные прогоны не толкались.
  cron.schedule("50 3 * * *", () => {
    void runRoamingCatalogueSync();
  });

  // §6, §16.5 — the day-ahead curve is published once a day, but a retry an
  // hour later is what makes a missed publication harmless.
  cron.schedule("10 * * * *", () => {
    void runSpotRefresh();
  });

  // §5 — the weather expectation every reading is checked against. Fetched
  // ahead of time: ingestion must not wait on somebody else's uptime.
  cron.schedule("25 * * * *", () => {
    void runWeatherRefresh();
  });

  // §43 — gifts burn on their own schedule, checked every hour.
  cron.schedule("20 * * * *", () => {
    void runGrantExpiry();
  });

  // Этап 5 «в» — просроченные подписки на аналитику, тоже раз в час.
  cron.schedule("35 * * * *", () => {
    void runAnalyticsExpiry();
  });

  // Этап 4 — окна лотов хранилищ закрываются раз в час.
  cron.schedule("40 * * * *", () => {
    void runLotClose();
  });

  // §42 — the birthday pass, at 06:05 local time.
  cron.schedule("5 6 * * *", () => {
    void runBirthdayGifts();
  });

  // Daily registry reconciliation (§16.11), at 03:15 local time.
  cron.schedule("15 3 * * *", () => {
    void runReconciliation();
  });

  // Daily purge of the idempotency replay log (§15), at 03:40.
  cron.schedule("40 3 * * *", () => {
    // Каждая уборка — сама по себе: упавшая не отменяет следующих (Б11).
    void (async () => {
      for (const purge of [runIdempotencyPurge, runConnectorLogPurge, runWebAuthnChallengePurge, runLoginEventPurge]) {
        try {
          await purge();
        } catch (error) {
          const { name, code } = errorBrief(error);
          log(`purge ${purge.name} failed (${name}${code ? ` ${code}` : ""})`);
        }
      }
    })();
  });

  // §4 / US-03 — MQTT intake, when a broker is configured.
  startTelemetrySubscriber();

  // Run once at boot so a restart does not leave a stale interval open.
  await runIntervalClose();
  await runSpotRefresh();
  log(
    "schedules registered: interval close + spot apply */5 min, alerts, work orders, receipts + reservations + campaign gifts + charge sessions + roaming deadlines + roaming stop commands every min, roaming statuses */5 min, spot refresh :10, gift expiry :20, analytics expiry :35, lot close :40, birthday gifts 06:05, reconciliation 03:15, idempotency + connector log + webauthn challenge purge 03:40, roaming catalogue + pricing 03:50",
  );
}

main().catch((err) => {
  console.error("[worker] FATAL:", err);
  process.exit(1);
});
