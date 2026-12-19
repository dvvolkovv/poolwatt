// Команды хабу и чтение его ответа.
//
// Главное решение здесь словесное, а не арифметическое: `Result: true` в
// `eRoamingAcknowledgement` означает «команду принял хаб», и только. Сказать по
// такому ответу «зарядка пошла» — обмануть водителя, который стоит у станции.

import { describe, it, expect } from "vitest";

import { buildRemoteStart, buildRemoteStop, readAcknowledgement } from "./commands";

const args = {
  providerId: "SK-PWT",
  evseId: "SK*ABC*E100",
  sessionId: "f9a1c0de-0000-4000-8000-000000000001",
  evcoId: "SKPWT123456789",
};

describe("buildRemoteStart", () => {
  it("собирает тело команды старта", () => {
    expect(buildRemoteStart(args)).toEqual({
      ProviderID: "SK-PWT",
      EvseID: "SK*ABC*E100",
      SessionID: "f9a1c0de-0000-4000-8000-000000000001",
      Identification: { RemoteIdentification: { EvcoID: "SKPWT123456789" } },
    });
  });

  it("добавляет продукт, если он выбран", () => {
    const body = buildRemoteStart({ ...args, productId: "AC" }) as { PartnerProductID?: string };
    expect(body.PartnerProductID).toBe("AC");
  });

  it("не отправляет команду без ID провайдера нужного вида", () => {
    // `SK-PWT` ещё не выдан; подставить что попало значит отправить хабу
    // команду от чужого имени.
    expect(() => buildRemoteStart({ ...args, providerId: "" })).toThrow();
    expect(() => buildRemoteStart({ ...args, providerId: "POOLWATT" })).toThrow();
  });

  it("не отправляет команду без точки, сеанса и контракта", () => {
    expect(() => buildRemoteStart({ ...args, evseId: "" })).toThrow();
    expect(() => buildRemoteStart({ ...args, sessionId: "" })).toThrow();
    expect(() => buildRemoteStart({ ...args, evcoId: "" })).toThrow();
  });
});

describe("buildRemoteStop", () => {
  it("собирает тело команды стопа", () => {
    expect(buildRemoteStop(args)).toEqual({
      ProviderID: "SK-PWT",
      EvseID: "SK*ABC*E100",
      SessionID: "f9a1c0de-0000-4000-8000-000000000001",
    });
  });

  it("без номера сеанса стоп не отправляется", () => {
    // Стоп без сеанса остановил бы чужую зарядку.
    expect(() => buildRemoteStop({ ...args, sessionId: "" })).toThrow();
  });
});

describe("readAcknowledgement", () => {
  it("принятую команду не выдаёт за начавшуюся зарядку", () => {
    const out = readAcknowledgement({ Result: true, StatusCode: { Code: "000" } });
    expect(out).toMatchObject({ accepted: true, code: "000", charging: false });
  });

  it("называет причину отказа по коду", () => {
    expect(readAcknowledgement({ Result: false, StatusCode: { Code: "017" } })).toMatchObject({
      accepted: false,
      code: "017",
    });
    expect(readAcknowledgement({ Result: false, StatusCode: { Code: "210" } }).reason).toContain(
      "контракт",
    );
    expect(readAcknowledgement({ Result: false, StatusCode: { Code: "203" } }).reason).toContain(
      "точк",
    );
  });

  it("чужому коду смысла не придумывает", () => {
    const out = readAcknowledgement({ Result: false, StatusCode: { Code: "777" } });
    expect(out.accepted).toBe(false);
    expect(out.reason).toContain("777");
  });

  it("приводит пояснение хаба как есть", () => {
    const out = readAcknowledgement({
      Result: false,
      StatusCode: { Code: "021", Description: "EVSE in maintenance", AdditionalInfo: "until 18:00" },
    });
    expect(out.hubDescription).toBe("EVSE in maintenance");
    expect(out.hubAdditionalInfo).toBe("until 18:00");
  });

  it("ответ без Result считает отказом", () => {
    // Молчание — не согласие: холд при таком ответе отпускается.
    expect(readAcknowledgement({}).accepted).toBe(false);
    expect(readAcknowledgement({ StatusCode: { Code: "000" } }).accepted).toBe(false);
  });

  it("возвращает номер сеанса, если хаб его назвал", () => {
    const out = readAcknowledgement({ Result: true, StatusCode: { Code: "000" }, SessionID: "S-7" });
    expect(out.sessionId).toBe("S-7");
  });
});
