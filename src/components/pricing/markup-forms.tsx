"use client";

// Две формы страницы наценки (решение владельца 2026-12-19): новое правило и
// проба.
//
// Проба сюда не входит нарочно: она ничего не меняет, поэтому живёт обычной
// формой с методом GET прямо на странице. Серверное действие ради чтения
// означало бы действие админки без строки в журнале — ровно то, что запрещает
// ред. 7 §2 и ловит сторож `admin-guard.test.ts`.

import { useState } from "react";
import {
  publishMarkupRuleAction,
  retireMarkupRuleAction,
} from "@/app/[locale]/admin/markup/actions";

const KINDS = ["AC_1_PHASE", "AC_3_PHASE", "DC"] as const;

const field = "rounded border border-hairline bg-bg px-2 py-1 text-sm w-full";
const label = "mb-1 block text-[11px] uppercase tracking-[0.14em] text-muted";

const number = (raw: string): number | null => {
  const value = Number(raw.replace(",", "."));
  return raw.trim() === "" || !Number.isFinite(value) ? null : value;
};

export interface MarkupFormLabels {
  name: string;
  countryCode: string;
  zoneCode: string;
  operatorKey: string;
  stationKind: string;
  anyKind: string;
  priceFrom: string;
  priceTo: string;
  percent: string;
  perKwh: string;
  perSession: string;
  priority: string;
  note: string;
  save: string;
  saved: string;
  anyHint: string;
}

export function MarkupRuleForm({ labels }: { labels: MarkupFormLabels }) {
  const [form, setForm] = useState({
    name: "",
    countryCode: "",
    zoneCode: "",
    operatorKey: "",
    stationKind: "",
    cpoPriceFrom: "",
    cpoPriceTo: "",
    percent: "",
    perKwh: "",
    perSession: "",
    priority: "0",
    note: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function submit() {
    setError(null);
    setDone(false);
    const out = await publishMarkupRuleAction({
      name: form.name,
      countryCode: form.countryCode.trim() || null,
      zoneCode: form.zoneCode.trim() || null,
      operatorKey: form.operatorKey.trim() || null,
      stationKind: form.stationKind || null,
      cpoPriceFrom: number(form.cpoPriceFrom),
      cpoPriceTo: number(form.cpoPriceTo),
      percent: number(form.percent) ?? 0,
      perKwh: number(form.perKwh) ?? 0,
      perSession: number(form.perSession) ?? 0,
      priority: number(form.priority) ?? 0,
      note: form.note.trim() || null,
    });
    if (out.ok) setDone(true);
    else setError(out.formError);
  }

  const text = (key: keyof typeof form, title: string, hint?: string) => (
    <label>
      <span className={label}>{title}</span>
      <input className={field} value={form[key]} onChange={(e) => set(key)(e.target.value)} />
      {hint && <span className="mt-1 block text-[11px] text-muted">{hint}</span>}
    </label>
  );

  return (
    <form
      action={() => void submit()}
      className="grid gap-3 sm:grid-cols-3"
      data-testid="markup-rule-form"
    >
      <div className="sm:col-span-3">{text("name", labels.name)}</div>
      {text("countryCode", labels.countryCode, labels.anyHint)}
      {text("zoneCode", labels.zoneCode, labels.anyHint)}
      {text("operatorKey", labels.operatorKey, labels.anyHint)}
      <label>
        <span className={label}>{labels.stationKind}</span>
        <select
          className={field}
          value={form.stationKind}
          onChange={(e) => set("stationKind")(e.target.value)}
        >
          <option value="">{labels.anyKind}</option>
          {KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {kind}
            </option>
          ))}
        </select>
      </label>
      {text("cpoPriceFrom", labels.priceFrom)}
      {text("cpoPriceTo", labels.priceTo)}
      {text("percent", labels.percent)}
      {text("perKwh", labels.perKwh)}
      {text("perSession", labels.perSession)}
      {text("priority", labels.priority)}
      <div className="sm:col-span-2">{text("note", labels.note)}</div>
      <div className="sm:col-span-3">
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

export function RetireButton({ id, label: text }: { id: string; label: string }) {
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setError(null);
    const out = await retireMarkupRuleAction({ id });
    if (!out.ok) setError(out.formError);
  }

  return (
    <form action={() => void run()} className="inline">
      <button type="submit" className="text-[12px] text-muted underline hover:text-foreground">
        {text}
      </button>
      {error && <span className="ml-2 text-[12px] text-muted">{error}</span>}
    </form>
  );
}
