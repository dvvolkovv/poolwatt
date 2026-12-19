"use client";

// Экран 5 единого ТЗ — подтверждение старта: кнопка «Начать зарядку», срок
// расчёта и слово отказа.
//
// Ключ идемпотентности рождается здесь, в браузере: одно нажатие — один
// сеанс, даже если палец дрогнул и форма ушла дважды (критерий приёмки
// «двойное нажатие не создаёт две сессии»).
//
// Срок расчёта — 120 секунд из ТЗ. Протухший расчёт не подтверждается молча:
// страница перезапрашивает цену сама, и водитель видит новую, а не старую
// цифру под кнопкой.
//
// Подписи приходят готовыми строками, включая слова отказов: функцию из
// серверного компонента в клиентский не передать, а переводить в браузере
// значило бы держать второй словарь.

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { startRoamingSession, type RoamingFailure } from "@/app/[locale]/app/roaming/actions";

export type RoamingStartLabels = {
  start: string;
  /** Строка со `{seconds}`. */
  expires: string;
  failures: Partial<Record<RoamingFailure, string>>;
  failureFallback: string;
};

export function RoamingStartForm({
  evseId,
  connectorId,
  kwh,
  expiresAt,
  disabled,
  labels,
}: {
  evseId: string;
  connectorId: string;
  kwh: number;
  /** Срок расчёта в миллисекундах эпохи; `null` — расчёта нет вовсе. */
  expiresAt: number | null;
  /** Старт заведомо невозможен: причина уже написана выше кнопки. */
  disabled: boolean;
  labels: RoamingStartLabels;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<RoamingFailure | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  // Ключ держится в ref и читается только в обработчике: он должен пережить
  // второе нажатие, но не участвовать в отрисовке — иначе сервер и браузер
  // нарисуют разные ключи и гидратация разойдётся.
  const key = useRef<string>("");

  useEffect(() => {
    if (expiresAt === null) return;
    const tick = () => {
      const seconds = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
      setLeft(seconds);
      if (seconds === 0) router.refresh();
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt, router]);

  async function submit(formData: FormData) {
    setError(null);
    if (!key.current) key.current = crypto.randomUUID();
    formData.set("idempotencyKey", key.current);
    const out = await startRoamingSession(formData);
    if (out.ok) {
      startTransition(() => router.refresh());
      return;
    }
    setError(out.code);
  }

  return (
    <form action={(fd) => void submit(fd)} className="mt-4">
      <input type="hidden" name="evseId" value={evseId} />
      <input type="hidden" name="connectorId" value={connectorId} />
      <input type="hidden" name="kwh" value={kwh} />

      {left !== null && (
        <p className="text-[12px] text-muted" data-testid="roaming-quote-ttl">
          {labels.expires.replace("{seconds}", String(left))}
        </p>
      )}

      <button
        type="submit"
        disabled={disabled || pending}
        className="mt-3 w-full rounded-xl bg-accent px-4 py-3 text-[15px] font-medium text-black disabled:opacity-40"
        data-testid="roaming-start"
      >
        {labels.start}
      </button>

      {error && (
        <p className="mt-3 text-[13px] leading-snug text-muted" data-testid="roaming-start-error">
          {labels.failures[error] ?? labels.failureFallback}
        </p>
      )}
    </form>
  );
}
