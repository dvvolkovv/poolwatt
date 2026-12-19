"use client";

// Экран 4 единого ТЗ — сканер QR на чужой зарядке. Сам сканер общий
// (`QrScan`), а вид кода задаётся разбором: здесь ждут EVSE ID, а не код
// нашего разъёма.
//
// Найденный код не открывает зарядку сразу: сначала спрашивается каталог.
// «Это не код зарядки» и «такой зарядки у нас нет» — разные ответы водителю, и
// второй он должен получить до того, как вставит кабель.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { QrScan } from "./qr-scan";
import { parseEvseQr } from "@/lib/emsp/evse-qr";

export type RoamingScanLabels = {
  scan: string;
  scanning: string;
  manual: string;
  manualHint: string;
  submit: string;
  denied: string;
  notOurs: string;
  unknownEvse: string;
};

export function RoamingScan({ locale, labels }: { locale: string; labels: RoamingScanLabels }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [unknown, setUnknown] = useState(false);

  async function open(evseId: string) {
    setUnknown(false);
    const res = await fetch(`/api/v1/charging/evse/${encodeURIComponent(evseId)}`);
    if (!res.ok) {
      setUnknown(true);
      return;
    }
    const body = (await res.json()) as { location: { id: string } };
    startTransition(() => router.push(`/${locale}/app/roaming/l/${body.location.id}`));
  }

  return (
    <div>
      <QrScan<string>
        labels={labels}
        parse={(raw) => {
          const parsed = parseEvseQr(raw);
          return parsed.ok ? parsed.evseId : null;
        }}
        onCode={(evseId) => {
          void open(evseId);
        }}
      />
      {unknown && (
        <p className="mt-3 text-[13px] leading-snug text-muted" data-testid="roaming-scan-unknown">
          {labels.unknownEvse}
        </p>
      )}
      {pending && <p className="mt-3 text-[13px] text-muted">…</p>}
    </div>
  );
}
