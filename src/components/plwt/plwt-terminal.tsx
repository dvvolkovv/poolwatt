"use client";

// Блок «Зарядка за PLWT» на консоли станции — раздел 6 поручения 2026-12-15.
//
// Четыре состояния, которые видит персонал: ждём оплату → удержание получено
// → идёт зарядка → завершено. Двигает их живой канал §15 `plwt.<sessionId>`;
// если канал не поднялся, экран честно говорит об этом и остаётся с теми
// цифрами, которые нарисовал сервер.
//
// Пока гейт закрыт, здесь одна строка «оплата PLWT ещё не подключена» и ни
// одной кнопки: QR на станцию, у которой нет адреса в сети, — приглашение в
// никуда.

import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { useChannel, type ChannelEvent } from "@/hooks/use-channel";
import {
  createPlwtSessionAction,
  stopPlwtSessionAction,
} from "@/app/[locale]/me/charger-operator/[id]/points/[pointId]/plwt-actions";

export interface PlwtTerminalLabels {
  title: string;
  closed: string;
  closedHint: string;
  connector: string;
  kwh: string;
  create: string;
  creating: string;
  code: string;
  qrHint: string;
  expiresIn: string;
  expired: string;
  stop: string;
  stopping: string;
  simulated: string;
  stateAwaiting: string;
  stateHeld: string;
  stateCharging: string;
  stateFinishing: string;
  stateSettled: string;
  held: string;
  captured: string;
  delivered: string;
  planned: string;
  payer: string;
  receipt: string;
  live: string;
  offline: string;
  newSession: string;
  minKwhHint: string;
}

export interface TerminalConnector {
  id: string;
  type: string;
  powerKw: number;
}

export interface SessionState {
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

export function PlwtTerminal({
  locale,
  pointId,
  connectors,
  open,
  minKwh,
  maxKwh,
  labels,
  initialSession,
  initialQr,
}: {
  locale: string;
  pointId: string;
  connectors: TerminalConnector[];
  /** Гейт `plwtHoldsOpen`; закрытый — это не поломка, а честное «ещё нет». */
  open: boolean;
  minKwh: number;
  maxKwh: number;
  labels: PlwtTerminalLabels;
  /** Живая сессия пункта, которую подставил сервер, — чтобы перезагрузка её не теряла. */
  initialSession?: SessionState;
  /** QR той же сессии, пока окно оплаты не прошло. */
  initialQr?: string;
}) {
  const [connectorId, setConnectorId] = useState(connectors[0]?.id ?? "");
  const [kwh, setKwh] = useState(String(Math.max(minKwh, 10)));
  const [busy, setBusy] = useState<"create" | "stop" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<SessionState | null>(initialSession ?? null);
  const [qr, setQr] = useState<{ text: string; svg: string } | null>(
    initialQr ? { text: initialQr, svg: "" } : null,
  );
  const [now, setNow] = useState(() => Date.now());

  // Событие канала приходит без кода сессии: код уже на экране.
  const onEvent = useCallback((event: ChannelEvent) => {
    const incoming = event.data?.session as Partial<SessionState> | undefined;
    if (!incoming?.id) return;
    setSession((prev) => (prev ? { ...prev, ...incoming, code: prev.code } : prev));
  }, []);
  const { connected } = useChannel(session ? `plwt.${session.id}` : null, onEvent);

  // Обратный отсчёт тикает только пока есть чего ждать.
  const awaiting = session?.status === "AWAITING_HOLD";
  useEffect(() => {
    if (!awaiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [awaiting]);

  useEffect(() => {
    if (!qr?.text) return;
    let alive = true;
    void QRCode.toString(qr.text, {
      type: "svg",
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#000000", light: "#ffffff" },
    }).then((svg) => {
      if (alive) setQr((prev) => (prev && prev.text === qr.text ? { ...prev, svg } : prev));
    });
    return () => {
      alive = false;
    };
  }, [qr?.text]);

  const remaining = useMemo(() => {
    if (!session) return null;
    const left = new Date(session.payExpiresAt).getTime() - now;
    if (left <= 0) return null;
    const total = Math.floor(left / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }, [session, now]);

  if (!open) {
    return (
      <section className="rounded-lg border border-hairline bg-card p-5">
        <h2 className="text-[15px] font-semibold">{labels.title}</h2>
        <p className="mt-2 text-[13px] text-muted" data-testid="plwt-closed">
          {labels.closed}
        </p>
        <p className="mt-1 text-[12px] text-muted">{labels.closedHint}</p>
      </section>
    );
  }

  async function onCreate() {
    setBusy("create");
    setError(null);
    const result = await createPlwtSessionAction({
      pointId,
      connectorId,
      requestedKwh: Number(kwh),
    });
    setBusy(null);
    if (!result.ok || !result.session) {
      setError(result.formError ?? labels.closed);
      return;
    }
    setSession(result.session as unknown as SessionState);
    setQr(result.qr ? { text: result.qr, svg: "" } : null);
    setNow(Date.now());
  }

  async function onStop() {
    if (!session) return;
    setBusy("stop");
    setError(null);
    const result = await stopPlwtSessionAction({ sessionId: session.id });
    setBusy(null);
    if (!result.ok) {
      setError(result.formError ?? labels.closed);
      return;
    }
    if (result.session) {
      setSession((prev) =>
        prev ? { ...prev, ...(result.session as unknown as SessionState), code: prev.code } : prev,
      );
    }
  }

  const stateLabel = session ? statusLabel(session.status, labels) : "";
  const canStop = session?.status === "ACTIVE";

  return (
    <section className="rounded-lg border border-hairline bg-card p-5" data-testid="plwt-terminal">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[15px] font-semibold">{labels.title}</h2>
        {session && (
          <span className="text-[12px] text-muted">
            {connected ? labels.live : labels.offline}
          </span>
        )}
      </div>

      {!session && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-[13px]">
            <span className="block text-muted">{labels.connector}</span>
            <select
              className="mt-1 rounded-md border border-hairline bg-bg px-2 py-1.5"
              value={connectorId}
              onChange={(e) => setConnectorId(e.target.value)}
              data-testid="plwt-connector"
            >
              {connectors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.type} · {c.powerKw} kW
                </option>
              ))}
            </select>
          </label>
          <label className="text-[13px]">
            <span className="block text-muted">{labels.kwh}</span>
            <input
              type="number"
              className="num mt-1 w-24 rounded-md border border-hairline bg-bg px-2 py-1.5"
              min={minKwh}
              max={maxKwh}
              step="0.001"
              value={kwh}
              onChange={(e) => setKwh(e.target.value)}
              data-testid="plwt-kwh"
            />
          </label>
          <button
            type="button"
            className="rounded-md bg-accent px-4 py-2 text-[13px] font-semibold text-black disabled:opacity-50"
            onClick={onCreate}
            disabled={busy !== null || !connectorId}
            data-testid="plwt-create"
          >
            {busy === "create" ? labels.creating : labels.create}
          </button>
          <span className="text-[12px] text-muted">
            {labels.minKwhHint.replace("{min}", String(minKwh)).replace("{max}", String(maxKwh))}
          </span>
        </div>
      )}

      {session && (
        <div className="mt-4">
          {session.simulated && (
            <p className="mb-3 text-[18px] font-bold text-down" data-testid="plwt-simulated">
              {labels.simulated}
            </p>
          )}

          <p className="text-[13px] font-semibold" data-testid="plwt-state">
            {stateLabel}
          </p>

          {session.status === "AWAITING_HOLD" && (
            <>
              {qr?.svg && (
                <div
                  className="mt-3 w-[200px] rounded-md bg-white p-2"
                  data-testid="plwt-qr"
                  dangerouslySetInnerHTML={{ __html: qr.svg }}
                />
              )}
              <p className="mt-2 text-[12px] text-muted">{labels.qrHint}</p>
              <p className="mt-2 text-[13px]">
                <span className="text-muted">{labels.code}: </span>
                <span className="num font-semibold" data-testid="plwt-code">
                  {session.code}
                </span>
              </p>
              <p className="mt-1 text-[13px] text-muted num" data-testid="plwt-countdown">
                {remaining
                  ? labels.expiresIn.replace("{time}", remaining)
                  : labels.expired}
              </p>
            </>
          )}

          {session.status !== "AWAITING_HOLD" && (
            <dl className="mt-3 text-[13px]">
              {session.payer && (
                <Row label={labels.payer} value={shorten(session.payer)} />
              )}
              <Row label={labels.held} value={`${plwt(session.heldUnits)} PLWT`} />
              <Row label={labels.planned} value={`${session.plannedKwh} kWh`} />
              <Row label={labels.delivered} value={`${session.deliveredKwh} kWh`} strong />
              <Row label={labels.captured} value={`${plwt(session.capturedUnits)} PLWT`} strong />
            </dl>
          )}

          <div className="mt-4 flex flex-wrap gap-3">
            {canStop && (
              <button
                type="button"
                className="rounded-md border border-hairline px-4 py-2 text-[13px] font-semibold disabled:opacity-50"
                onClick={onStop}
                disabled={busy !== null}
                data-testid="plwt-stop"
              >
                {busy === "stop" ? labels.stopping : labels.stop}
              </button>
            )}
            {session.status === "SETTLED" && (
              <a
                className="rounded-md border border-hairline px-4 py-2 text-[13px] font-semibold"
                href={`/${locale}/plwt/${session.code}`}
                data-testid="plwt-receipt"
              >
                {labels.receipt}
              </a>
            )}
            <button
              type="button"
              className="rounded-md border border-hairline px-4 py-2 text-[13px]"
              onClick={() => {
                setSession(null);
                setQr(null);
                setError(null);
              }}
              data-testid="plwt-new"
            >
              {labels.newSession}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="mt-3 text-[13px] text-down" data-testid="plwt-error">
          {error}
        </p>
      )}
    </section>
  );
}

function statusLabel(status: string, labels: PlwtTerminalLabels): string {
  switch (status) {
    case "AWAITING_HOLD":
      return labels.stateAwaiting;
    case "ACTIVE":
      return labels.stateCharging;
    case "FINISHING":
      return labels.stateFinishing;
    case "SETTLED":
      return labels.stateSettled;
    case "EXPIRED_UNPAID":
      return labels.expired;
    default:
      return labels.stateHeld;
  }
}

/** 1000 единиц = 1 PLWT, три знака. */
function plwt(units: string): string {
  const value = BigInt(units || "0");
  return `${value / BigInt(1000)}.${(value % BigInt(1000)).toString().padStart(3, "0")}`;
}

function shorten(address: string): string {
  return address.length <= 14 ? address : `${address.slice(0, 6)}…${address.slice(-5)}`;
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-4 border-b border-hairline py-1.5 last:border-0">
      <dt className="text-muted">{label}</dt>
      <dd className={`num text-right ${strong ? "font-semibold" : ""}`}>{value}</dd>
    </div>
  );
}
