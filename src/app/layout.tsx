import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Шрифты лежат в репозитории, а не берутся у Google на сборке.
//
// `next/font/google` скачивает их при каждой сборке, и примерно через раз
// загрузка с fonts.gstatic.com не удавалась: сборка падала с 49 ошибками
// «next/font/google queries have exactly one entry», к коду отношения не
// имеющими. Повторный запуск собирал — то есть каждый деплой был лотереей.
// Здесь latin-подмножества переменных начертаний (48 и 31 КБ), и сборка
// больше не зависит от чужой сети.
const inter = localFont({
  src: "./fonts/Inter-latin.woff2",
  weight: "300 900",
  style: "normal",
  variable: "--font-inter",
  display: "swap",
});

const jetbrains = localFont({
  src: "./fonts/JetBrainsMono-latin.woff2",
  weight: "400 700",
  style: "normal",
  variable: "--font-jetbrains",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Poolwatt — the open grid of household renewable power",
  description:
    "P2P marketplace where households contribute renewable electricity from their powerbanks. Live capacity, prices and provenance for every node on the grid.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      suppressHydrationWarning
      className={`${inter.variable} ${jetbrains.variable}`}
      data-theme="dark"
    >
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
