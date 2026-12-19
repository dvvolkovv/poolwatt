import { describe, expect, it } from "vitest";
import { resolveMarkup } from "./markup";

describe("resolveMarkup", () => {
  it("наценки по умолчанию нет ни одной: ноль тоже цена", () => {
    expect(resolveMarkup({ country: "SK", operatorId: "SK*ABC", stationKind: "DC" })).toBeNull();
  });

  it("и для страны, о которой никто не спрашивал, тоже нет", () => {
    expect(resolveMarkup({})).toBeNull();
  });
});
