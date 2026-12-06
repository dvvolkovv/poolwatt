"use client";

// §22.9, US-20 «старт по QR». Камера через getUserMedia и разбор кадра
// `jsqr` — без нативного плагина, поэтому одинаково работает в оболочке
// Capacitor на обеих платформах и в обычном браузере.
//
// Ручной ввод кода — не костыль: у станции бывает темно, наклейка бывает
// мутной, а код под QR напечатан словами. Он же единственный путь на
// устройстве без камеры.

import { useCallback, useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { parseConnectorCode, type ConnectorCode } from "@/lib/exchange/qr-code";

export type QrScanLabels = {
  scan: string;
  scanning: string;
  manual: string;
  manualHint: string;
  submit: string;
  denied: string;
  notOurs: string;
  /**
   * Подписи плиточного вида (макет 2026-12-06): «на разъёме», «Ввести код»,
   * «6 знаков». Необязательны — экран перевода зовёт тот же сканер, и плитки
   * ему не нужны.
   */
  scanHint?: string;
  manualShort?: string;
  manualDigits?: string;
};

/**
 * Сканер общий по виду кода: на зарядке он читает разъём, на переводе — ник
 * получателя. Разбор приходит снаружи, потому что «это не код Poolwatt»
 * зависит от того, какой код здесь ждут.
 */
export function QrScan<T>({
  labels,
  onCode,
  parse = parseConnectorCode as unknown as (raw: string) => T | null,
}: {
  labels: QrScanLabels;
  onCode: (code: T) => void;
  parse?: (raw: string) => T | null;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  // Поле кода открывается плиткой: макет держит на экране два равных действия,
  // а не кнопку с полем под ней.
  const [manualOpen, setManualOpen] = useState(false);
  // Плиточный вид включают подписи, которые его требуют: экран перевода зовёт
  // тот же сканер и ждёт от него кнопку с полем под ней, а не две плитки.
  const asTiles = Boolean(labels.manualShort || labels.scanHint);

  // Обработчик держим в ref: иначе новый рендер родителя снимает камеру и
  // поднимает её заново, а это секунда черноты на каждый кадр состояния.
  const handler = useRef(onCode);
  useEffect(() => {
    handler.current = onCode;
  }, [onCode]);
  const parser = useRef(parse);
  useEffect(() => {
    parser.current = parse;
  }, [parse]);

  useEffect(() => {
    if (!scanning) return;

    let stream: MediaStream | null = null;
    let frame: number | null = null;
    let stopped = false;
    const canvas = document.createElement("canvas");

    function tick() {
      if (stopped) return;
      const video = videoRef.current;
      if (!video || video.readyState < video.HAVE_CURRENT_DATA) {
        frame = requestAnimationFrame(tick);
        return;
      }
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx || canvas.width === 0) {
        frame = requestAnimationFrame(tick);
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(image.data, image.width, image.height);
      if (found) {
        const parsed = parser.current(found.data);
        if (parsed) {
          stopped = true;
          setScanning(false);
          handler.current(parsed);
          return;
        }
        // Чужой QR не ошибка камеры: говорим и продолжаем искать.
        setError(labels.notOurs);
      }
      frame = requestAnimationFrame(tick);
    }

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        tick();
      } catch {
        setError(labels.denied);
        setScanning(false);
      }
    })();

    return () => {
      stopped = true;
      if (frame != null) cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [scanning, labels.denied, labels.notOurs]);

  const submitManual = useCallback(() => {
    const parsed = parser.current(manual);
    if (!parsed) {
      setError(labels.notOurs);
      return;
    }
    setError(null);
    handler.current(parsed);
  }, [manual, labels.notOurs]);

  return (
    <div data-testid="qr-scan">
      {scanning ? (
        <div className="relative">
          <video
            ref={videoRef}
            playsInline
            muted
            className="aspect-square w-full rounded-lg bg-black object-cover"
          />
          <span className="absolute inset-x-0 bottom-2 text-center text-[13px] text-muted">
            {labels.scanning}
          </span>
        </div>
      ) : asTiles ? (
        // Две плитки во всю ширину: сканер и код руками. Макет 2026-12-06
        // держит правило «никаких кнопок в виде ссылок, только плитки», и
        // главное действие экрана — единственное янтарное пятно.
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setScanning(true);
            }}
            className="flex min-h-[108px] min-w-0 flex-col items-center justify-center
                       gap-1.5 rounded-2xl border border-accent bg-accent px-3 py-3
                       text-center text-accent-foreground"
            data-testid="qr-start"
          >
            <span aria-hidden className="text-[26px] leading-none">
              ▦
            </span>
            <span className="text-[14px] font-semibold leading-tight">
              {labels.scan}
            </span>
            {labels.scanHint && (
              <span className="text-[11px] leading-tight opacity-70">
                {labels.scanHint}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setManualOpen((v) => !v)}
            aria-expanded={manualOpen}
            className="flex min-h-[108px] min-w-0 flex-col items-center justify-center
                       gap-1.5 rounded-2xl border border-hairline bg-card px-3 py-3
                       text-center"
            data-testid="qr-manual-open"
          >
            <span aria-hidden className="text-[26px] leading-none text-accent">
              ⌨
            </span>
            <span className="text-[14px] font-semibold leading-tight text-muted-strong">
              {labels.manualShort ?? labels.manual}
            </span>
            {labels.manualDigits && (
              <span className="text-[11px] leading-tight text-muted">
                {labels.manualDigits}
              </span>
            )}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setError(null);
            setScanning(true);
          }}
          className="w-full rounded-lg bg-accent px-4 py-4 text-[16px] font-medium text-accent-foreground"
          data-testid="qr-start"
        >
          {labels.scan}
        </button>
      )}

      <div
        className={
          !asTiles || manualOpen || scanning ? "mt-5" : "hidden"
        }
      >
        <label
          className="text-[12px] uppercase tracking-[0.16em] text-muted"
          htmlFor="qr-manual"
        >
          {labels.manual}
        </label>
        <p className="mt-1 text-[12px] text-muted">{labels.manualHint}</p>
        <div className="mt-2 flex gap-2">
          <input
            id="qr-manual"
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="min-w-0 flex-1 rounded-lg border border-hairline bg-card px-3 py-3 text-[15px]"
            data-testid="qr-manual"
          />
          <button
            type="button"
            onClick={submitManual}
            className="rounded-lg border border-hairline px-4 py-3 text-[15px]"
            data-testid="qr-manual-submit"
          >
            {labels.submit}
          </button>
        </div>
      </div>

      {error && (
        <p className="mt-3 text-[13px] text-down" data-testid="qr-error">
          {error}
        </p>
      )}
    </div>
  );
}
