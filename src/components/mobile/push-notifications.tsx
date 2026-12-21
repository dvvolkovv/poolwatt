"use client";

// §25 — уведомления на этом телефоне: авария, наряд, конец зарядки, бронь.
//
// Кнопка сама ничего не решает: разрешение даёт человек системе, токен выдаёт
// провайдер, а наш сервер только запоминает, куда слать. Токен не попадает ни в
// экран, ни в ответ метода — им шлют уведомления от нашего имени.
//
// **В обычном браузере кнопки нет.** Токен устройства выдаёт только оболочка
// приложения (плагин Capacitor); веб-страница его получить не может, и
// обещать уведомления там было бы неправдой. Поэтому в браузере экран честно
// говорит, где уведомления работают, и не предлагает ничего включить.

import { useEffect, useState } from "react";

export type PushLabels = {
  title: string;
  enable: string;
  enabling: string;
  none: string;
  off: string;
  added: string;
  webOnly: string;
  denied: string;
  why: string;
};

type Device = {
  id: string;
  platform: "IOS" | "ANDROID" | "WEB";
  deviceName: string | null;
  createdAt: string;
  lastSeenAt: string;
};

/** Плагин оболочки, если страница открыта в приложении. */
type PushPlugin = {
  requestPermissions: () => Promise<{ receive: string }>;
  register: () => Promise<void>;
  addListener: (
    event: string,
    handler: (value: { value?: string; error?: string }) => void,
  ) => Promise<{ remove: () => void }> | { remove: () => void };
};

type CapacitorWindow = Window & {
  Capacitor?: {
    getPlatform?: () => string;
    isNativePlatform?: () => boolean;
    Plugins?: { PushNotifications?: PushPlugin };
  };
};

function pluginOf(): PushPlugin | null {
  if (typeof window === "undefined") return null;
  return (window as CapacitorWindow).Capacitor?.Plugins?.PushNotifications ?? null;
}

function platformOf(): "IOS" | "ANDROID" | "WEB" {
  if (typeof window === "undefined") return "WEB";
  const name = (window as CapacitorWindow).Capacitor?.getPlatform?.() ?? "web";
  if (name === "ios") return "IOS";
  if (name === "android") return "ANDROID";
  return "WEB";
}

export function PushNotifications({ labels }: { labels: PushLabels }) {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [inApp, setInApp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Всё состояние ставится из асинхронной ветки: синхронный setState в теле
    // эффекта заставляет React перерисовывать дерево дважды подряд.
    fetch("/api/v1/push/tokens")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        setInApp(pluginOf() !== null);
        setDevices(data?.devices ?? []);
      })
      .catch(() => {
        setInApp(pluginOf() !== null);
        setDevices([]);
      });
  }, []);

  async function enable() {
    const plugin = pluginOf();
    if (!plugin) return;

    setBusy(true);
    setError(null);
    try {
      const permission = await plugin.requestPermissions();
      if (permission.receive !== "granted") {
        setError(labels.denied);
        return;
      }

      // Токен приходит событием, а не ответом: система выдаёт его асинхронно.
      const token = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(labels.denied)), 15_000);
        void plugin.addListener("registration", (value) => {
          clearTimeout(timer);
          if (value.value) resolve(value.value);
          else reject(new Error(labels.denied));
        });
        void plugin.addListener("registrationError", () => {
          clearTimeout(timer);
          reject(new Error(labels.denied));
        });
        void plugin.register();
      });

      const saved = await fetch("/api/v1/push/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          platform: platformOf(),
          deviceName: navigator.userAgent.slice(0, 80),
          locale: document.documentElement.lang || undefined,
        }),
      });
      if (!saved.ok) throw new Error(labels.denied);

      const list = await fetch("/api/v1/push/tokens").then((r) => r.json());
      setDevices(list.devices ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : labels.denied);
    } finally {
      setBusy(false);
    }
  }

  async function turnOff(id: string) {
    const res = await fetch(`/api/v1/push/tokens/${id}`, { method: "DELETE" });
    if (res.ok) setDevices((cur) => (cur ?? []).filter((d) => d.id !== id));
  }

  return (
    <section className="mt-6" data-testid="push-notifications">
      <h2 className="text-[12px] uppercase tracking-[0.16em] text-muted">{labels.title}</h2>

      {devices && devices.length > 0 ? (
        <ul className="mt-2 divide-y divide-hairline rounded-lg border border-hairline bg-card">
          {devices.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-3">
              <span className="min-w-0">
                <span className="block truncate text-[14px]">{d.deviceName ?? d.platform}</span>
                <span className="block text-[12px] text-muted">
                  {`${labels.added} ${new Date(d.createdAt).toLocaleDateString()}`}
                </span>
              </span>
              <button
                type="button"
                onClick={() => turnOff(d.id)}
                data-testid="push-off"
                className="rounded-full border border-hairline px-3 py-1.5 text-[12px] uppercase tracking-wider text-muted"
              >
                {labels.off}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-[13px] text-muted">{labels.none}</p>
      )}

      {inApp ? (
        <button
          type="button"
          onClick={enable}
          disabled={busy}
          data-testid="push-enable"
          className="mt-3 w-full rounded-full border border-hairline py-3 text-[13px] font-semibold uppercase tracking-[0.18em] disabled:opacity-50"
        >
          {busy ? labels.enabling : labels.enable}
        </button>
      ) : (
        <p className="mt-3 text-[13px] text-muted" data-testid="push-web-only">
          {labels.webOnly}
        </p>
      )}

      {error ? <p className="mt-2 text-[13px] text-danger">{error}</p> : null}
      <p className="mt-2 text-[12px] leading-relaxed text-muted">{labels.why}</p>
    </section>
  );
}
