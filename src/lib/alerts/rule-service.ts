// §30 «Уведомления» — пороги, которые человек ставит сам.
//
// Из пяти строк §30 три уже закрыты аварийными сигналами (`AssetAlert`,
// US-29), «выработка ниже прогноза» ждёт источника погоды, а «выплата
// зачислена» — входа денег. Здесь две оставшиеся: цена в зоне выше или ниже
// порога и накопитель, заряженный или разряженный до порога.
//
// Срабатывание — это переход, а не состояние: цена, которая держится выше
// порога шесть часов, — одна новость, а не триста шестьдесят писем. Поэтому у
// правила есть `firing`, и письмо уходит на переходе; вернулось значение —
// правило перевзводится. То же решение, что у `AssetAlert` с мигающей связью.

import { AlertRuleKind, type AlertRule, Prisma, ReadingKind } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { writeAudit } from "@/lib/exchange/audit";

export class AlertRuleError extends Error {}

/** Каждое правило — это письма. Двадцать порогов уже больше, чем читают. */
export const MAX_RULES_PER_USER = 20;

const BASE = process.env.NEXTAUTH_URL ?? "https://poolwatt.com";

const isPriceKind = (kind: AlertRuleKind) =>
  kind === AlertRuleKind.PRICE_ABOVE || kind === AlertRuleKind.PRICE_BELOW;

const isSocKind = (kind: AlertRuleKind) =>
  kind === AlertRuleKind.SOC_ABOVE || kind === AlertRuleKind.SOC_BELOW;

export interface NewRule {
  kind: AlertRuleKind | keyof typeof AlertRuleKind;
  zoneId?: string;
  assetId?: string;
  threshold: number;
}

export async function createRule(userId: string, input: NewRule): Promise<AlertRule> {
  const kind = input.kind as AlertRuleKind;
  if (!Object.values(AlertRuleKind).includes(kind)) {
    throw new AlertRuleError("unknown rule kind");
  }
  if (!Number.isFinite(input.threshold)) throw new AlertRuleError("threshold is not a number");

  const mine = await prisma.alertRule.count({ where: { userId } });
  if (mine >= MAX_RULES_PER_USER) {
    throw new AlertRuleError(`at most ${MAX_RULES_PER_USER} thresholds per person`);
  }

  if (isPriceKind(kind)) {
    if (!input.zoneId) throw new AlertRuleError("a price threshold needs a zone");
    if (input.threshold <= 0) throw new AlertRuleError("a price threshold must be above zero");
    const zone = await prisma.gridZone.count({ where: { id: input.zoneId } });
    if (zone === 0) throw new AlertRuleError("no such zone");
    return prisma.alertRule.create({
      data: {
        userId,
        kind,
        zoneId: input.zoneId,
        threshold: new Prisma.Decimal(input.threshold.toFixed(4)),
      },
    });
  }

  if (!input.assetId) throw new AlertRuleError("that threshold needs an asset");
  if (input.threshold < 0 || input.threshold > 100) {
    throw new AlertRuleError("that threshold is a percentage");
  }
  // Порог по объекту — только его владельцу: чужой накопитель не его дело.
  const asset = await prisma.asset.findUnique({
    where: { id: input.assetId },
    select: {
      kind: true,
      storageKwh: true,
      latitude: true,
      longitude: true,
      company: { select: { ownerUserId: true } },
    },
  });
  if (!asset || asset.company.ownerUserId !== userId) {
    throw new AlertRuleError("that asset is not yours");
  }
  if (isSocKind(kind) && (asset.storageKwh == null || Number(asset.storageKwh) <= 0)) {
    throw new AlertRuleError("that asset stores nothing, so it has no state of charge");
  }
  // §30 «выработка ниже прогноза» живёт только там, где прогноз вообще бывает
  // (§5: солнце с координатами) — иначе порог молчал бы навсегда.
  if (kind === AlertRuleKind.GENERATION_BELOW_FORECAST) {
    const sunny = asset.kind === "SOLAR" || asset.kind === "MIXED";
    if (!sunny || asset.latitude == null || asset.longitude == null) {
      throw new AlertRuleError("no weather expectation exists for that asset");
    }
    if (input.threshold <= 0) {
      throw new AlertRuleError("a shortfall threshold must be above zero");
    }
  }
  return prisma.alertRule.create({
    data: {
      userId,
      kind,
      assetId: input.assetId,
      threshold: new Prisma.Decimal(input.threshold.toFixed(4)),
    },
  });
}

export async function listRules(userId: string) {
  return prisma.alertRule.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    include: {
      zone: { select: { code: true, currency: true } },
      asset: { select: { name: true } },
      events: { orderBy: { occurredAt: "desc" }, take: 1 },
    },
  });
}

export async function deleteRule(userId: string, ruleId: string): Promise<void> {
  const { count } = await prisma.alertRule.deleteMany({ where: { id: ruleId, userId } });
  if (count === 0) throw new AlertRuleError("no such threshold of yours");
}

export async function setRuleActive(
  userId: string,
  ruleId: string,
  active: boolean,
): Promise<void> {
  const { count } = await prisma.alertRule.updateMany({
    where: { id: ruleId, userId },
    // Выключенное правило перевзводится: включат — скажет на первом же
    // переходе, а не промолчит, потому что «уже срабатывало».
    data: { active, firing: active ? undefined : false },
  });
  if (count === 0) throw new AlertRuleError("no such threshold of yours");
}

/** Текущее значение, с которым сравнивается порог, или null, если его нет. */
async function currentValue(rule: {
  kind: AlertRuleKind;
  assetId: string | null;
  zone: { spotPrice: Prisma.Decimal | null } | null;
  asset: { storedKwh: Prisma.Decimal; storageKwh: Prisma.Decimal | null } | null;
}): Promise<number | null> {
  if (isPriceKind(rule.kind)) {
    const price = rule.zone?.spotPrice;
    return price == null ? null : Number(price);
  }
  if (isSocKind(rule.kind)) {
    const asset = rule.asset;
    if (!asset?.storageKwh || Number(asset.storageKwh) <= 0) return null;
    return (Number(asset.storedKwh) / Number(asset.storageKwh)) * 100;
  }
  // §30 «выработка ниже прогноза на X %»: сравнивается последний закрытый
  // интервал, у которого есть и показание, и погодное ожидание (§5). Значение
  // правила — насколько процентов недобрали.
  if (!rule.assetId) return null;
  const expectation = await prisma.weatherExpectation.findFirst({
    where: { assetId: rule.assetId, expectedKwh: { gt: 0 } },
    orderBy: { intervalStart: "desc" },
    select: { intervalStart: true, expectedKwh: true },
  });
  if (!expectation) return null;
  const reading = await prisma.meterReading.findUnique({
    where: {
      // Недобор считается по выработке: потребление дома с прогнозом солнца
      // сравнивать не о чем.
      assetId_kind_intervalStart: {
        assetId: rule.assetId,
        kind: ReadingKind.GENERATION,
        intervalStart: expectation.intervalStart,
      },
    },
    select: { energyKwh: true },
  });
  if (!reading) return null;
  const expected = Number(expectation.expectedKwh);
  const actual = Number(reading.energyKwh);
  return Math.max(0, ((expected - actual) / expected) * 100);
}

const crossed = (kind: AlertRuleKind, value: number, threshold: number) =>
  kind === AlertRuleKind.PRICE_ABOVE ||
  kind === AlertRuleKind.SOC_ABOVE ||
  kind === AlertRuleKind.GENERATION_BELOW_FORECAST
    ? value >= threshold
    : value <= threshold;

/**
 * Пройти по всем включённым правилам и записать переходы. Возвращает число
 * сработавших — тех, что только что перешли порог.
 */
export async function evaluateRules(now = new Date()): Promise<number> {
  const rules = await prisma.alertRule.findMany({
    where: { active: true },
    include: {
      zone: { select: { spotPrice: true } },
      asset: { select: { storedKwh: true, storageKwh: true } },
    },
  });

  let fired = 0;
  for (const rule of rules) {
    const value = await currentValue(rule);
    if (value == null) continue;
    const hit = crossed(rule.kind, value, Number(rule.threshold));

    if (hit && !rule.firing) {
      await prisma.$transaction(async (tx) => {
        await tx.alertRule.update({ where: { id: rule.id }, data: { firing: true } });
        await tx.alertRuleEvent.create({
          data: {
            ruleId: rule.id,
            value: new Prisma.Decimal(value.toFixed(4)),
            occurredAt: now,
          },
        });
        await writeAudit(tx, {
          actor: "system",
          entity: "AlertRule",
          entityId: rule.id,
          action: "alert.rule.fired",
          after: { kind: rule.kind, value: Number(value.toFixed(4)), threshold: Number(rule.threshold) },
        });
      });
      fired += 1;
      continue;
    }
    // Значение вернулось — правило снова на взводе.
    if (!hit && rule.firing) {
      await prisma.alertRule.update({ where: { id: rule.id }, data: { firing: false } });
    }
  }
  return fired;
}

export interface NotifyOptions {
  sendTo?: (to: string, subject: string, html: string) => Promise<void>;
}

function describe(kind: AlertRuleKind): string {
  switch (kind) {
    case AlertRuleKind.PRICE_ABOVE:
      return "Zone price above your threshold";
    case AlertRuleKind.PRICE_BELOW:
      return "Zone price below your threshold";
    case AlertRuleKind.SOC_ABOVE:
      return "Storage charged to your threshold";
    case AlertRuleKind.SOC_BELOW:
      return "Storage discharged to your threshold";
    case AlertRuleKind.GENERATION_BELOW_FORECAST:
      return "Generation below the weather forecast";
  }
}

/**
 * Разослать письма по переходам, которые их ещё должны.
 *
 * `notifiedAt` ставится только после отправки, поэтому сбой почты повторяется
 * следующим проходом воркера, а не теряется. Человеку без подтверждённой
 * почты писать некуда — событие остаётся должным и дождётся адреса.
 */
export async function notifyPendingRuleEvents(options: NotifyOptions = {}): Promise<number> {
  const send =
    options.sendTo ?? ((to: string, subject: string, html: string) => sendEmail({ to, subject, html }));

  const pending = await prisma.alertRuleEvent.findMany({
    where: { notifiedAt: null },
    orderBy: { occurredAt: "asc" },
    take: 200,
    include: {
      rule: {
        include: {
          user: { select: { email: true, emailVerified: true, preferredLocale: true } },
          zone: { select: { code: true, currency: true } },
          asset: { select: { id: true, name: true, companyId: true } },
        },
      },
    },
  });

  let sent = 0;
  for (const event of pending) {
    const rule = event.rule;
    const to = rule.user.email;
    if (!to || !rule.user.emailVerified) continue;

    const what = describe(rule.kind);
    const value = isPriceKind(rule.kind)
      ? `${Number(event.value).toFixed(4)} ${rule.zone?.currency ?? "EUR"}/kWh (zone ${rule.zone?.code ?? "—"})`
      : rule.kind === AlertRuleKind.GENERATION_BELOW_FORECAST
        ? `${Number(event.value).toFixed(1)} % below the forecast (${rule.asset?.name ?? "—"})`
        : `${Number(event.value).toFixed(1)} % (${rule.asset?.name ?? "—"})`;
    const threshold = isPriceKind(rule.kind)
      ? `${Number(rule.threshold).toFixed(4)}`
      : `${Number(rule.threshold).toFixed(0)} %`;
    const url = rule.asset
      ? `${BASE}/en/me/listing/${rule.asset.companyId}/assets/${rule.asset.id}`
      : `${BASE}/en/exchange`;

    try {
      await send(
        to,
        `[Poolwatt] ${what}`,
        `<p><b>${what}</b></p><p>Now: ${value}. Your threshold: ${threshold}.</p>` +
          `<p>Seen at ${event.occurredAt.toISOString()}.</p>` +
          `<p><a href="${url}">Open Poolwatt</a></p>`,
      );
      await prisma.alertRuleEvent.update({
        where: { id: event.id },
        data: { notifiedAt: new Date() },
      });
      sent += 1;
    } catch {
      // Письмо остаётся должным: следующий проход воркера попробует снова.
    }
  }
  return sent;
}
