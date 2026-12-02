// §15 «Авторизация: OAuth 2.0 для пользователей» — экран своих токенов.
// Открывается плиткой «Токены доступа» с доски аккаунта.

import { setRequestLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { SCOPES, listTokens } from "@/lib/api-tokens/token-service";
import { ApiTokensPanel } from "@/components/settings/api-tokens-panel";

export const dynamic = "force-dynamic";

export default async function ApiTokensPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/me/settings/api-tokens`);
  }

  const [tokens, t] = await Promise.all([
    listTokens(session.user.id),
    getTranslations("settings.apiTokens"),
  ]);

  return (
    <div>
      <h1 className="text-[26px] md:text-[32px] font-bold tracking-[-0.02em] mb-6">
        {t("title")}
      </h1>

      <ApiTokensPanel
        scopes={[...SCOPES]}
        tokens={tokens.map((token) => ({
          id: token.id,
          name: token.name,
          prefix: token.prefix,
          scopes: token.scopes,
          expiresAt: token.expiresAt?.toISOString() ?? null,
          lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
          revokedAt: token.revokedAt?.toISOString() ?? null,
        }))}
        labels={{
          body: t("body"),
          nameLabel: t("nameLabel"),
          namePlaceholder: t("namePlaceholder"),
          scopesLabel: t("scopesLabel"),
          expiryLabel: t("expiryLabel"),
          expiryPlaceholder: t("expiryPlaceholder"),
          mint: t("mint"),
          minting: t("minting"),
          shownOnce: t("shownOnce"),
          none: t("none"),
          revoke: t("revoke"),
          revoked: t("revoked"),
          lastUsed: t("lastUsed"),
          neverUsed: t("neverUsed"),
          expires: t("expires"),
          scope: Object.fromEntries(SCOPES.map((scope) => [scope, t(`scope.${scope}`)])),
        }}
      />
    </div>
  );
}
