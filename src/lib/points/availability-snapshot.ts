// Занятость пунктов — короткий ответ для опроса раз в минуту (ТЗ §27, §29.7).
//
// Зачем отдельно от `/api/chargers`: в один прямоугольник влезает до трёхсот
// станций, и перекачивать их все раз в минуту ради того, что у одной
// освободился разъём, — не то, что делают на мобильной сети. Здесь только
// то, что меняется: сколько разъёмов свободно и когда оборудование последний
// раз выходило на связь.
//
// Ответ снабжается ETag: не изменилось — `304` и ноль байт полезной
// нагрузки. Именно это владелец 2026-12-02 назвал «сделать так, чтобы он не
// создавал лишний трафик».

import { createHash } from "node:crypto";
import { ConnectorStatus, PointStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export interface PointAvailability {
  /** Лучшее из разъёмов: есть свободный — пункт свободен. */
  availability: string;
  free: number;
  total: number;
  lastSeenAt: string | null;
}

/** Порядок «лучшего» состояния пункта. Тот же, что рисует мини-карточка. */
const ORDER = ["FREE", "BOOKED", "BUSY", "OUT_OF_SERVICE", "UNKNOWN"];

export function rollUp(statuses: string[]): string {
  const seen = new Set(statuses);
  return ORDER.find((s) => seen.has(s)) ?? "UNKNOWN";
}

/** Сколько идентификаторов принимаем за раз: больше одного экрана не нужно. */
export const MAX_IDS = 300;

/** Идентификаторы из адреса: пустые, повторы и излишек отбрасываются. */
export function parseIds(raw: string | null): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_IDS) break;
  }
  return out;
}

/**
 * Отпечаток ответа. Считается от самого ответа, а не от времени: ровно это
 * позволяет вернуть `304`, пока занятость не поменялась.
 */
export function availabilityEtag(rows: Record<string, PointAvailability>): string {
  const canonical = Object.keys(rows)
    .sort()
    .map((id) => {
      const r = rows[id];
      return `${id}:${r.availability}:${r.free}/${r.total}:${r.lastSeenAt ?? ""}`;
    })
    .join("|");
  return `"${createHash("sha1").update(canonical).digest("base64url").slice(0, 22)}"`;
}

export async function readAvailability(
  ids: string[],
): Promise<Record<string, PointAvailability>> {
  if (ids.length === 0) return {};

  const points = await prisma.acceptancePoint.findMany({
    // Непубликованный пункт о себе не рассказывает даже столько.
    where: { id: { in: ids }, status: PointStatus.PUBLISHED },
    select: {
      id: true,
      lastSeenAt: true,
      connectors: { select: { status: true, quantity: true } },
    },
  });

  const out: Record<string, PointAvailability> = {};
  for (const p of points) {
    out[p.id] = {
      availability: rollUp(p.connectors.map((c) => c.status as string)),
      free: p.connectors
        .filter((c) => c.status === ConnectorStatus.FREE)
        .reduce((n, c) => n + c.quantity, 0),
      total: p.connectors.reduce((n, c) => n + c.quantity, 0),
      lastSeenAt: p.lastSeenAt ? p.lastSeenAt.toISOString() : null,
    };
  }
  return out;
}
