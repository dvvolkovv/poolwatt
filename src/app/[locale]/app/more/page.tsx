// Хаб «Моё» — доска плиток с разделами, которым не хватило места в нижней
// панели (§22 экраны 4, 5, 6, 7, 8, 10).
//
// До 2026-12-02 это был список текстовых ссылок со шевроном справа. Владелец
// прошёл кабинет с телефона и попросил: «никаких кнопок в виде ссылок, только
// плиточки», и всё содержимое по центру. Разделы те же, адреса те же, ключ
// `data-section` на месте — поменялась только разметка.

import { redirect } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { readShellContext } from "@/lib/mobile/shell-context";
import { moreSections, SECTION_GLYPH, SECTION_HREF } from "@/lib/mobile/tabs";
import { unreadTotal } from "@/lib/work/chat-service";
import { Screen } from "@/components/mobile/screen";
import { MobileBoard, MobileTile } from "@/components/mobile/mobile-board";

export const dynamic = "force-dynamic";

export default async function MorePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/app/more`);

  const t = await getTranslations("app.tabs");
  const tSections = await getTranslations("app.sections");
  const ctx = await readShellContext(session.user.id);
  const sections = moreSections(ctx);
  // §48 — сколько слов меня ждёт. Считается только для сотрудника и только
  // здесь: хаб открывают редко, а каждый экран — часто.
  const unread = ctx.isStaff ? await unreadTotal(session.user.id) : 0;

  return (
    <Screen title={t("more")}>
      <MobileBoard>
        {sections.map((section) => (
          <MobileTile
            key={section}
            href={`/${locale}/app${SECTION_HREF[section]}`}
            label={tSections(section)}
            glyph={SECTION_GLYPH[section]}
            section={section}
            badge={section === "chat" ? unread : null}
          />
        ))}
      </MobileBoard>
    </Screen>
  );
}
