// Наценка Poolwatt — страница экономиста (решение владельца 2026-12-19:
// «базовая ставка 18 процентов, но чтобы была возможность её корректировать
// согласно локациям, согласно ценам оптовым, розничным… чтобы мы могли давать
// эту возможность решать нашим экономистам»).
//
// Страница ничего не считает: отбор правила живёт в `markup-rule.ts`, таблица —
// в `markup-service.ts`.

import { getTranslations, setRequestLocale } from "next-intl/server";
import { readActiveRules, readRuleHistory } from "@/lib/emsp/markup-service";
import { MarkupRuleForm, RetireButton } from "@/components/pricing/markup-forms";
import { pickMarkupRule, STATION_KINDS_FOR_FORM } from "@/lib/emsp/markup-rule";

export const dynamic = "force-dynamic";

const FIELD = "mb-1 block text-[11px] uppercase tracking-[0.14em] text-muted";
const INPUT = "rounded border border-hairline bg-bg px-2 py-1 text-sm w-full";

function day(at: Date | null): string {
  return at ? at.toISOString().slice(0, 16).replace("T", " ") : "—";
}

export default async function MarkupPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    tc?: string;
    tz?: string;
    to?: string;
    tk?: string;
    tp?: string;
    probe?: string;
  }>;
}) {
  const { locale } = await params;
  const sp = await searchParams;
  setRequestLocale(locale);

  const t = await getTranslations("markup");
  const [active, history] = await Promise.all([readActiveRules(), readRuleHistory()]);

  /** Условия правила одной строкой: «любой» не печатается вовсе. */
  const conditions = (rule: {
    countryCode: string | null;
    zoneCode: string | null;
    operatorKey: string | null;
    stationKind: string | null;
    cpoPriceFrom: number | null;
    cpoPriceTo: number | null;
  }): string => {
    const parts: string[] = [];
    if (rule.countryCode) parts.push(rule.countryCode);
    if (rule.zoneCode) parts.push(rule.zoneCode);
    if (rule.operatorKey) parts.push(rule.operatorKey);
    if (rule.stationKind) parts.push(rule.stationKind);
    if (rule.cpoPriceFrom !== null || rule.cpoPriceTo !== null) {
      parts.push(`${rule.cpoPriceFrom ?? "…"}–${rule.cpoPriceTo ?? "…"} /${t("kwh")}`);
    }
    return parts.length ? parts.join(" · ") : t("anyConditions");
  };

  // Берёт и действующее правило, и результат пробы: обоим нужна одна подпись.
  const amount = (rule: {
    percent: number;
    perKwh: number;
    perSession: number;
  }): string => {
    const parts: string[] = [];
    if (rule.percent) parts.push(`${rule.percent} %`);
    if (rule.perKwh) parts.push(`${rule.perKwh} /${t("kwh")}`);
    if (rule.perSession) parts.push(`${rule.perSession} /${t("session")}`);
    return parts.length ? parts.join(" + ") : "0";
  };

  // Проба: какое правило выиграло бы на названных условиях.
  const probePrice = Number(String(sp.tp ?? "").replace(",", "."));
  const probe =
    sp.probe === "1"
      ? pickMarkupRule(active, {
          countryCode: sp.tc?.trim() ? sp.tc.trim().toUpperCase() : null,
          zoneCode: sp.tz?.trim() || null,
          operatorKey: sp.to?.trim() || null,
          stationKind: sp.tk?.trim() || null,
          cpoPricePerKwh: Number.isFinite(probePrice) && sp.tp?.trim() ? probePrice : null,
        })
      : null;

  const formLabels = {
    name: t("field.name"),
    countryCode: t("field.countryCode"),
    zoneCode: t("field.zoneCode"),
    operatorKey: t("field.operatorKey"),
    stationKind: t("field.stationKind"),
    anyKind: t("field.anyKind"),
    priceFrom: t("field.priceFrom"),
    priceTo: t("field.priceTo"),
    percent: t("field.percent"),
    perKwh: t("field.perKwh"),
    perSession: t("field.perSession"),
    priority: t("field.priority"),
    note: t("field.note"),
    save: t("action.save"),
    saved: t("action.saved"),
    anyHint: t("field.anyHint"),
  };

  return (
    <div className="max-w-5xl">
      <div className="text-[11px] uppercase tracking-[0.18em] text-muted">{t("eyebrow")}</div>
      <h1 className="mt-1 text-[26px] font-semibold tracking-[-0.01em]">{t("title")}</h1>
      <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-muted">{t("lead")}</p>
      <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted">{t("order")}</p>

      <h2 className="mt-8 text-[13px] uppercase tracking-[0.18em] text-muted">{t("activeNow")}</h2>
      {active.length === 0 ? (
        <p className="mt-2 text-[14px] text-muted" data-testid="markup-empty">
          {t("noRules")}
        </p>
      ) : (
        <table className="mt-2 w-full text-[14px]">
          <thead className="text-[11px] uppercase tracking-[0.18em] text-muted">
            <tr>
              <th className="py-1.5 text-left">{t("field.name")}</th>
              <th className="py-1.5 text-left">{t("conditions")}</th>
              <th className="py-1.5 text-left">{t("markupColumn")}</th>
              <th className="py-1.5 text-left">{t("field.priority")}</th>
              <th className="py-1.5 text-left">{t("since")}</th>
              <th className="py-1.5 text-left" />
            </tr>
          </thead>
          <tbody>
            {active.map((rule) => (
              <tr key={rule.id} className="border-t border-hairline">
                <td className="py-2">{rule.name}</td>
                <td className="num py-2">{conditions(rule)}</td>
                <td className="num py-2">{amount(rule)}</td>
                <td className="num py-2">{rule.priority}</td>
                <td className="num py-2">{day(rule.activeFrom)}</td>
                <td className="py-2 text-right">
                  <RetireButton id={rule.id} label={t("action.retire")} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2 className="mt-10 text-[13px] uppercase tracking-[0.18em] text-muted">{t("tryTitle")}</h2>
      <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted">{t("tryLead")}</p>
      {/* Проба ничего не меняет, поэтому это обычная форма с методом GET:
          условия уезжают в адрес, и найденный ответ можно переслать. */}
      <form method="get" className="mt-2 grid gap-3 sm:grid-cols-6">
        <label>
          <span className={FIELD}>{t("field.countryCode")}</span>
          <input name="tc" defaultValue={sp.tc ?? ""} className={INPUT} />
        </label>
        <label>
          <span className={FIELD}>{t("field.zoneCode")}</span>
          <input name="tz" defaultValue={sp.tz ?? ""} className={INPUT} />
        </label>
        <label>
          <span className={FIELD}>{t("field.operatorKey")}</span>
          <input name="to" defaultValue={sp.to ?? ""} className={INPUT} />
        </label>
        <label>
          <span className={FIELD}>{t("field.stationKind")}</span>
          <select name="tk" defaultValue={sp.tk ?? ""} className={INPUT}>
            <option value="">{t("field.anyKind")}</option>
            {STATION_KINDS_FOR_FORM.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className={FIELD}>{t("field.price")}</span>
          <input name="tp" defaultValue={sp.tp ?? ""} className={INPUT} />
        </label>
        <div className="flex items-end">
          <input type="hidden" name="probe" value="1" />
          <button type="submit" className="rounded border border-hairline px-3 py-1.5 text-sm">
            {t("action.try")}
          </button>
        </div>
      </form>
      {sp.probe === "1" && (
        <p className="mt-2 text-[14px]" data-testid="markup-try-result">
          {probe === null
            ? t("nothingWins")
            : `${t("winner")}: ${probe.name} — ${amount(probe)}`}
        </p>
      )}

      <h2 className="mt-10 text-[13px] uppercase tracking-[0.18em] text-muted">{t("newRule")}</h2>
      <div className="mt-2">
        <MarkupRuleForm labels={formLabels} />
      </div>

      <h2 className="mt-10 text-[13px] uppercase tracking-[0.18em] text-muted">{t("history")}</h2>
      <table className="mt-2 w-full text-[14px]">
        <thead className="text-[11px] uppercase tracking-[0.18em] text-muted">
          <tr>
            <th className="py-1.5 text-left">{t("field.name")}</th>
            <th className="py-1.5 text-left">{t("conditions")}</th>
            <th className="py-1.5 text-left">{t("markupColumn")}</th>
            <th className="py-1.5 text-left">{t("since")}</th>
            <th className="py-1.5 text-left">{t("until")}</th>
          </tr>
        </thead>
        <tbody>
          {history.map((rule) => (
            <tr key={rule.id} className="border-t border-hairline">
              <td className="py-2">{rule.name}</td>
              <td className="num py-2">{conditions(rule)}</td>
              <td className="num py-2">{amount(rule)}</td>
              <td className="num py-2">{day(rule.activeFrom)}</td>
              <td className="num py-2">{rule.activeTo ? day(rule.activeTo) : t("now")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
