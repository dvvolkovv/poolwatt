import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("GET /v1/charging/openapi", () => {
  it("отдаёт документ контракта", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toContain("/v1/charging/locations");
  });

  it("входа не требует: контракт — не секрет", async () => {
    // Маршрут не зовёт ни `auth`, ни `sessionUser` — иначе этот случай упал бы
    // на отсутствии сеанса в тестовой среде.
    expect((await GET()).status).toBe(200);
  });
});
