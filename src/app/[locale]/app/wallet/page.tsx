// Вкладки «Кошелёк» больше нет: макет, принятый владельцем 2026-12-06,
// сложил кошелёк в главный экран. Адрес остался затем, чтобы не упали старые
// закладки, ярлык на домашнем экране и ссылки из писем; фильтр истории
// переносится вместе с человеком.
//
// Чеки живут глубже (`/app/wallet/receipts/<id>`) и никуда не переезжали: у
// документа свой постоянный адрес, и ломать его нельзя.

import { redirect } from "next/navigation";

export default async function WalletScreen({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ kind?: string }>;
}) {
  const { locale } = await params;
  const { kind } = await searchParams;
  redirect(kind ? `/${locale}/app?kind=${encodeURIComponent(kind)}` : `/${locale}/app`);
}
