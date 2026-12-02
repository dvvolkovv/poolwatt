"use client";

// Занятость пунктов, которая сама себя обновляет — ТЗ §27, §29.7.
//
// Владелец 2026-12-02: «чтобы он её мониторил, так сказать. Хотя бы один раз
// в минуту … Или сделать так, чтобы он не создавал лишний трафик».
//
// Правила, которые держит этот хук:
//   * раз в минуту, не чаще: занятость разъёма — не цена на бирже;
//   * спрашивает только занятость, а не всю выдачу карты: в прямоугольник
//     влезает до трёхсот станций, и качать их заново ради одной цифры нельзя;
//   * `If-None-Match`: не поменялось — `304` и ноль байт;
//   * экран не виден — опрос останавливается совсем. Карта в кармане не
//     должна жечь ни батарею, ни мегабайты;
//   * вернулись на экран — спрашиваем сразу, не дожидаясь минуты: человек
//     смотрит именно сейчас.

import { useEffect, useRef, useState } from "react";

export interface PointAvailability {
  availability: string;
  free: number;
  total: number;
  lastSeenAt: string | null;
}

export const POLL_MS = 60_000;

export function useAvailability(ids: string[]): Record<string, PointAvailability> {
  const [rows, setRows] = useState<Record<string, PointAvailability>>({});
  const etag = useRef<string | null>(null);
  // Ключ запроса, а не массив: иначе эффект перезапускался бы на каждую
  // новую ссылку с тем же содержимым.
  const key = ids.join(",");

  useEffect(() => {
    if (!key) {
      setRows({});
      return;
    }
    // Список сменился — прежний отпечаток к нему не относится.
    etag.current = null;

    let stopped = false;
    const ac = new AbortController();

    async function poll() {
      if (stopped || document.hidden) return;
      try {
        const res = await fetch(
          `/api/v1/points/availability?ids=${encodeURIComponent(key)}`,
          {
            signal: ac.signal,
            headers: etag.current ? { "If-None-Match": etag.current } : undefined,
          },
        );
        if (res.status === 304) return;
        if (!res.ok) return;
        etag.current = res.headers.get("etag");
        const body = (await res.json()) as {
          points: Record<string, PointAvailability>;
        };
        if (!stopped) setRows(body.points ?? {});
      } catch {
        // Отказ сети не ломает экран: в списке останутся прежние цифры, а
        // зарядка всё равно начинается по QR.
      }
    }

    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      stopped = true;
      ac.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key]);

  return rows;
}
