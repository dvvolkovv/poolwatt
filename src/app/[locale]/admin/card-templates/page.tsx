// Поля карточек объектов по типам источника (этап 0 единого ТЗ).
//
// Это то самое «новый тип источника заводится в админке»: поле, заведённое
// здесь, появляется в карточке объекта у производителя без выкладки. Биржа,
// оракул и диспетчер эти поля не читают — для них правда в колонках `Asset`.

import { getTranslations, setRequestLocale } from "next-intl/server";
import type { AssetKind } from "@prisma/client";

import { CardTemplateTable } from "@/components/admin/card-template-forms";
import { readCardTemplateRows } from "@/lib/core/card-template-service";

export const dynamic = "force-dynamic";

const KINDS: AssetKind[] = [
  "SOLAR",
  "WIND",
  "BIOGAS",
  "GEOTHERMAL",
  "HYDRO",
  "STORAGE",
  "HOUSEHOLD",
  "MIXED",
];

export default async function CardTemplatesPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const t = await getTranslations("cardTemplates");
  const tKind = await getTranslations("cabinet.listing.assets.kind");

  const byKind = await Promise.all(
    KINDS.map(async (kind) => ({ kind, fields: await readCardTemplateRows(kind) })),
  );

  const labels = {
    add: t("add"),
    adding: t("adding"),
    remove: t("remove"),
    key: t("key"),
    label: t("label"),
    valueType: t("valueType"),
    unit: t("unit"),
    options: t("options"),
    optionsHint: t("optionsHint"),
    required: t("required"),
    empty: t("empty"),
    typeNames: {
      TEXT: t("type.TEXT"),
      NUMBER: t("type.NUMBER"),
      INTEGER: t("type.INTEGER"),
      BOOLEAN: t("type.BOOLEAN"),
      SELECT: t("type.SELECT"),
    },
  };

  return (
    <div>
      <h1 className="text-[22px] font-semibold">{t("title")}</h1>
      <p className="mb-8 mt-1 max-w-[90ch] text-[13px] text-muted">{t("intro")}</p>

      {byKind.map(({ kind, fields }) => (
        <section key={kind} className="mb-10">
          <h2 className="mb-3 text-[16px] font-semibold">{tKind(kind)}</h2>
          <CardTemplateTable
            kind={kind}
            rows={fields.map((field) => ({
              id: field.id,
              key: field.key,
              label: field.label,
              valueType: field.valueType,
              unit: field.unit,
              options: field.options,
              required: field.required,
              position: field.position,
            }))}
            labels={labels}
          />
        </section>
      ))}
    </div>
  );
}
