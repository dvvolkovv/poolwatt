// §10 GDPR — выгрузка своих данных (право на переносимость, ст. 20).
//
// Удалить аккаунт человек мог и раньше (`deleteAccountAction`), а унести свои
// данные — нет. Выгрузка собирается здесь, одним запросом, и отдаётся файлом
// JSON: машиночитаемый формат — это ровно то, что требует статья 20, и это же
// позволяет человеку открыть файл чем угодно.
//
// Чего в выгрузке нет: хеша пароля, секрета второго фактора, хешей кодов
// восстановления, публичных ключей устройств. Они не описывают человека, а
// охраняют его аккаунт, и в чужих руках это оружие, а не сведения о себе.

import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/exchange/audit";

export interface PersonalDataExport {
  about: {
    exportedAt: string;
    lawfulBasis: string;
    note: string;
  };
  account: {
    username: string;
    email: string | null;
    emailVerified: string | null;
    name: string | null;
    phone: string | null;
    role: string;
    preferredLocale: string;
    preferredCurrency: string;
    preferredTheme: string;
    birthDay: number | null;
    birthMonth: number | null;
    createdAt: string;
  };
  security: {
    hasPassword: boolean;
    twoFactor: string;
    linkedProviders: string[];
  };
  wallets: { zone: string; currency: string; kwhBalance: string; fiatBalance: string }[];
  alertRules: { kind: string; threshold: string; subject: string; active: boolean }[];
  orders: { side: string; type: string; amountKwh: string; limitPrice: string | null; status: string; createdAt: string }[];
  payments: { amountFiat: string; kwhFromBalance: string; kwhBought: string; status: string; createdAt: string }[];
  receipts: { number: string | null; totalFiat: string | null; issuedAt: string }[];
  reservations: { pointName: string | null; windowStart: string; windowEnd: string; status: string }[];
  tickets: { problemType: string; comment: string | null; status: string; createdAt: string; messages: { at: string; mine: boolean; body: string }[] }[];
  gifts: { campaign: string | null; amountKwh: string; expiresAt: string | null; status: string }[];
  coopMemberships: { cooperative: string; shares: number; status: string; joinedAt: string }[];
  favouriteChargers: string[];
}

const str = (value: unknown): string => String(value ?? "");

export async function exportPersonalData(userId: string): Promise<PersonalDataExport> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      email: true,
      emailVerified: true,
      name: true,
      phone: true,
      role: true,
      preferredLocale: true,
      preferredCurrency: true,
      preferredTheme: true,
      birthDay: true,
      birthMonth: true,
      createdAt: true,
      passwordHash: true,
      accounts: { select: { provider: true } },
      twoFactor: { select: { confirmedAt: true } },
    },
  });
  if (!user) throw new Error("no such person");

  const [wallets, rules, orders, payments, receipts, reservations, tickets, gifts, shares, favourites] =
    await Promise.all([
      prisma.wallet.findMany({
        where: { ownerUserId: userId },
        select: {
          currency: true,
          kwhBalance: true,
          fiatBalance: true,
          zone: { select: { code: true } },
        },
      }),
      prisma.alertRule.findMany({
        where: { userId },
        select: {
          kind: true,
          threshold: true,
          active: true,
          zone: { select: { code: true } },
          asset: { select: { name: true } },
        },
      }),
      prisma.order.findMany({
        where: { wallet: { ownerUserId: userId } },
        orderBy: { createdAt: "desc" },
        take: 1000,
        select: {
          side: true,
          type: true,
          amountKwh: true,
          limitPrice: true,
          status: true,
          createdAt: true,
        },
      }),
      prisma.payment.findMany({
        where: { wallet: { ownerUserId: userId } },
        orderBy: { createdAt: "desc" },
        take: 1000,
        select: {
          amountFiat: true,
          kwhFromBalance: true,
          kwhBought: true,
          status: true,
          createdAt: true,
        },
      }),
      prisma.receipt.findMany({
        where: {
          OR: [
            { payment: { wallet: { ownerUserId: userId } } },
            { reservation: { userId } },
          ],
        },
        orderBy: { issuedAt: "desc" },
        take: 1000,
        select: { number: true, totalFiat: true, issuedAt: true },
      }),
      prisma.reservation.findMany({
        where: { userId },
        orderBy: { windowStart: "desc" },
        take: 1000,
        select: {
          windowStart: true,
          windowEnd: true,
          status: true,
          connector: { select: { point: { select: { name: true } } } },
        },
      }),
      prisma.ticket.findMany({
        where: { reporterId: userId },
        orderBy: { createdAt: "desc" },
        take: 500,
        select: {
          problemType: true,
          comment: true,
          status: true,
          createdAt: true,
          messages: {
            orderBy: { createdAt: "asc" },
            select: { createdAt: true, authorId: true, body: true },
          },
        },
      }),
      prisma.promoGrant.findMany({
        where: { userId },
        orderBy: { issuedAt: "desc" },
        take: 1000,
        select: {
          amountKwh: true,
          expiresAt: true,
          status: true,
          campaign: { select: { name: true } },
        },
      }),
      prisma.coopMember.findMany({
        where: { userId },
        select: {
          shares: true,
          status: true,
          joinedAt: true,
          coop: { select: { name: true } },
        },
      }),
      prisma.chargerFavorite.findMany({
        where: { userId },
        orderBy: { addedAt: "asc" },
        select: { chargerId: true },
      }),
    ]);

  const data: PersonalDataExport = {
    about: {
      exportedAt: new Date().toISOString(),
      lawfulBasis: "GDPR art. 20 — right to data portability",
      note:
        "Everything Poolwatt holds about you, except what guards your account: " +
        "the password hash, the second-factor secret and the recovery codes are " +
        "deliberately left out.",
    },
    account: {
      username: user.username,
      email: user.email,
      emailVerified: user.emailVerified?.toISOString() ?? null,
      name: user.name,
      phone: user.phone,
      role: user.role,
      preferredLocale: user.preferredLocale,
      preferredCurrency: user.preferredCurrency,
      preferredTheme: user.preferredTheme,
      birthDay: user.birthDay,
      birthMonth: user.birthMonth,
      createdAt: user.createdAt.toISOString(),
    },
    security: {
      hasPassword: user.passwordHash != null,
      twoFactor: !user.twoFactor
        ? "off"
        : user.twoFactor.confirmedAt
          ? `on since ${user.twoFactor.confirmedAt.toISOString()}`
          : "enrolment started, not confirmed",
      linkedProviders: user.accounts.map((a) => a.provider),
    },
    wallets: wallets.map((w) => ({
      zone: w.zone.code,
      currency: w.currency,
      kwhBalance: str(w.kwhBalance),
      fiatBalance: str(w.fiatBalance),
    })),
    alertRules: rules.map((r) => ({
      kind: r.kind,
      threshold: str(r.threshold),
      subject: r.zone?.code ?? r.asset?.name ?? "—",
      active: r.active,
    })),
    orders: orders.map((o) => ({
      side: o.side,
      type: o.type,
      amountKwh: str(o.amountKwh),
      limitPrice: o.limitPrice == null ? null : str(o.limitPrice),
      status: o.status,
      createdAt: o.createdAt.toISOString(),
    })),
    payments: payments.map((p) => ({
      amountFiat: str(p.amountFiat),
      kwhFromBalance: str(p.kwhFromBalance),
      kwhBought: str(p.kwhBought),
      status: p.status,
      createdAt: p.createdAt.toISOString(),
    })),
    receipts: receipts.map((r) => ({
      number: r.number,
      totalFiat: r.totalFiat == null ? null : str(r.totalFiat),
      issuedAt: r.issuedAt.toISOString(),
    })),
    reservations: reservations.map((r) => ({
      pointName: r.connector?.point?.name ?? null,
      windowStart: r.windowStart.toISOString(),
      windowEnd: r.windowEnd.toISOString(),
      status: r.status,
    })),
    tickets: tickets.map((t) => ({
      problemType: t.problemType,
      comment: t.comment,
      status: t.status,
      createdAt: t.createdAt.toISOString(),
      messages: t.messages.map((m) => ({
        at: m.createdAt.toISOString(),
        mine: m.authorId === userId,
        body: m.body,
      })),
    })),
    gifts: gifts.map((g) => ({
      campaign: g.campaign?.name ?? null,
      amountKwh: str(g.amountKwh),
      expiresAt: g.expiresAt?.toISOString() ?? null,
      status: g.status,
    })),
    coopMemberships: shares.map((s) => ({
      cooperative: s.coop.name,
      shares: s.shares,
      status: s.status,
      joinedAt: s.joinedAt.toISOString(),
    })),
    favouriteChargers: favourites.map((f) => f.chargerId),
  };

  // Выгрузка — событие приватности: кто и когда забрал свои данные, видно.
  await writeAudit(prisma, {
    actor: userId,
    entity: "User",
    entityId: userId,
    action: "privacy.export",
  });

  return data;
}
