import { describe, expect, it } from "vitest";
import { parseEvseQr } from "./evse-qr";

describe("parseEvseQr", () => {
  it("голый EVSE ID со звёздочками", () => {
    expect(parseEvseQr("SK*PWT*E1234")).toEqual({ ok: true, evseId: "SK*PWT*E1234" });
  });

  it("слитная форма приводится к звёздочкам", () => {
    expect(parseEvseQr("skpwte1234")).toEqual({ ok: true, evseId: "SK*PWT*E1234" });
  });

  it("форма OCPI с разделителем перед номером", () => {
    expect(parseEvseQr("DE*ABC*E*5678")).toEqual({ ok: true, evseId: "DE*ABC*E*5678" });
  });

  it("пробелы по краям не мешают", () => {
    expect(parseEvseQr("  SK*PWT*E1234 ")).toEqual({ ok: true, evseId: "SK*PWT*E1234" });
  });

  it("адрес оператора: идентификатор из параметра", () => {
    expect(parseEvseQr("https://cpo.example/charge?evseId=SK*PWT*E1234")).toEqual({
      ok: true,
      evseId: "SK*PWT*E1234",
    });
  });

  it("адрес оператора: идентификатор последним куском пути", () => {
    expect(parseEvseQr("https://cpo.example/evse/DEABCE5678")).toEqual({
      ok: true,
      evseId: "DE*ABC*E5678",
    });
  });

  it("адрес без идентификатора — отказ, а не догадка", () => {
    expect(parseEvseQr("https://cpo.example/app")).toEqual({
      ok: false,
      reason: "NO_EVSE_ID",
    });
  });

  it("пустой код — отказ", () => {
    expect(parseEvseQr("   ")).toEqual({ ok: false, reason: "EMPTY" });
  });

  it("чужой штрихкод — отказ", () => {
    expect(parseEvseQr("4006381333931")).toEqual({ ok: false, reason: "NO_EVSE_ID" });
  });

  it("номер без признака точки не принимается за точку", () => {
    expect(parseEvseQr("SK*PWT*1234")).toEqual({ ok: false, reason: "NO_EVSE_ID" });
  });

  it("контракт водителя — не точка: та же форма, другая буква", () => {
    expect(parseEvseQr("SK*PWT*C12345678*1")).toEqual({ ok: false, reason: "NO_EVSE_ID" });
  });
});
