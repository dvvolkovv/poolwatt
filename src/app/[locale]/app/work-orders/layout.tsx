// §47 — рабочие страницы сотрудника за вторым фактором.
//
// Сотрудник без включённого фактора входит (иначе приглашённый инженер не
// включил бы его ни разу), но работать не может: эта оболочка отправляет его
// на экран включения. Владельца сети и обычного водителя она не трогает —
// см. `src/lib/two-factor/staff-gate.ts`.

import { auth } from "@/lib/auth";
import { requireStaffTwoFactor } from "@/lib/two-factor/staff-gate";

export default async function StaffAreaLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const session = await auth();
  if (session?.user) await requireStaffTwoFactor(session.user.id, locale);
  return <>{children}</>;
}
