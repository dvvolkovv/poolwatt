"use client";

// Экран 6 единого ТЗ — ход зарядки на чужой станции: таймер, кВт·ч, стоимость
// и доля удержания.
//
// Обновляется опросом раз в 15 секунд — тем самым «запасным вариантом» из ТЗ.
// Канала §15 здесь пока нет нарочно: о чужом сеансе нам рассказывает хаб, а не
// наша станция, и публиковать в шину нечего, пока хаб не подключён. Когда
// уведомления хаба пойдут, канал добавится рядом с опросом, а не вместо него:
// опрос — единственное, что работает, когда сокет не открылся.
//
// Полоса удержания красная после 80 % — это та самая граница, на которой ТЗ
// требует пуш; пока пуши не настроены, граница хотя бы видна глазами.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { stopRoamingSession, type RoamingFailure } from "@/app/[locale]/app/roaming/actions";
import type { SessionView } from "@/lib/emsp/session-view";

const POLL_MS = 15_000;

export type RoamingLiveLabels = {
  delivered: string;
  kwh: string;
  elapsed: string;
  cost: string;
  holdUsed: string;
  holdWarning: string;
  stop: string;
  waitingStart: string;
  waitingCdr: string;
  updatedAgo: string;
  failures: Partial<Record<RoamingFailure, string>>;
  failureFallback: string;
};

function clock(seconds: number | null): string {
  if (seconds === null) return "—";
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function RoamingLive({
  id,
  initial,
  currency,
  labels,
}: {
  id: string;
  initial: SessionView;
  currency: string;
  labels: RoamingLiveLabels;
}) {
  const router = useRouter();
  const [view, setView] = useState<SessionView>(initial);
  const [error, setError] = useState<RoamingFailure | null>(null);

  useEffect(() => {
    if (!view.live) return;
    const poll = async () => {
      try {
        const res = await fetch(`/api/v1/charging/sessions/${id}`);
        if (!res.ok) return;
        const body = (await res.json()) as { session: SessionView };
        setView(body.session);
        // Сеанс кончился — страницу пересобирает сервер: там чек и итог.
        if (!body.session.live) router.refresh();
      } catch {
        // Молчание сети экран не ломает: последняя цифра остаётся на месте, а
        // её возраст написан рядом.
      }
    };
    const timer = setInterval(poll, POLL_MS);
    return () => clearInterval(timer);
  }, [id, view.live, router]);

  async function stop() {
    setError(null);
    const out = await stopRoamingSession(id);
    if (out.ok) router.refresh();
    else setError(out.code);
  }

  return (
    <div className="mt-4">
      <p className="text-[12px] uppercase tracking-[0.16em] text-muted">{labels.delivered}</p>
      <p className="num text-[44px] leading-none tracking-[-0.02em]">
        {view.energyKwh.toFixed(2)} <span className="text-[20px] text-muted">{labels.kwh}</span>
      </p>

      <dl className="mt-4 space-y-1.5 text-[14px]">
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{labels.elapsed}</dt>
          <dd className="num">{clock(view.durationSec)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{labels.cost}</dt>
          <dd className="num">
            {view.runningCost === null ? "—" : `${view.runningCost.toFixed(2)} ${currency}`}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{labels.holdUsed}</dt>
          <dd className="num">{view.holdUsedPercent === null ? "—" : `${view.holdUsedPercent}%`}</dd>
        </div>
      </dl>

      {view.holdUsedPercent !== null && (
        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-card-alt">
          <div
            className={`h-full ${view.holdWarning ? "bg-red-400" : "bg-accent"}`}
            style={{ width: `${view.holdUsedPercent}%` }}
          />
        </div>
      )}
      {view.holdWarning && (
        <p className="mt-1.5 text-[12px] leading-snug text-muted">{labels.holdWarning}</p>
      )}

      {view.status === "STARTING" && (
        <p className="mt-4 text-[13px] leading-snug text-muted">{labels.waitingStart}</p>
      )}
      {view.awaitingCdr && (
        <p className="mt-4 text-[13px] leading-snug text-muted">{labels.waitingCdr}</p>
      )}

      {view.freshness.stale && (
        <p className="mt-2 text-[12px] text-muted" data-testid="roaming-live-stale">
          {view.freshness.ageMinutes === null
            ? "—"
            : labels.updatedAgo.replace("{minutes}", String(view.freshness.ageMinutes))}
        </p>
      )}

      {view.live && (
        <button
          type="button"
          onClick={() => void stop()}
          className="mt-5 w-full rounded-xl border border-hairline px-4 py-3 text-[15px]"
          data-testid="roaming-stop"
        >
          {labels.stop}
        </button>
      )}

      {error && (
        <p className="mt-3 text-[13px] leading-snug text-muted" data-testid="roaming-stop-error">
          {labels.failures[error] ?? labels.failureFallback}
        </p>
      )}
    </div>
  );
}
