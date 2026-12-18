// The station console — ТЗ §30, US-18, US-26 and US-27. One page per asset:
// what it is generating, what it has generated, what that earned, and the
// state of the equipment behind it — arranged the way its owner arranged it.

import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { num } from "@/lib/exchange/decimal";
import { telemetryChannel } from "@/lib/exchange/realtime";
import { generationSeries, readStationOverview, type SeriesRange } from "@/lib/exchange/station-service";
import { readAssetTokens } from "@/lib/exchange/telemetry-service";
import { readSpotForecast } from "@/lib/exchange/spot-service";
import { readActiveLayout, readLayouts } from "@/lib/dashboard/dashboard-service";
import { readAssetCard } from "@/lib/core/card-template-service";
import { readStorageReport } from "@/lib/storage/report-service";
import { WIDGET_KEYS, WIDGET_SIZES, isStorageWidget, type WidgetKey } from "@/lib/dashboard/widgets";
import { AssetAlerts } from "@/components/listing/asset-alerts";
import { AssetCardFields } from "@/components/listing/asset-card-fields";
import { StoragePanel } from "@/components/storage/storage-panel";
import { ThresholdAlerts } from "@/components/listing/threshold-alerts";
import { listRules } from "@/lib/alerts/rule-service";
import { DashboardEditor } from "@/components/listing/dashboard-editor";
import { GenerationChart } from "@/components/listing/generation-chart";
import { StationLive } from "@/components/listing/station-live";
import { figureValues } from "@/lib/dashboard/widget-values";

export const dynamic = "force-dynamic";

const RANGES: SeriesRange[] = ["day", "week", "month"];

export default async function StationConsole({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; companyId: string; assetId: string }>;
  searchParams: Promise<{ range?: string; layout?: string }>;
}) {
  const { locale, companyId, assetId } = await params;
  const { range: rangeParam, layout: layoutParam } = await searchParams;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(
      `/${locale}/login?callbackUrl=/${locale}/me/listing/${companyId}/assets/${assetId}`,
    );
  }

  const t = await getTranslations("cabinet.station");

  const asset = await prisma.asset.findUnique({
    where: { id: assetId },
    include: {
      company: { select: { id: true, legalName: true, ownerUserId: true } },
      gridZone: {
        select: {
          id: true,
          code: true,
          currency: true,
          intervalMinutes: true,
          spotPrice: true,
          spotPriceAt: true,
        },
      },
      apiKeys: { orderBy: { createdAt: "desc" }, select: { id: true, label: true, prefix: true, lastUsedAt: true, revokedAt: true } },
    },
  });
  if (!asset || asset.companyId !== companyId) notFound();
  if (asset.company.ownerUserId !== session.user.id && session.user.role !== "ADMIN") notFound();

  const range: SeriesRange = RANGES.includes(rangeParam as SeriesRange)
    ? (rangeParam as SeriesRange)
    : "day";

  const now = new Date();
  const [overview, series, tokens, anomalies, alerts, forecast, layouts, active, rules, card] =
    await Promise.all([
    readStationOverview(assetId, now),
    generationSeries(assetId, range, now),
    readAssetTokens({
      assetId,
      from: new Date(now.getTime() - 30 * 24 * 3_600_000),
      to: now,
    }),
    prisma.meterReading.findMany({
      where: { assetId, validationStatus: { in: ["SUSPICIOUS", "REJECTED"] } },
      orderBy: { intervalStart: "desc" },
      take: 5,
      select: { intervalStart: true, validationStatus: true, validationNote: true },
    }),
    prisma.assetAlert.findMany({
      where: { assetId, resolvedAt: null },
      orderBy: { occurredAt: "desc" },
    }),
    // §30 "Текущая цена в зоне и прогноз на 24 часа".
    readSpotForecast(asset.gridZoneId, 24, now),
    // US-27 — the producer's own panels.
    readLayouts(session.user.id),
    readActiveLayout(session.user.id, layoutParam ?? null),
    // §30 «Уведомления» — пороги цены и заряда, которые человек поставил сам.
    listRules(session.user.id),
    // Этап 0 единого ТЗ — поля карточки по типу источника и их значения.
    readAssetCard(assetId),
  ]);

  // Этап 4 единого ТЗ: у объекта с хранилищем — что в нём, что оно принесло и
  // что собирается сделать в ближайшие сутки.
  const storage =
    asset.kind === "STORAGE" || asset.kind === "MIXED"
      ? await readStorageReport(assetId, now)
      : null;

  const currency = asset.gridZone.currency;
  const hasStorage = asset.storageKwh != null && num(asset.storageKwh) > 0;

  // US-27 — every widget of the catalogue, drawn once here and arranged by
  // the saved layout below. A widget that needs a storage is dropped for an
  // asset without one rather than drawn empty.
  const catalogue = WIDGET_KEYS.filter((key) => hasStorage || !isStorageWidget(key));
  const widgets = active.widgets.filter((w) => catalogue.includes(w.key));
  const widgetNames = Object.fromEntries(
    catalogue.map((key) => [key, t(`widget.${key}`)]),
  ) as Record<string, string>;

  const soc =
    hasStorage && asset.storageKwh != null
      ? Math.min(100, (num(asset.storedKwh) / num(asset.storageKwh)) * 100)
      : null;
  const spot = asset.gridZone.spotPrice == null ? null : num(asset.gridZone.spotPrice);

  // §30 — числа плиток считает общий модуль: экран телефона показывает те же,
  // и разойтись они теперь не могут.
  const figures = figureValues({
    overview,
    tokens: {
      mintedKwh: tokens.mintedKwh,
      soldKwh: tokens.soldKwh,
      availableKwh: tokens.availableKwh,
      storedKwh: tokens.storedKwh,
      routedKwh: tokens.routedKwh,
    },
    currency,
    socPct: soc,
    spotPrice: spot,
  });

  const figure = (key: WidgetKey, label: string, testId?: string, big = false) => (
    <Figure
      label={label}
      value={figures[key]?.value ?? "—"}
      unit={figures[key]?.unit ?? ""}
      testId={testId}
      big={big}
    />
  );

  const nodes: Record<WidgetKey, React.ReactNode> = {
    nowKw: figure("nowKw", t("nowKw"), "station-now-kw", true),
    today: figure("today", t("today"), "station-today"),
    week: figure("week", t("week")),
    month: figure("month", t("month")),
    year: figure("year", t("year")),
    efficiency: figure("efficiency", t("efficiency")),
    revenue: figure("revenue", t("revenue"), "station-revenue"),
    avgPrice: figure("avgPrice", t("avgPrice")),
    minted: figure("minted", t("minted")),
    sold: figure("sold", t("sold")),
    unsold: figure("unsold", t("unsold")),
    stored: figure("stored", t("stored")),
    routed: figure("routed", t("routed")),
    storageSoc: figure("storageSoc", t("widget.storageSoc"), "station-soc"),
    // §30, US-27 — три виджета со своими источниками. У CO₂ под цифрой стоит,
    // чей это коэффициент и когда опубликован: иначе цифра выглядела бы нашей
    // выдумкой, а она чужая и проверяемая.
    selfUse: figure("selfUse", t("widget.selfUse"), "station-self-use"),
    toGrid: figure("toGrid", t("widget.toGrid"), "station-to-grid"),
    forecast: figure("forecast", t("widget.forecast"), "station-generation-forecast"),
    savedCo2: (
      <div data-testid="station-saved-co2">
        {figure("savedCo2", t("widget.savedCo2"))}
        {overview.savedCo2 ? (
          <p className="mt-1 text-[11px] text-muted">
            {t("co2Source", {
              source: overview.savedCo2.source,
              date: overview.savedCo2.publishedAt,
              grams: overview.savedCo2.gramsPerKwh,
            })}
          </p>
        ) : (
          <p className="mt-1 text-[11px] text-muted">{t("co2NoFactor")}</p>
        )}
      </div>
    ),
    zonePrice: figure("zonePrice", t("widget.zonePrice"), "station-zone-price"),
    priceForecast: (
      <div className="rounded border border-hairline p-3" data-testid="station-forecast">
        <div className="text-[11px] uppercase tracking-[0.14em] text-muted">
          {t("widget.priceForecast")}
        </div>
        {forecast.length === 0 ? (
          <p className="mt-1 text-[13px] text-muted">{t("noForecast")}</p>
        ) : (
          <ul className="mt-1 text-[12px]">
            {forecast.slice(0, 6).map((f) => (
              <li key={f.intervalStart} className="flex justify-between">
                <span className="num text-muted">{f.intervalStart.slice(11, 16)}</span>
                <span className="num">{f.price.toFixed(4)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    ),
    generationChart: (
      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[13px] uppercase tracking-[0.14em] text-muted">{t("chart")}</h2>
          <nav className="flex gap-2 text-[13px]">
            {RANGES.map((r) => (
              <Link
                key={r}
                href={`/${locale}/me/listing/${companyId}/assets/${assetId}?range=${r}${
                  active.name ? `&layout=${encodeURIComponent(active.name)}` : ""
                }`}
                prefetch={false}
                className={`rounded border px-2 py-1 ${
                  r === range ? "border-accent text-accent" : "border-hairline text-muted"
                }`}
              >
                {t(`range.${r}`)}
              </Link>
            ))}
          </nav>
        </div>
        <GenerationChart series={series} emptyLabel={t("chartEmpty")} />
      </div>
    ),
    alerts: (
      <AssetAlerts
        alerts={alerts.map((a) => ({
          id: a.id,
          kind: a.kind,
          note: a.note,
          occurredAt: a.occurredAt.toISOString(),
          notified: a.notifiedAt != null,
        }))}
        labels={{
          title: t("alerts.title"),
          none: t("alerts.none"),
          notified: t("alerts.notified"),
          pending: t("alerts.pending"),
          notePlaceholder: t("alerts.notePlaceholder"),
          clear: t("alerts.clear"),
          kind: {
            TELEMETRY_ANOMALY: t("alerts.kind.TELEMETRY_ANOMALY"),
            LINK_LOST: t("alerts.kind.LINK_LOST"),
            SUSPENDED: t("alerts.kind.SUSPENDED"),
          },
        }}
      />
    ),
    equipment: (
      <div>
        <h2 className="mb-3 text-[13px] uppercase tracking-[0.14em] text-muted">
          {t("equipment")}
        </h2>
        <ul className="text-sm divide-y divide-hairline">
          {asset.apiKeys.length === 0 && <li className="py-2 text-muted">{t("noKeys")}</li>}
          {asset.apiKeys.map((key) => (
            <li key={key.id} className="flex justify-between py-2">
              <span>
                {key.label ?? "—"} <span className="num text-muted">{key.prefix}…</span>
              </span>
              <span className="num text-[12px] text-muted">
                {key.revokedAt
                  ? t("revoked")
                  : key.lastUsedAt
                    ? key.lastUsedAt.toISOString().slice(0, 16).replace("T", " ")
                    : t("neverUsed")}
              </span>
            </li>
          ))}
        </ul>

        {anomalies.length > 0 && (
          <ul className="mt-4 text-[13px] text-down space-y-1" data-testid="station-anomalies">
            {anomalies.map((a) => (
              <li key={a.intervalStart.toISOString()}>
                <span className="num">{a.intervalStart.toISOString().slice(0, 16).replace("T", " ")}</span>{" "}
                · {a.validationStatus}
                {a.validationNote && <> · {a.validationNote}</>}
              </li>
            ))}
          </ul>
        )}
      </div>
    ),
  };

  return (
    <div>
      <Link
        href={`/${locale}/me/listing/${companyId}/assets`}
        prefetch={false}
        className="text-[13px] text-muted underline hover:text-foreground"
      >
        ← {t("back")}
      </Link>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[11px] uppercase tracking-[0.18em] text-muted">{t("eyebrow")}</div>
          <h1 className="text-[28px] font-bold">{asset.name}</h1>
          <p className="text-[13px] text-muted">
            {asset.company.legalName} · {asset.gridZone.code} · {t("capacity")}{" "}
            <span className="num">{num(asset.capacityKw).toFixed(3)}</span> kW
          </p>
        </div>
        <StationLive
          channel={telemetryChannel(assetId)}
          labels={{ live: t("live"), offline: t("offline") }}
        />
      </div>

      {overview.stale && (
        <p
          data-testid="station-stale"
          className="mt-4 rounded border border-down/40 px-3 py-2 text-[13px] text-down"
        >
          {t("stale")}
        </p>
      )}

      {/* US-27 — the panel as its owner arranged it (§30). */}
      {layouts.length > 0 && (
        <nav className="mt-6 flex flex-wrap gap-2 text-[13px]" data-testid="layout-tabs">
          {layouts.map((l) => (
            <Link
              key={l.id}
              href={`/${locale}/me/listing/${companyId}/assets/${assetId}?range=${range}&layout=${encodeURIComponent(l.name)}`}
              prefetch={false}
              className={`rounded border px-2 py-1 ${
                l.name === active.name ? "border-accent text-accent" : "border-hairline text-muted"
              }`}
            >
              {l.name}
            </Link>
          ))}
        </nav>
      )}

      <section className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="widget-grid">
        {widgets.map(({ key, size }) => (
          <div key={key} className={size === "L" ? "col-span-2 md:col-span-4" : size === "M" ? "col-span-2" : ""}>
            {nodes[key]}
          </div>
        ))}
      </section>

      <DashboardEditor
        initial={widgets}
        initialName={active.name}
        catalogue={catalogue}
        widgetNames={widgetNames}
        sizes={[...WIDGET_SIZES]}
        labels={{
          title: t("panel.title"),
          help: t("panel.help"),
          name: t("panel.name"),
          add: t("panel.add"),
          remove: t("panel.remove"),
          up: t("panel.up"),
          down: t("panel.down"),
          size: t("panel.size"),
          save: t("panel.save"),
          saved: t("panel.saved"),
          delete: t("panel.delete"),
          makeDefault: t("panel.makeDefault"),
          newName: t("panel.newName"),
        }}
      />

      {storage && (
        <section className="mt-10">
          <StoragePanel
            data={{
              assetId,
              currency: storage.currency,
              planOn: storage.planOn,
              chargeBelowPrice: storage.chargeBelowPrice,
              dischargeAbovePrice: storage.dischargeAbovePrice,
              maxSocPct: storage.maxSocPct,
              reserveSocPct: storage.reserveSocPct,
              capacityKwh: storage.capacityKwh,
              storedKwh: storage.storedKwh,
              socPct: storage.socPct,
              releasableKwh: storage.releasableKwh,
              roomKwh: storage.roomKwh,
              bankedKwh: storage.bankedKwh,
              releasedKwh: storage.releasedKwh,
              soldKwh: storage.soldKwh,
              revenueNet: storage.revenueNet,
              expectedProfit: storage.plan.expectedProfit,
              chargeKwh: storage.plan.chargeKwh,
              dischargeKwh: storage.plan.dischargeKwh,
              priceSource: storage.priceSource,
              steps: storage.plan.steps.map((step) => ({
                at: step.at.toISOString(),
                price: step.price,
                action: step.action,
                kwh: step.kwh,
                socKwh: step.socKwh,
              })),
            }}
            labels={{
              title: t("storage.title"),
              intro: t("storage.intro"),
              stored: t("storage.stored"),
              releasable: t("storage.releasable"),
              room: t("storage.room"),
              banked: t("storage.banked"),
              released: t("storage.released"),
              revenue: t("storage.revenue"),
              expected: t("storage.expected"),
              planOn: t("storage.planOn"),
              chargeBelow: t("storage.chargeBelow"),
              dischargeAbove: t("storage.dischargeAbove"),
              maxSoc: t("storage.maxSoc"),
              save: t("storage.save"),
              saving: t("storage.saving"),
              saved: t("storage.saved"),
              planTitle: t("storage.planTitle"),
              hour: t("storage.hour"),
              price: t("storage.price"),
              action: t("storage.action"),
              kwh: t("storage.kwh"),
              soc: t("storage.soc"),
              noPlan: t("storage.noPlan"),
              source: {
                forecast: t("storage.source.forecast"),
                history: t("storage.source.history"),
                flat: t("storage.source.flat"),
                none: t("storage.source.none"),
              },
              actions: {
                charge: t("storage.actions.charge"),
                hold: t("storage.actions.hold"),
                discharge: t("storage.actions.discharge"),
              },
            }}
          />
        </section>
      )}

      <section className="mt-10">
        <AssetCardFields
          assetId={assetId}
          fields={card.fields.map((field) => ({
            key: field.key,
            label: field.label,
            valueType: field.valueType,
            unit: field.unit ?? null,
            options: [...(field.options ?? [])],
            required: Boolean(field.required),
          }))}
          values={card.values}
          labels={{
            title: t("card.title"),
            intro: t("card.intro"),
            empty: t("card.empty"),
            save: t("card.save"),
            saving: t("card.saving"),
            saved: t("card.saved"),
            yes: t("card.yes"),
            no: t("card.no"),
            notChosen: t("card.notChosen"),
            errors: {
              required: t("card.error.required"),
              notANumber: t("card.error.notANumber"),
              notAnInteger: t("card.error.notAnInteger"),
              notInOptions: t("card.error.notInOptions"),
              tooLong: t("card.error.tooLong"),
            },
          }}
        />
      </section>

      <section className="mt-10">
        <ThresholdAlerts
          zoneId={asset.gridZoneId}
          assetId={assetId}
          hasStorage={hasStorage}
          hasForecast={
            (asset.kind === "SOLAR" || asset.kind === "MIXED") &&
            asset.latitude != null &&
            asset.longitude != null
          }
          rules={rules.map((rule) => ({
            id: rule.id,
            kind: rule.kind,
            threshold: rule.kind.startsWith("PRICE")
              ? num(rule.threshold).toFixed(4)
              : num(rule.threshold).toFixed(0),
            subject: rule.zone?.code ?? rule.asset?.name ?? "—",
            firing: rule.firing,
            lastFiredAt: rule.events[0]?.occurredAt.toISOString() ?? null,
          }))}
          labels={{
            title: t("thresholds.title"),
            help: t("thresholds.help"),
            none: t("thresholds.none"),
            add: t("thresholds.add"),
            remove: t("thresholds.remove"),
            firing: t("thresholds.firing"),
            lastFired: t("thresholds.lastFired"),
            unitPrice: `${currency}/kWh`,
            unitPercent: t("thresholds.unitPercent"),
            kind: {
              PRICE_ABOVE: t("thresholds.kind.PRICE_ABOVE"),
              PRICE_BELOW: t("thresholds.kind.PRICE_BELOW"),
              SOC_ABOVE: t("thresholds.kind.SOC_ABOVE"),
              SOC_BELOW: t("thresholds.kind.SOC_BELOW"),
              GENERATION_BELOW_FORECAST: t("thresholds.kind.GENERATION_BELOW_FORECAST"),
            },
          }}
        />
      </section>
    </div>
  );
}

function Figure({
  label,
  value,
  unit,
  testId,
  big,
}: {
  label: string;
  value: string;
  unit: string;
  testId?: string;
  big?: boolean;
}) {
  return (
    <div className="rounded border border-hairline p-3">
      <div className="text-[11px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className={`num mt-1 ${big ? "text-[24px] font-semibold" : "text-[16px]"}`}>
        <span data-testid={testId}>{value}</span>
        <span className="ml-1 text-[12px] text-muted">{unit}</span>
      </div>
    </div>
  );
}
