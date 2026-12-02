"use client";

// §15 — список своих токенов, выпуск и отзыв. Секрет показывается один раз:
// дальше в базе только его хеш, и «покажи ещё» означает выпустить новый.

import { useState } from "react";
import { useRouter } from "next/navigation";

export type TokenRow = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export type ApiTokenLabels = {
  body: string;
  nameLabel: string;
  namePlaceholder: string;
  scopesLabel: string;
  expiryLabel: string;
  expiryPlaceholder: string;
  mint: string;
  minting: string;
  shownOnce: string;
  none: string;
  revoke: string;
  revoked: string;
  lastUsed: string;
  neverUsed: string;
  expires: string;
  scope: Record<string, string>;
};

export function ApiTokensPanel({
  tokens,
  scopes,
  labels,
}: {
  tokens: TokenRow[];
  scopes: string[];
  labels: ApiTokenLabels;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string[]>(["read"]);
  const [days, setDays] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const field =
    "w-full rounded-md border border-hairline bg-card px-3 py-2 text-[15px] focus:outline-none focus:ring-1 focus:ring-accent";

  async function mint() {
    setError(null);
    setSecret(null);
    setPending(true);
    try {
      const answer = await fetch("/api/v1/auth/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          scopes: chosen,
          expiresInDays: days.trim() === "" ? null : Number(days),
        }),
      });
      const body = await answer.json();
      if (!answer.ok) {
        setError(body?.error ?? "—");
        return;
      }
      setSecret(body.token.token);
      setName("");
      router.refresh();
    } catch {
      setError("—");
    } finally {
      setPending(false);
    }
  }

  async function revoke(id: string) {
    setError(null);
    const answer = await fetch(`/api/v1/auth/tokens/${id}`, { method: "DELETE" });
    if (!answer.ok) {
      const body = await answer.json().catch(() => null);
      setError(body?.error ?? "—");
      return;
    }
    router.refresh();
  }

  return (
    <div className="space-y-6" data-testid="api-tokens">
      <p className="max-w-[560px] text-sm text-muted">{labels.body}</p>

      {secret && (
        <div className="rounded-xl border border-accent/50 bg-card p-4">
          <code className="block break-all text-[13px] num" data-testid="token-secret">
            {secret}
          </code>
          <p className="mt-2 text-[12px] text-muted">{labels.shownOnce}</p>
        </div>
      )}

      <ul className="divide-y divide-hairline rounded-xl border border-[color:var(--tile-line)]">
        {tokens.length === 0 && <li className="px-4 py-3 text-sm text-muted">{labels.none}</li>}
        {tokens.map((token) => (
          <li key={token.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span className="text-sm">
              <b>{token.name}</b>{" "}
              <span className="num text-muted">{token.prefix}…</span>
              <span className="block text-[12px] text-muted">
                {token.scopes.join(", ")}
                {" · "}
                {token.lastUsedAt
                  ? `${labels.lastUsed} ${token.lastUsedAt.slice(0, 16).replace("T", " ")}`
                  : labels.neverUsed}
                {token.expiresAt && (
                  <> · {labels.expires} {token.expiresAt.slice(0, 10)}</>
                )}
                {token.revokedAt && <> · {labels.revoked}</>}
              </span>
            </span>
            {!token.revokedAt && (
              <button
                type="button"
                onClick={() => void revoke(token.id)}
                className="min-h-[44px] text-[12px] uppercase tracking-[0.14em] text-muted hover:text-foreground"
              >
                {labels.revoke}
              </button>
            )}
          </li>
        ))}
      </ul>

      <div className="max-w-sm space-y-4">
        <div>
          <label htmlFor="token-name" className="block text-[11px] uppercase tracking-[0.18em] text-muted mb-2">
            {labels.nameLabel}
          </label>
          <input
            id="token-name"
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={labels.namePlaceholder}
            className={field}
          />
        </div>

        <fieldset>
          <legend className="text-[11px] uppercase tracking-[0.18em] text-muted mb-2">
            {labels.scopesLabel}
          </legend>
          <div className="space-y-2">
            {scopes.map((scope) => (
              <label key={scope} className="flex items-start gap-2 text-[13px]">
                <input
                  type="checkbox"
                  name="scope"
                  value={scope}
                  checked={chosen.includes(scope)}
                  onChange={(e) =>
                    setChosen((current) =>
                      e.target.checked
                        ? [...current, scope]
                        : current.filter((s) => s !== scope),
                    )
                  }
                  className="mt-1"
                />
                <span>{labels.scope[scope] ?? scope}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="token-days" className="block text-[11px] uppercase tracking-[0.18em] text-muted mb-2">
            {labels.expiryLabel}
          </label>
          <input
            id="token-days"
            name="expiresInDays"
            inputMode="numeric"
            value={days}
            onChange={(e) => setDays(e.target.value)}
            placeholder={labels.expiryPlaceholder}
            className={`${field} num`}
          />
        </div>

        {error && <p className="text-sm text-down">{error}</p>}

        <button
          type="button"
          onClick={() => void mint()}
          disabled={pending || name.trim() === "" || chosen.length === 0}
          className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-accent px-5 text-[12px] font-semibold uppercase tracking-[0.18em] text-accent-foreground disabled:opacity-60"
        >
          {pending ? labels.minting : labels.mint}
        </button>
      </div>
    </div>
  );
}
