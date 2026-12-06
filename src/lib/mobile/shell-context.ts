// Everything the mobile shell needs to draw itself, in one round-trip: the
// §20 badge, the two capability flags the hub reads, and the balances the
// main screen shows big (§22.2).

import {
  BuildRequestStatus,
  CoopMemberStatus,
  ReservationStatus,
  TicketStatus,
  WorkOrderStatus,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isPlatformOperator } from "@/lib/admin/access";
import { roundKwh } from "@/lib/exchange/precision";
import { readUserStatus, type UserStatus } from "@/lib/exchange/user-status";
import { readWallets, type WalletView } from "@/lib/exchange/wallet-service";
import { unreadTotal } from "@/lib/work/chat-service";

/** Бронь, которая ещё впереди. */
const AHEAD = [ReservationStatus.CREATED, ReservationStatus.ACTIVE];
/** Открытая заявка в поддержку. */
const OPEN_TICKETS = [TicketStatus.OPEN, TicketStatus.IN_PROGRESS];
/** Заявка на строительство в работе. */
const LIVE_BUILD = [BuildRequestStatus.OPEN, BuildRequestStatus.MATCHED];
/** Наряд, который ещё мой. */
const MY_ORDERS_DONE = [
  WorkOrderStatus.DONE,
  WorkOrderStatus.VERIFIED,
  WorkOrderStatus.CANCELLED,
];

/**
 * Цифры, которые печатают плитки телефона. Те же условия, что у плиток
 * кабинета (`src/lib/cabinet/context.ts`): цифра на плитке обязана совпасть с
 * тем, что человек увидит, открыв её.
 */
export interface ShellCounts {
  bookings: number;
  favorites: number;
  tickets: number;
  gifts: number;
  buildRequests: number;
  coopShares: number;
  workOrders: number;
  unreadChat: number;
}

export interface ShellContext {
  /** Always true: the context is only read for a signed-in account. */
  signedIn: boolean;
  status: UserStatus;
  hasAsset: boolean;
  isCoopMember: boolean;
  /** §47 — сотрудник сети: хаб показывает ему наряды (US-48, US-49). */
  isStaff: boolean;
  /**
   * §9 — оператор платформы. Роль читается из базы, а не из куки входа: она
   * попадает в токен один раз, при входе, и человек, которому роль выдали
   * позже, не увидел бы панель до следующего входа.
   */
  isOperator: boolean;
  wallets: WalletView[];
  counts: ShellCounts;
  /** Every zone added up: the figure §22.2 shows big. */
  totalKwh: number;
  /** The wallet with the most kWh — whose zone and currency the screen names. */
  primary: WalletView | null;
}

export async function readShellContext(userId: string): Promise<ShellContext> {
  const now = new Date();
  const [
    status,
    operator,
    asset,
    member,
    staff,
    wallets,
    bookings,
    favorites,
    tickets,
    gifts,
    buildRequests,
    workOrders,
  ] = await Promise.all([
    readUserStatus(userId),
    isPlatformOperator(userId),
    prisma.asset.findFirst({
      where: { company: { ownerUserId: userId } },
      select: { id: true },
    }),
    prisma.coopMember.findFirst({
      where: { userId, status: CoopMemberStatus.ACTIVE, shares: { gt: 0 } },
      select: { shares: true },
    }),
    prisma.employee.findFirst({
      where: { userId, role: { permissions: { has: "workorders.read" } } },
      select: { id: true },
    }),
    readWallets(userId),
    prisma.reservation.count({
      where: { userId, status: { in: AHEAD }, windowEnd: { gte: now } },
    }),
    prisma.chargerFavorite.count({ where: { userId } }),
    prisma.ticket.count({
      where: { reporterId: userId, status: { in: OPEN_TICKETS } },
    }),
    prisma.promoGrant.count({
      where: {
        userId,
        status: "ACTIVE",
        expiresAt: { gt: now },
        campaign: { status: { in: ["ACTIVE", "PAUSED", "EXHAUSTED"] } },
      },
    }),
    prisma.buildRequest.count({
      where: { userId, status: { in: LIVE_BUILD } },
    }),
    prisma.workOrder.count({
      where: { assignee: { userId }, status: { notIn: MY_ORDERS_DONE } },
    }),
  ]);

  // Непрочитанное в чате команды §48 считается только сотруднику: запрос
  // обходит его комнаты, и всем остальным он вернул бы ноль за ту же цену.
  const unreadChat = staff ? await unreadTotal(userId) : 0;

  const totalKwh = roundKwh(wallets.reduce((sum, w) => sum + w.kwhBalance, 0));
  const primary =
    wallets.slice().sort((a, b) => b.kwhBalance - a.kwhBalance)[0] ?? null;

  return {
    signedIn: true,
    status,
    hasAsset: Boolean(asset),
    isCoopMember: Boolean(member),
    isStaff: Boolean(staff),
    isOperator: operator,
    wallets,
    counts: {
      bookings,
      favorites,
      tickets,
      gifts,
      buildRequests,
      coopShares: member?.shares ?? 0,
      workOrders,
      unreadChat,
    },
    totalKwh,
    primary,
  };
}
