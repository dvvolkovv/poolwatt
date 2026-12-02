"use client";

// Вкладка «Зарядка», когда сеанса нет.
//
// Порядок на экране поменялся 2026-12-02 по просьбе владельца: «когда мы
// заходим в кабинет, если мы нажимаем кнопочку „зарядиться“, то мы сразу же
// видим список зарядных станций». Значит первым идёт список ближайших, а не
// кнопка сканера: список отвечает на вопрос «куда ехать», а сканер нужен
// только тому, кто уже стоит у станции — и он у неё, а не в дороге.
//
// Переключатель «Список / Карта» стоит над списком: карта — тот же набор
// станций точками (§27).

import { QrScan, type QrScanLabels } from "./qr-scan";
import { StationList, type StationListLabels } from "./station-list";
import { ViewSwitch } from "./view-switch";
import type { RouteLabels } from "@/components/route-sheet";
import type { ConnectorCode } from "@/lib/exchange/qr-code";
import { useRouter } from "next/navigation";

export function ChargeEntry({
  locale,
  labels,
  listLabels,
  routeLabels,
  switchLabels,
}: {
  locale: string;
  labels: QrScanLabels;
  listLabels: StationListLabels;
  routeLabels: RouteLabels;
  switchLabels: { list: string; map: string };
}) {
  const router = useRouter();

  function open(code: ConnectorCode) {
    const query = new URLSearchParams({ p: code.pointId });
    if (code.connectorId) query.set("c", code.connectorId);
    router.push(`/${locale}/app/charge/start?${query}`);
  }

  return (
    <div>
      <ViewSwitch
        current="list"
        listHref={`/${locale}/app/charge`}
        mapHref={`/${locale}/app/map`}
        labels={switchLabels}
      />
      <StationList locale={locale} labels={listLabels} routeLabels={routeLabels} />
      <div className="mt-8">
        <QrScan labels={labels} onCode={open} />
      </div>
    </div>
  );
}
