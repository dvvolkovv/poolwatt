// GET /v1/charging/openapi — сам документ контракта «приложение ↔ бэкенд»
// (этап 1 единого ТЗ, результат 2). Ничего не меняет и входа не требует:
// партнёру нужна ссылка, а не просьба склонировать репозиторий, и секретов в
// описании контракта нет.
//
// Документ лежит файлом в `docs/integration/`, а не собирается кодом: его
// читают люди и генераторы клиентов, и он должен быть одним и тем же в
// репозитории и по адресу. Сторож `src/lib/ops/charging-openapi.test.ts`
// держит его в согласии с живыми маршрутами.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const dynamic = "force-dynamic";

const DOC = join(process.cwd(), "docs/integration/charging-openapi.json");

/** Читается один раз на процесс: файл меняется только с выкладкой. */
let cached: string | null = null;

export async function GET() {
  if (cached === null) {
    cached = await readFile(DOC, "utf8");
  }
  return new Response(cached, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}
