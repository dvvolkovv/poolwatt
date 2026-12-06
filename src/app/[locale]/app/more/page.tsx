// Хаб «Моё» больше не существует: макет, принятый владельцем 2026-12-06,
// развёл его разделы по двум доскам — «найти» на вкладке зарядки и профиль за
// кругом в шапке. Адрес остался только затем, чтобы старая закладка и
// домашний экран, добавленный до перестройки, никуда не упали.

import { redirect } from "next/navigation";

export default async function MorePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  redirect(`/${locale}/app/profile`);
}
