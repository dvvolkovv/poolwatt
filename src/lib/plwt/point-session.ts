// Живая сессия PLWT пункта — то, что терминал станции показывает после
// перезагрузки страницы. Поручение 2026-12-15, раздел 6; находка живой пробы
// 19.12: владелец ушёл со страницы, вернулся — и остановить зарядку было нечем,
// потому что сессия жила только в памяти браузера.
//
// Читает только страница пункта, уже прошедшая `maySeePoint`; здесь права не
// спрашиваются, поэтому и звать это больше неоткуда. Отдаёт ровно то, что
// терминал получает от `createPlwtSessionAction` и из канала, — ни поля сверх.

import { listSessions, type PlwtSessionView } from "./hold-service";
import { plwtQr } from "./session-ref";

/** Сессии, у которых ещё есть что показывать и что останавливать. */
export const LIVE_STATUSES = ["AWAITING_HOLD", "ACTIVE", "FINISHING"] as const;

/** Состояние терминала — поле в поле `SessionState` в `plwt-terminal.tsx`. */
export interface TerminalSession {
  id: string;
  code: string;
  status: string;
  simulated: boolean;
  requestedKwh: string;
  plannedKwh: string;
  deliveredKwh: string;
  payExpiresAt: string;
  payer: string | null;
  heldUnits: string;
  capturedUnits: string;
  refundedUnits: string;
}

export function terminalSession(v: PlwtSessionView): TerminalSession {
  return {
    id: v.id,
    code: v.code,
    status: v.status,
    simulated: v.simulated,
    requestedKwh: v.requestedKwh,
    plannedKwh: v.plannedKwh,
    deliveredKwh: v.deliveredKwh,
    payExpiresAt: v.payExpiresAt,
    // Адрес плательщика в подставленную сервером сессию не отдаём (ревью Trientes 19.12): ключ остаётся —
    // вид совпадает с SessionState, — а значение всегда null; терминал, создавший сессию, видит его из create.
    payer: null,
    heldUnits: v.heldUnits,
    capturedUnits: v.capturedUnits,
    refundedUnits: v.refundedUnits,
  };
}

/**
 * Самая свежая по `createdAt` живая сессия пункта или `null`.
 *
 * Ожидание оплаты с истёкшим окном не в счёт, даже если уборщик воркера ещё
 * не перевёл его в EXPIRED_UNPAID: по такому QR уже не заплатить, и
 * заслонять собой идущую зарядку того же пункта оно не должно.
 */
export async function livePointSession(
  pointId: string,
  now: Date = new Date(),
): Promise<PlwtSessionView | null> {
  const sessions = await listSessions({ statuses: [...LIVE_STATUSES], pointId, limit: 20 });
  return (
    sessions.find(
      (s) =>
        s.status !== "AWAITING_HOLD" || new Date(s.payExpiresAt).getTime() > now.getTime(),
    ) ?? null
  );
}

/** QR кошелька — один на создание и на перезагрузку. */
export function terminalQr(code: string, requestedKwh: string): string {
  return plwtQr({
    station: process.env.PLWT_STATION_ADDRESS ?? "",
    code,
    kwh: Number(requestedKwh),
  });
}

/** Пропсы терминала, которые подставляет сервер: сессия и, пока ждём оплату, QR. */
export async function terminalInitial(
  pointId: string,
  now: Date = new Date(),
): Promise<{ initialSession?: TerminalSession; initialQr?: string }> {
  const live = await livePointSession(pointId, now);
  if (!live) return {};
  const initialSession = terminalSession(live);
  if (live.status !== "AWAITING_HOLD") return { initialSession };
  return { initialSession, initialQr: terminalQr(live.code, live.requestedKwh) };
}
