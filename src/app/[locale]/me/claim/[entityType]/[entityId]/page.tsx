import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resolveStationOperator } from "@/lib/claim/station-operator";
import { ClaimForm } from "./claim-form";

type Props = {
  params: Promise<{ locale: string; entityType: string; entityId: string }>;
};

export default async function ClaimPage({ params }: Props) {
  const { locale, entityType, entityId } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/me/claim/${entityType}/${entityId}`);
  }

  // §27 — заявка на станцию OpenStreetMap. Своего права у пина нет: право
  // есть у сети, которой он принадлежит по тегам, поэтому заявка приводит к
  // ней и дальше идёт обычным порядком (`station-operator.ts`).
  if (entityType === "STATION") {
    const resolved = await resolveStationOperator(entityId);
    if (resolved.ok) {
      redirect(`/${locale}/me/claim/CHARGER_OPERATOR/${resolved.operatorId}`);
    }
    // Станции нет или за ней нет никакой сети — заявлять нечего.
    if (resolved.reason !== "no-domain") notFound();

    // Сеть есть, домена у неё нет. Объявить домен самому нельзя: тогда «эта
    // станция моя» про Tesla мог бы сказать любой со своим доменом. Пусть
    // разбирает поддержка.
    const tNoDomain = await getTranslations("claim");
    return (
      <div className="mx-auto max-w-[560px] px-6 py-12">
        <h1 className="mb-2 text-2xl font-bold">
          {tNoDomain("title", { name: resolved.displayName ?? "" })}
        </h1>
        <p className="text-sm text-down" data-testid="claim-no-domain">
          {tNoDomain("noWebsiteFallback")}
        </p>
        <Link
          href={`/${locale}/me/tickets`}
          className="mt-4 inline-flex items-center justify-center rounded-xl border border-hairline px-5 py-3 text-center text-[13px] font-semibold uppercase tracking-[0.12em]"
          data-testid="claim-support"
        >
          {tNoDomain("askSupport")}
        </Link>
      </div>
    );
  }

  let entity:
    | { id: string; displayName: string; website: string | null; claimedById: string | null; publicPath: string }
    | null = null;

  if (entityType === "PRODUCER") {
    const producer = await prisma.producer.findUnique({
      where: { id: entityId },
      include: { profile: true },
    });
    if (producer) {
      entity = {
        id: producer.id,
        displayName: producer.displayName,
        website: producer.profile?.website ?? null,
        claimedById: producer.claimedById,
        publicPath: `/${locale}/p/${producer.handle}`,
      };
    }
  } else if (entityType === "CHARGER_OPERATOR") {
    const op = await prisma.chargerOperator.findUnique({
      where: { id: entityId },
      select: { id: true, displayName: true, websiteUrl: true, claimedById: true },
    });
    if (op) {
      entity = {
        id: op.id,
        displayName: op.displayName,
        website: op.websiteUrl,
        claimedById: op.claimedById,
        publicPath: `/${locale}/navigator`,
      };
    }
  } else {
    notFound();
  }

  if (!entity) notFound();
  if (entity.claimedById) redirect(entity.publicPath);

  const t = await getTranslations("claim");

  return (
    <div className="max-w-[560px] mx-auto px-6 py-12">
      <h1 className="text-2xl font-bold mb-2">{t("title", { name: entity.displayName })}</h1>
      <p className="text-sm text-muted mb-6">{t("instructions")}</p>
      {entity.website ? (
        <ClaimForm
          entityType={entityType as "PRODUCER" | "CHARGER_OPERATOR"}
          entityId={entity.id}
          locale={locale}
          website={entity.website}
          labels={{
            email: t("emailLabel"),
            submit: t("submitLabel"),
            domainHint: t("domainHint", { website: entity.website }),
          }}
        />
      ) : (
        <>
          {/* Домена у сети нет ни в тегах узла, ни в нашем справочнике.
              Объявить его самому нельзя: тогда «эта станция моя» мог бы
              сказать про Tesla кто угодно со своим доменом. Разбирает
              поддержка. */}
          <p className="text-sm text-down">{t("noWebsiteFallback")}</p>
          <Link
            href={`/${locale}/me/tickets`}
            className="mt-4 inline-flex items-center justify-center rounded-xl border border-hairline px-5 py-3 text-center text-[13px] font-semibold uppercase tracking-[0.12em]"
            data-testid="claim-support"
          >
            {t("askSupport")}
          </Link>
        </>
      )}
    </div>
  );
}
