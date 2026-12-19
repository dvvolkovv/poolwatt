import { describe, expect, it } from "vitest";
import { acquiring } from "./payment-port";

describe("acquiring", () => {
  it("гейт закрыт — так и сказано", () => {
    expect(acquiring({})).toEqual({ ok: false, code: "ACQUIRING_CLOSED" });
  });

  it("гейт открыт, а исполнителя нет — это другая причина, не «работает»", () => {
    expect(acquiring({ CRYPTO_ACQUIRING: "true" })).toEqual({
      ok: false,
      code: "ACQUIRING_NOT_BUILT",
    });
  });
});
