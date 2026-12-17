// Что из ошибки можно показать снаружи — ревью 7b (dex-53, 16.12), Б10.
//
// Сообщение ошибки Prisma несёт имена таблиц, аргументы запроса и куски
// данных; клиенту и форме админки оно не показывается. Доменные ошибки
// сервисов («A plan needs a name») — показываются как раньше: их и пишут для
// человека.

/** Ошибка клиента базы — по имени класса, без импорта @prisma/client. */
export function isDatabaseError(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" && name.startsWith("PrismaClient");
}

/** Текст для человека: доменное сообщение — как есть, ошибка базы — общий текст. */
export function publicErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error) || isDatabaseError(error)) return fallback;
  return error.message;
}

/** Что из ошибки в лог: имя и код, без текста. */
export function errorForLog(error: unknown): { name: string; code: string | null } {
  const e = error as { name?: unknown; code?: unknown } | null;
  return {
    name: typeof e?.name === "string" ? e.name : typeof error,
    code: typeof e?.code === "string" || typeof e?.code === "number" ? String(e.code) : null,
  };
}
