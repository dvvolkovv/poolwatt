// Модули ядра (этап 0 единого ТЗ): что включено, где и у кого.
//
// Выключатели были, но увидеть их можно было только в `.env.local` на
// сервере: страница отвечает на вопрос «включено ли это у нас», не заходя в
// оболочку. Правила отсюда не меняются — страну и роль открывает владелец
// переменной окружения, за которой стоит договор, а не кнопка в панели.

import { getTranslations, setRequestLocale } from "next-intl/server";

import { moduleStatusList, type ModuleState } from "@/lib/core/modules";

export const dynamic = "force-dynamic";

const STATE_STYLE: Record<ModuleState, string> = {
  open: "text-emerald-400",
  gateClosed: "text-amber-400",
  notBuilt: "text-muted",
};

export default async function AdminModulesPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const t = await getTranslations("adminModules");
  const modules = moduleStatusList();

  return (
    <div>
      <h1 className="text-[22px] font-semibold">{t("title")}</h1>
      <p className="mb-6 mt-1 max-w-[90ch] text-[13px] text-muted">{t("intro")}</p>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[52rem] text-[13px]" data-testid="core-modules">
          <thead>
            <tr className="border-b border-hairline text-left text-[11px] uppercase tracking-[0.14em] text-muted">
              <th className="py-2 pr-4">{t("module")}</th>
              <th className="py-2 pr-4">{t("stage")}</th>
              <th className="py-2 pr-4">{t("state")}</th>
              <th className="py-2 pr-4">{t("countries")}</th>
              <th className="py-2 pr-4">{t("roles")}</th>
              <th className="py-2">{t("switchKey")}</th>
            </tr>
          </thead>
          <tbody>
            {modules.map((item) => (
              <tr key={item.key} className="border-b border-hairline align-top">
                <td className="py-2 pr-4">{t(`names.${item.key}`)}</td>
                <td className="num py-2 pr-4">{item.stage}</td>
                <td className={`py-2 pr-4 ${STATE_STYLE[item.state]}`}>
                  {t(item.state)}
                </td>
                <td className="py-2 pr-4">
                  {item.countries.length > 0 ? (
                    item.countries.join(", ")
                  ) : (
                    <span className="text-muted">{t("everywhere")}</span>
                  )}
                </td>
                <td className="py-2 pr-4">
                  {item.roles.length > 0 ? (
                    item.roles.join(", ")
                  ) : (
                    <span className="text-muted">{t("everyone")}</span>
                  )}
                </td>
                <td className="py-2 font-mono text-[11px] text-muted">
                  MODULE_
                  {item.key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase()}_*
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="mt-6 max-w-[90ch] text-[12px] text-muted">{t("howTo")}</p>
    </div>
  );
}
