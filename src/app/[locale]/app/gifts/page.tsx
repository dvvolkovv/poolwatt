// §43 «в приложении показывается отдельно от основного баланса» — свой экран.
//
// До 2026-12-06 подарки были разделом внутри вкладки «Кошелёк». Вкладка ушла
// (макет: кошелёк — это главный экран), а подарки — не строка баланса: у них
// своя сеть, свой срок и свой код с наклейки, который вводят руками (§42).
// Поэтому экран, а плитка на главной печатает, сколько их живых.

import { redirect } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { readMyGifts } from "@/lib/marketing/grant-spend";
import { PromoCodeForm } from "@/components/marketing/promo-code-form";
import { Screen } from "@/components/mobile/screen";

export const dynamic = "force-dynamic";

export default async function MobileGifts({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/gifts`);
  }

  const t = await getTranslations("app.home");
  const tw = await getTranslations("app.wallet");
  const tg = await getTranslations("gifts");

  const gifts = await readMyGifts(session.user.id);

  return (
    <Screen title={t("gifts")} back={`/${locale}/app`}>
      <p className="mt-1 text-[12.5px] text-muted">{tw("giftsHelp")}</p>

      {/* §42 — код, который несёт наклейка на зарядке, вводится руками. */}
      <PromoCodeForm
        labels={{
          title: tg("codeTitle"),
          field: tg("codeField"),
          submit: tg("codeSubmit"),
          done: tg("codeDone", { network: "{network}" }),
        }}
      />

      {gifts.length === 0 ? (
        <p className="mt-6 text-[14px] text-muted" data-testid="gifts-empty">
          {t("giftsNone")}
        </p>
      ) : (
        <ul
          className="mt-4 divide-y divide-hairline rounded-2xl border border-hairline bg-card"
          data-testid="wallet-gifts"
        >
          {gifts.map((g) => (
            <li
              key={g.id}
              className="flex items-center justify-between px-4 py-3"
            >
              <div className="min-w-0">
                <div className="truncate text-[14px]">{g.networkName}</div>
                <div className="text-[12px] text-muted">
                  {tw("giftUntil")}{" "}
                  <span className="num">
                    {g.expiresAt.toISOString().slice(0, 10)}
                  </span>
                  {g.kind === "cashback" && ` · ${tw("giftCashback")}`}
                  {g.kind === "discount" &&
                    ` · ${tg("discountPct", { pct: g.discountPct ?? 0 })}`}
                  {g.kind === "booking" && ` · ${tg("booking")}`}
                </div>
              </div>
              <div className="num pl-3 text-[15px] text-accent">
                {g.kind === "booking" ? "—" : `${g.remainingKwh.toFixed(3)} kWh`}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Screen>
  );
}
