"use client";

// §22.9, US-20 «ход зарядки». Крупная цифра выданных кВт·ч, под ней мощность,
// время и стоимость по текущему водопаду.
//
// Цифра двигается событиями канала `wallet.{user}` — того же, что держит
// баланс (§15). Отдельный канал ради тех же данных означал бы второй билет.

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useChannel, type ChannelEvent } from "@/hooks/use-channel";
import { stopCharge } from "@/app/[locale]/app/charge/actions";

export type LiveSession = {
  id: string;
  status: string;
  pointId: string;
  pointName: string;
  pointAddress: string;
  connectorType: string;
  connectorPowerKw: number;
  plannedKwh: number;
  deliveredKwh: number;
  currency: string;
  startedAt: string | null;
  paymentId: string | null;
};

export type ChargeLiveLabels = {
  live: string;
  delivered: string;
  power: string;
  elapsed: string;
  cost: string;
  waiting: string;
  stop: string;
  stopHint: string;
  /** «до лимита» и «лимит» — подписи полосы до согласованного объёма. */
  untilLimit: string;
  limit: string;
  report: string;
  done: string;
};

function elapsed(from: string | null, now: number): string {
  if (!from) return "—";
  const seconds = Math.max(0, Math.floor((now - new Date(from).getTime()) / 1000));
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export function ChargeLive({
  locale,
  initial,
  initialPowerKw,
  pricePerKwh,
  channel,
  labels,
}: {
  locale: string;
  initial: LiveSession;
  initialPowerKw: number | null;
  /** Цена кВт·ч этого сеанса из согласованного расчёта — для «стоимости». */
  pricePerKwh: number;
  channel: string;
  labels: ChargeLiveLabels;
}) {
  const router = useRouter();
  const [session, setSession] = useState(initial);
  const [powerKw, setPowerKw] = useState(initialPowerKw);
  const [now, setNow] = useState(() => Date.now());
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useChannel(channel, (event: ChannelEvent) => {
    if (event.type !== "charge.tick" && event.type !== "charge.completed") return;
    const next = event.data.session as LiveSession | undefined;
    if (!next || next.id !== session.id) return;
    setSession(next);
    if (typeof event.data.powerKw === "number") setPowerKw(event.data.powerKw);
    // Сеанс закончился не нами — на экране должен появиться чек.
    if (event.type === "charge.completed") router.refresh();
  });

  function finish() {
    startTransition(async () => {
      await stopCharge(session.id);
      router.refresh();
    });
  }

  // Макет, принятый владельцем 2026-12-06, экран 3: одна цифра на экран.
  // Карточка сеанса голубая — это живое, — под ней полоса до лимита, и две
  // плитки действий вместо кнопки с подчёркнутой ссылкой под ней.
  const limitKwh = session.plannedKwh;
  const share =
    limitKwh > 0
      ? Math.min(1, Math.max(0, session.deliveredKwh / limitKwh))
      : 0;
  const leftKwh = Math.max(0, limitKwh - session.deliveredKwh);

  return (
    <div data-testid="charge-live">
      <section
        className="mt-1.5 rounded-[22px] border border-blue/25 bg-card px-4 py-4 text-center"
        data-testid="charge-live-card"
      >
        <div className="text-[10px] uppercase tracking-[0.18em] text-blue">
          {labels.live} · {session.pointName}
          {session.connectorType ? ` · ${session.connectorType}` : ""}
        </div>
        <div className="num mt-2 text-[46px] leading-[1.05] tracking-[-0.02em]">
          <span data-testid="charge-delivered">
            {session.deliveredKwh.toFixed(3)}
          </span>
          <span className="ml-1.5 text-[15px] text-muted">kWh</span>
        </div>
        <div className="mt-2 text-[12px] text-muted">
          <span className="num">{powerKw == null ? "—" : powerKw}</span> kW ·{" "}
          {elapsed(session.startedAt, now)} · {labels.untilLimit}{" "}
          <span className="num">{leftKwh.toFixed(3)}</span> kWh
        </div>

        {/* Полоса до согласованного лимита: он — то, на что водитель
            согласился в расчёте §16.6, а не возможности станции. */}
        <div className="mt-3.5 h-2 overflow-hidden rounded-[5px] bg-card-alt">
          <span
            className="block h-full bg-gradient-to-r from-blue to-green"
            style={{ width: `${(share * 100).toFixed(1)}%` }}
          />
        </div>
        <div className="mt-1.5 flex justify-between text-[11px] text-muted">
          <span>
            {labels.limit} <span className="num">{limitKwh.toFixed(3)}</span> kWh
          </span>
          <span className="num">{(share * 100).toFixed(0)} %</span>
        </div>

        {session.deliveredKwh === 0 && (
          <p className="mt-3 text-[13px] text-muted" data-testid="charge-waiting">
            {labels.waiting}
          </p>
        )}
      </section>

      <section className="mt-3 grid grid-cols-3 gap-2.5">
        <Tile label={labels.power} value={powerKw == null ? "—" : `${powerKw} kW`} />
        <Tile label={labels.elapsed} value={elapsed(session.startedAt, now)} />
        <Tile
          label={labels.cost}
          value={`${(session.deliveredKwh * pricePerKwh).toFixed(2)} ${session.currency}`}
        />
      </section>

      {session.pointAddress && (
        <p className="mt-3 px-0.5 text-center text-[12.5px] text-muted">
          {session.pointAddress}
        </p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={finish}
          disabled={pending}
          data-testid="charge-stop"
          className="flex min-h-[86px] min-w-0 flex-col items-center justify-center
                     gap-1.5 rounded-2xl border border-down/40 bg-card px-3 py-3
                     text-center disabled:opacity-60"
        >
          <span aria-hidden className="text-[21px] leading-none text-down">
            ✕
          </span>
          <span className="text-[13px] font-semibold leading-tight text-muted-strong">
            {labels.stop}
          </span>
        </button>
        <Link
          href={`/${locale}/c/${session.pointId}/report`}
          prefetch={false}
          data-testid="charge-report"
          className="flex min-h-[86px] min-w-0 flex-col items-center justify-center
                     gap-1.5 rounded-2xl border border-hairline bg-card px-3 py-3
                     text-center"
        >
          <span aria-hidden className="text-[21px] leading-none text-accent">
            ⚠
          </span>
          <span className="text-[13px] font-semibold leading-tight text-muted-strong">
            {labels.report}
          </span>
        </Link>
      </div>

      {/* Мост OCPP закрыт: кнопка рассчитывает сеанс, а кабель водитель
          отсоединяет сам. Честнее сказать это, чем изобразить команду. */}
      <p className="mt-2.5 px-0.5 text-center text-[12px] text-muted">
        {labels.stopHint}
      </p>
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-hairline bg-card px-3 py-3">
      <div className="text-[11px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className="num mt-1 text-[15px]">{value}</div>
    </div>
  );
}
