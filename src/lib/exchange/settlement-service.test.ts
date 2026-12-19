import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

// Решение владельца 2026-12-19: ни IBAN, ни банка, ни карты. Генератор номеров
// счетов, который стоял здесь вместо банка, удалён вместе с полями таблицы;
// сторож ниже следит, чтобы он не вернулся — выдуманный номер счёта означает
// деньги, посланные в никуда.
describe("settlement accounts hold no bank details (решение владельца 2026-12-19)", () => {
  const source = readFileSync(new URL("./settlement-service.ts", import.meta.url), "utf8");

  it("invents no account numbers", () => {
    for (const word of ["iban", "bic", "sepa", "generateIban"]) {
      expect(source.toLowerCase(), word).not.toContain(word.toLowerCase());
    }
  });

  it("exports nothing that looks like a bank number", () => {
    expect(source).not.toMatch(/export (async )?function \w*(Iban|Bic)\w*/);
  });
});
