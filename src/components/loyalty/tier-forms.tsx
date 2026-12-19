"use client";

// Две формы админки программы лояльности (решение владельца 2026-12-19):
// уровень обслуживания и присвоение уровня человеку.
//
// Доля клиента — одно число, а не два: сколько уходит клиенту. Сколько
// остаётся программе, форма показывает рядом подсказкой, но не спрашивает: два
// числа, обязанные складываться в сто, однажды разойдутся.

import { useState } from "react";
import { assignTierAction, saveTierAction } from "@/app/[locale]/admin/loyalty/actions";

const field = "rounded border border-hairline bg-bg px-2 py-1 text-sm";
const label = "mb-1 block text-[11px] uppercase tracking-[0.14em] text-muted";

export interface TierFormLabels {
  name: string;
  rank: string;
  clientSharePct: string;
  programKeeps: string;
  isDefault: string;
  active: string;
  note: string;
  save: string;
  saved: string;
}

export interface TierInitial {
  id: string;
  name: string;
  rank: number;
  clientSharePct: number;
  isDefault: boolean;
  active: boolean;
  note: string | null;
}

export function TierForm({
  initial,
  labels,
}: {
  initial?: TierInitial;
  labels: TierFormLabels;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [rank, setRank] = useState(String(initial?.rank ?? 0));
  const [share, setShare] = useState(String(initial?.clientSharePct ?? ""));
  const [isDefault, setIsDefault] = useState(initial?.isDefault ?? false);
  const [active, setActive] = useState(initial?.active ?? true);
  const [note, setNote] = useState(initial?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const shareNumber = Number(share.replace(",", "."));
  const keeps = Number.isFinite(shareNumber) ? Math.max(0, 100 - shareNumber) : null;

  async function submit() {
    setError(null);
    setDone(false);
    const out = await saveTierAction({
      id: initial?.id ?? null,
      name,
      rank: Number(rank) || 0,
      clientSharePct: shareNumber,
      isDefault,
      active,
      note: note.trim() || null,
    });
    if (out.ok) setDone(true);
    else setError(out.formError);
  }

  return (
    <form
      action={() => void submit()}
      className="grid gap-3 sm:grid-cols-2"
      data-testid="loyalty-tier-form"
    >
      <label>
        <span className={label}>{labels.name}</span>
        <input className={field} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        <span className={label}>{labels.rank}</span>
        <input
          className={field}
          inputMode="numeric"
          value={rank}
          onChange={(e) => setRank(e.target.value)}
        />
      </label>
      <label>
        <span className={label}>{labels.clientSharePct}</span>
        <input
          className={field}
          inputMode="decimal"
          value={share}
          onChange={(e) => setShare(e.target.value)}
        />
        {keeps !== null && (
          <span className="mt-1 block text-[11px] text-muted">
            {labels.programKeeps}: {keeps} %
          </span>
        )}
      </label>
      <label>
        <span className={label}>{labels.note}</span>
        <input className={field} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={isDefault}
          onChange={(e) => setIsDefault(e.target.checked)}
        />
        {labels.isDefault}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        {labels.active}
      </label>
      <div className="sm:col-span-2">
        <button
          type="submit"
          className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-black"
        >
          {labels.save}
        </button>
        {done && <span className="ml-3 text-[12px] text-muted">{labels.saved}</span>}
        {error && <span className="ml-3 text-[12px] text-muted">{error}</span>}
      </div>
    </form>
  );
}

export interface AssignFormLabels {
  username: string;
  tier: string;
  reason: string;
  assign: string;
  assigned: string;
}

export function AssignTierForm({
  tiers,
  labels,
}: {
  tiers: readonly { id: string; name: string }[];
  labels: AssignFormLabels;
}) {
  const [username, setUsername] = useState("");
  const [tierId, setTierId] = useState(tiers[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit() {
    setError(null);
    setDone(false);
    const out = await assignTierAction({ username, tierId, reason: reason.trim() || null });
    if (out.ok) setDone(true);
    else setError(out.formError);
  }

  return (
    <form
      action={() => void submit()}
      className="grid gap-3 sm:grid-cols-3"
      data-testid="loyalty-assign-form"
    >
      <label>
        <span className={label}>{labels.username}</span>
        <input className={field} value={username} onChange={(e) => setUsername(e.target.value)} />
      </label>
      <label>
        <span className={label}>{labels.tier}</span>
        <select className={field} value={tierId} onChange={(e) => setTierId(e.target.value)}>
          {tiers.map((tier) => (
            <option key={tier.id} value={tier.id}>
              {tier.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className={label}>{labels.reason}</span>
        <input className={field} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <div className="sm:col-span-3">
        <button
          type="submit"
          className="rounded border border-hairline px-3 py-1.5 text-sm"
          disabled={tiers.length === 0}
        >
          {labels.assign}
        </button>
        {done && <span className="ml-3 text-[12px] text-muted">{labels.assigned}</span>}
        {error && <span className="ml-3 text-[12px] text-muted">{error}</span>}
      </div>
    </form>
  );
}
