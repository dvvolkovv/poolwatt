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
  /** Доска «найти» — рисуется страницей и встаёт между сканером и списком. */
  board,
  boardLabel,
  nearbyLabel,
}: {
  locale: string;
  labels: QrScanLabels;
  listLabels: StationListLabels;
  routeLabels: RouteLabels;
  switchLabels: { list: string; map: string };
  board?: React.ReactNode;
  boardLabel?: React.ReactNode;
  nearbyLabel?: React.ReactNode;
}) {
  const router = useRouter();

  function open(code: ConnectorCode) {
    const query = new URLSearchParams({ p: code.pointId });
    if (code.connectorId) query.set("c", code.connectorId);
    router.push(`/${locale}/app/charge/start?${query}`);
  }

  // Порядок экрана по макету 2026-12-06: сканер первым — он главное действие
  // того, кто уже стоит у станции; потом доска «найти»; потом что рядом.
  //
  // До 2026-12-06 первым шёл список: владелец просил в 2026-12-02, чтобы
  // «зарядиться» сразу показывало станции. Список и теперь на экране без
  // всякого нажатия, просто ниже двух плиток.
  return (
    <div>
      <QrScan labels={labels} onCode={open} />
      {board && (
        <>
          {boardLabel}
          {board}
        </>
      )}
      {nearbyLabel}
      <ViewSwitch
        current="list"
        listHref={`/${locale}/app/charge`}
        mapHref={`/${locale}/app/map`}
        labels={switchLabels}
      />
      <StationList locale={locale} labels={listLabels} routeLabels={routeLabels} />
    </div>
  );
}
