// Staff of one network — ТЗ §47, US-47.

import { setRequestLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { readStaff } from "@/lib/staff/staff-view";
import { StaffTable } from "@/components/staff/staff-table";
import { CrewEditor } from "@/components/work/crew-editor";
import { readCrews } from "@/lib/work/crew-service";

export const dynamic = "force-dynamic";

export default async function StaffPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/me/charger-operator/${id}/staff`);
  }

  // §47 — состав сети отдаёт только владелец; правило живёт в `readStaff`,
  // им же отвечает `GET /v1/charger-operators/{id}/employees`.
  const view = await readStaff(id, { id: session.user.id, role: session.user.role });
  if (!view) notFound();
  const { operator, employees, roles, points } = view;

  const t = await getTranslations("staff");
  const tc = await getTranslations("crews");

  const crews = await readCrews(id, session.user.id);

  return (
    <div>
      <Link
        href={`/${locale}/me/charger-operator/${id}`}
        prefetch={false}
        className="text-[13px] text-muted underline hover:text-foreground"
      >
        ← {operator.displayName}
      </Link>

      <div className="mt-4 text-[11px] uppercase tracking-[0.18em] text-muted">
        {t("eyebrow")}
      </div>
      <h1 className="mb-6 text-[28px] font-bold">{t("title")}</h1>
      <p className="mb-6 max-w-[80ch] text-[13px] text-muted">{t("help")}</p>

      <StaffTable
        operatorId={id}
        employees={employees}
        roles={roles}
        points={points}
        labels={{
          invite: t("invite"),
          username: t("username"),
          role: t("role"),
          scope: t("scope"),
          wholeNetwork: t("wholeNetwork"),
          add: t("add"),
          save: t("save"),
          remove: t("remove"),
          empty: t("empty"),
          permissions: t("permissions"),
          roleNames: Object.fromEntries(
            roles.map((r) => [r.name, t(`roleName.${r.name}`)]),
          ),
        }}
      />

      <CrewEditor
        operatorId={id}
        crews={crews ?? []}
        engineers={employees
          // §48 подбирает только тех, кому роль §47 разрешает работать наряд.
          .filter((e) => e.permissions.includes("workorders.write"))
          .map((e) => ({ id: e.id, username: e.username, regions: e.regions }))}
        labels={{
          title: tc("title"),
          help: tc("help"),
          add: tc("add"),
          name: tc("name"),
          regions: tc("regions"),
          regionsHint: tc("regionsHint"),
          members: tc("members"),
          lead: tc("lead"),
          addMember: tc("addMember"),
          remove: tc("remove"),
          empty: tc("empty"),
          wholeNetwork: tc("wholeNetwork"),
          save: tc("save"),
          employeeRegions: tc("employeeRegions"),
        }}
      />
    </div>
  );
}
