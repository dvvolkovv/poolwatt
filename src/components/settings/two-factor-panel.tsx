"use client";

import { useActionState } from "react";
import { useLocale } from "next-intl";
import {
  confirmTwoFactorAction,
  disableTwoFactorAction,
  reissueRecoveryCodesAction,
  startTwoFactorAction,
  type TwoFactorState,
} from "@/app/[locale]/me/settings/two-factor/actions";

const initial: TwoFactorState = {};

export type TwoFactorLabels = {
  body: string;
  staffRequired: string;
  stateOn: string;
  stateOff: string;
  start: string;
  scan: string;
  secretLabel: string;
  confirmLabel: string;
  confirm: string;
  recoveryTitle: string;
  recoveryBody: string;
  recoveryLeft: string;
  recoveryReissue: string;
  disable: string;
  disableConfirm: string;
};

const field =
  "w-full bg-card border border-hairline rounded-md px-3 py-2 text-foreground text-[15px] focus:outline-none focus:ring-1 focus:ring-accent";
const button =
  "inline-flex min-h-[44px] items-center justify-center rounded-full bg-accent px-5 text-accent-foreground font-semibold uppercase tracking-[0.18em] text-[12px] transition-all hover:brightness-110 disabled:opacity-60";

export function TwoFactorPanel({
  labels,
  enabled,
  enabledSince,
  recoveryLeft,
  staffRequired,
}: {
  labels: TwoFactorLabels;
  enabled: boolean;
  enabledSince: string | null;
  recoveryLeft: number;
  staffRequired: boolean;
}) {
  const locale = useLocale();
  const [start, startAction, starting] = useActionState(startTwoFactorAction, initial);
  const [confirm, confirmAction, confirming] = useActionState(
    confirmTwoFactorAction,
    initial,
  );
  const [off, offAction, turningOff] = useActionState(disableTwoFactorAction, initial);
  const [reissue, reissueAction, reissuing] = useActionState(
    reissueRecoveryCodesAction,
    initial,
  );

  // Коды восстановления показываются один раз — сразу после включения или
  // перевыпуска. Дальше в базе только их хеши.
  const codes = confirm.recoveryCodes ?? reissue.recoveryCodes;
  const secret = confirm.secret ?? start.secret;
  const qr = confirm.qr ?? start.qr;
  const live = enabled || Boolean(confirm.recoveryCodes);

  return (
    <div className="space-y-6">
      <p className="max-w-[560px] text-[14px] text-muted">{labels.body}</p>

      {staffRequired && !live && (
        <p className="rounded-xl border border-[color:var(--tile-line)] bg-card px-4 py-3 text-[14px]">
          {labels.staffRequired}
        </p>
      )}

      <p className="text-[14px]">
        <b>
          {live
            ? labels.stateOn.replace("{date}", enabledSince ?? "")
            : labels.stateOff}
        </b>
      </p>

      {codes && (
        <div className="rounded-xl border border-[color:var(--tile-line)] bg-card p-4">
          <div className="text-[14px] font-semibold">{labels.recoveryTitle}</div>
          <p className="mt-1 text-[13px] text-muted">{labels.recoveryBody}</p>
          <ul className="mt-3 grid grid-cols-2 gap-1 font-mono text-[14px] num">
            {codes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
        </div>
      )}

      {!live && !secret && (
        <form action={startAction}>
          <input type="hidden" name="locale" value={locale} />
          <button type="submit" disabled={starting} className={button}>
            {labels.start}
          </button>
        </form>
      )}

      {!live && secret && (
        <form action={confirmAction} className="max-w-sm space-y-4">
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="secret" value={secret} />
          <div>
            <div className="text-[13px] text-muted">{labels.scan}</div>
            {qr && (
              <div
                className="mt-2 w-[180px] [&>svg]:w-full [&>svg]:h-auto bg-white p-2 rounded-md"
                dangerouslySetInnerHTML={{ __html: qr }}
              />
            )}
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-[0.18em] text-muted">
              {labels.secretLabel}
            </div>
            <code className="mt-1 block break-all text-[13px] num">{secret}</code>
          </div>
          <div>
            <label
              htmlFor="code"
              className="block text-[11px] uppercase tracking-[0.18em] text-muted mb-2"
            >
              {labels.confirmLabel}
            </label>
            <input
              id="code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              className={`${field} tracking-[0.3em] num`}
            />
          </div>
          {confirm.error && <p className="text-sm text-down">{confirm.error}</p>}
          <button type="submit" disabled={confirming} className={button}>
            {labels.confirm}
          </button>
        </form>
      )}

      {live && (
        <div className="space-y-6">
          {!codes && (
            <p className="text-[13px] text-muted">
              {labels.recoveryLeft.replace("{count}", String(recoveryLeft))}
            </p>
          )}

          <form action={reissueAction} className="max-w-sm space-y-3">
            <input type="hidden" name="locale" value={locale} />
            <label htmlFor="reissue-code" className="block text-[13px] text-muted">
              {labels.disableConfirm}
            </label>
            <input
              id="reissue-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              className={`${field} tracking-[0.3em] num`}
            />
            {reissue.error && <p className="text-sm text-down">{reissue.error}</p>}
            <button type="submit" disabled={reissuing} className={button}>
              {labels.recoveryReissue}
            </button>
          </form>

          <form action={offAction} className="max-w-sm space-y-3">
            <input type="hidden" name="locale" value={locale} />
            <label htmlFor="off-code" className="block text-[13px] text-muted">
              {labels.disableConfirm}
            </label>
            <input
              id="off-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              className={`${field} tracking-[0.3em] num`}
            />
            {off.error && <p className="text-sm text-down">{off.error}</p>}
            {off.done && <p className="text-sm text-muted">{off.done}</p>}
            <button
              type="submit"
              disabled={turningOff}
              className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-hairline px-5 text-[12px] font-semibold uppercase tracking-[0.18em] text-muted hover:text-foreground"
            >
              {labels.disable}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
