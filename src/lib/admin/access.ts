// Кто имеет право на панель §9 — по базе, а не по куке входа.
//
// Роль попадает в токен сессии один раз, при входе (`jwt` в `lib/auth.ts`),
// и живёт там тридцать дней. Человек, которому роль оператора выдали уже
// после входа, видел бы 404 на каждой странице панели и ни одной плитки в
// кабинете — до следующего входа, о котором никто не предупреждает.

import { cache } from "react";
import { prisma } from "@/lib/prisma";

// `cache` — чтобы один запрос страницы не спрашивал роль четыре раза: шапка,
// подвал, кабинет и панель зовут эту функцию независимо друг от друга.
export const isPlatformOperator = cache(
  async (userId: string): Promise<boolean> => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    return user?.role === "ADMIN";
  },
);
