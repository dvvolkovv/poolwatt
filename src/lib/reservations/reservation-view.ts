// Бронь в том виде, в каком её отдаёт API §15.
//
// Отдельный файл, потому что бронь отдают три метода, а снаружи её читает не
// наша страница: Decimal превращается в число, время — в строку ISO, а
// кошелёк и прочее внутреннее наружу не идёт.

import type { Prisma, Reservation } from "@prisma/client";

export interface ReservationView {
  id: string;
  pointId: string;
  connectorId: string;
  status: string;
  eta: string;
  windowStart: string;
  windowEnd: string;
  feeFiat: number;
  guaranteeFiat: number;
  noShowPenaltyFiat: number;
  freeCancelMinutes: number;
  currency: string;
  extendCount: number;
  createdAt: string;
}

/** Поля, которых хватает виду: так его можно позвать и с `select`. */
type Row = Pick<
  Reservation,
  | "id"
  | "pointId"
  | "connectorId"
  | "status"
  | "eta"
  | "windowStart"
  | "windowEnd"
  | "freeCancelMinutes"
  | "currency"
  | "extendCount"
  | "createdAt"
> & {
  feeFiat: Prisma.Decimal;
  guaranteeFiat: Prisma.Decimal;
  noShowPenaltyFiat: Prisma.Decimal;
};

export function reservationView(row: Row): ReservationView {
  return {
    id: row.id,
    pointId: row.pointId,
    connectorId: row.connectorId,
    status: row.status,
    eta: row.eta.toISOString(),
    windowStart: row.windowStart.toISOString(),
    windowEnd: row.windowEnd.toISOString(),
    feeFiat: Number(row.feeFiat),
    guaranteeFiat: Number(row.guaranteeFiat),
    noShowPenaltyFiat: Number(row.noShowPenaltyFiat),
    freeCancelMinutes: row.freeCancelMinutes,
    currency: row.currency,
    extendCount: row.extendCount,
    createdAt: row.createdAt.toISOString(),
  };
}
