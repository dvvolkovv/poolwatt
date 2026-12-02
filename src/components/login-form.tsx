"use client";

import { useActionState, useState } from "react";
import { useLocale } from "next-intl";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { loginAction, type LoginFormState } from "@/app/[locale]/login/actions";

const initial: LoginFormState = {};

export function LoginForm({
  labels,
  children,
}: {
  /** Other ways in, shown between the heading and the fields. */
  children?: React.ReactNode;
  labels: {
    title: string;
    subtitle: string;
    usernameLabel: string;
    usernamePlaceholder: string;
    passwordLabel: string;
    passwordPlaceholder: string;
    submit: string;
    submitting: string;
    noAccount: string;
    register: string;
    forgotPassword: string;
    codeTitle: string;
    codeSubtitle: string;
    codeLabel: string;
    codePlaceholder: string;
    codeHint: string;
    signingInAs: string;
    back: string;
  };
}) {
  const locale = useLocale();
  const params = useSearchParams();
  const callbackUrl = params.get("callbackUrl") ?? `/${locale}/me`;
  const [state, action, pending] = useActionState(loginAction, initial);

  // §47: второй шаг переспрашивает ник и пароль, поэтому поля управляемые.
  // React 19 сбрасывает неуправляемую форму после серверного действия, и
  // введённый пароль пропал бы ровно в тот момент, когда он снова нужен.
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const askCode = state.needCode === true;

  const field =
    "w-full bg-card border border-hairline rounded-md px-3 py-2 text-foreground text-[15px] focus:outline-none focus:ring-1 focus:ring-accent";

  return (
    <div className="w-full max-w-sm space-y-6">
      <div>
        <h1 className="text-[28px] font-bold tracking-[-0.02em]">
          {askCode ? labels.codeTitle : labels.title}
        </h1>
        <p className="mt-2 text-sm text-muted">
          {askCode ? labels.codeSubtitle : labels.subtitle}
        </p>
      </div>

      {!askCode && children}

      <form action={action} className="space-y-6">
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="callbackUrl" value={callbackUrl} />
        {askCode ? (
          <>
            {/* Второй шаг переспрашивает то же, что первый: Auth.js проверяет
                пароль заново вместе с кодом, одним запросом. */}
            <input type="hidden" name="username" value={username} />
            <input type="hidden" name="password" value={password} />
            <p className="text-[13px] text-muted">
              {labels.signingInAs.replace("{username}", username)}
            </p>
            <div>
              <label
                htmlFor="code"
                className="block text-[11px] uppercase tracking-[0.18em] text-muted mb-2"
              >
                {labels.codeLabel}
              </label>
              <input
                id="code"
                name="code"
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                autoFocus
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={labels.codePlaceholder}
                className={`${field} tracking-[0.3em] num`}
              />
              <p className="mt-2 text-xs text-muted">{labels.codeHint}</p>
            </div>
          </>
        ) : (
          <>
            <div>
              <label
                htmlFor="username"
                className="block text-[11px] uppercase tracking-[0.18em] text-muted mb-2"
              >
                {labels.usernameLabel}
              </label>
              <input
                id="username"
                name="username"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={labels.usernamePlaceholder}
                className={field}
              />
              {state.fieldErrors?.username && (
                <p className="mt-1 text-xs text-down">{state.fieldErrors.username}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="password"
                className="block text-[11px] uppercase tracking-[0.18em] text-muted mb-2"
              >
                {labels.passwordLabel}
              </label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={labels.passwordPlaceholder}
                className={field}
              />
              {state.fieldErrors?.password && (
                <p className="mt-1 text-xs text-down">{state.fieldErrors.password}</p>
              )}
            </div>
          </>
        )}

        {state.formError && <p className="text-sm text-down">{state.formError}</p>}

        <button
          type="submit"
          disabled={pending}
          className="w-full bg-accent text-accent-foreground rounded-full px-5 py-3 font-semibold uppercase tracking-[0.18em] text-[13px] glow-accent transition-all hover:brightness-110 disabled:opacity-60"
        >
          {pending ? labels.submitting : labels.submit}
        </button>

        {askCode ? (
          <button
            type="button"
            onClick={() => {
              setCode("");
              setPassword("");
              setUsername("");
              window.location.reload();
            }}
            className="w-full min-h-[44px] text-sm text-muted hover:text-foreground"
          >
            {labels.back}
          </button>
        ) : (
          <div className="flex items-center justify-between text-sm text-muted">
            <span>
              {labels.noAccount}{" "}
              <Link href={`/${locale}/register`} className="text-accent hover:underline">
                {labels.register}
              </Link>
            </span>
            <Link
              href={`/${locale}/forgot-password`}
              className="text-muted hover:text-foreground"
            >
              {labels.forgotPassword}
            </Link>
          </div>
        )}
      </form>
    </div>
  );
}
