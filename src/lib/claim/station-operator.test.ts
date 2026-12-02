import { describe, expect, it } from "vitest";
import { websiteFor } from "./station-operator";

// Чистая часть — откуда берётся домен сети. Остальное (поиск или создание
// сети) ходит в базу и проверяется интеграционно вместе со страницей заявки.
describe("websiteFor", () => {
  it("тег узла важнее справочника: его поставил тот, кто стоит рядом", () => {
    expect(websiteFor("Tesla", "https://tesla.sk")).toBe("https://tesla.sk");
  });

  it("без тега берёт домен из справочника крупных сетей", () => {
    expect(websiteFor("IONITY", null)).toBe("https://ionity.eu");
  });

  it("незнакомая сеть без тега остаётся без домена, а не с выдуманным", () => {
    expect(websiteFor("Петина зарядка", null)).toBeNull();
    expect(websiteFor("Петина зарядка", undefined)).toBeNull();
  });
});
