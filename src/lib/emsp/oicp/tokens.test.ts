// Токены водителей для хаба (`eRoamingPushAuthenticationData`).

import { describe, it, expect } from "vitest";

import { buildPushAuthenticationData, evcoIdFor, normalizeRfidUid } from "./tokens";

describe("evcoIdFor", () => {
  it("строит контракт слитной формой по учётке", () => {
    const id = evcoIdFor("clx0000000000000000000001", "SK-PWT");
    expect(id).toMatch(/^SKPWT[0-9A-HJ-NP-Z]{9}$/);
  });

  it("на одну учётку даёт один и тот же контракт", () => {
    const first = evcoIdFor("clx0000000000000000000001", "SK-PWT");
    const second = evcoIdFor("clx0000000000000000000001", "SK-PWT");
    expect(second).toBe(first);
  });

  it("разным учёткам даёт разные контракты", () => {
    expect(evcoIdFor("user-a", "SK-PWT")).not.toBe(evcoIdFor("user-b", "SK-PWT"));
  });

  it("без ID провайдера нужного вида контракт не строится", () => {
    expect(() => evcoIdFor("user-a", "POOLWATT")).toThrow();
    expect(() => evcoIdFor("user-a", "")).toThrow();
  });

  it("без учётки контракт не строится", () => {
    expect(() => evcoIdFor("", "SK-PWT")).toThrow();
  });
});

describe("normalizeRfidUid", () => {
  it("приводит UID к верхнему регистру без разделителей", () => {
    expect(normalizeRfidUid("04:a2:bc:1d:5e:6f:70")).toBe("04A2BC1D5E6F70");
    expect(normalizeRfidUid("04 a2 bc 1d")).toBe("04A2BC1D");
  });

  it("не принимает то, что на UID не похоже", () => {
    expect(() => normalizeRfidUid("карта Иванова")).toThrow();
    expect(() => normalizeRfidUid("")).toThrow();
    // Нечётное число знаков — это не байты.
    expect(() => normalizeRfidUid("04A2B")).toThrow();
  });
});

describe("buildPushAuthenticationData", () => {
  it("собирает полную выгрузку токенов", () => {
    const body = buildPushAuthenticationData({
      providerId: "SK-PWT",
      actionType: "fullLoad",
      tokens: [
        { kind: "app", userId: "user-a" },
        { kind: "rfid", uid: "04:a2:bc:1d" },
      ],
    });
    expect(body).toMatchObject({
      ActionType: "fullLoad",
      ProviderAuthenticationData: { ProviderID: "SK-PWT" },
    });
    const records = (
      body as {
        ProviderAuthenticationData: { AuthenticationDataRecord: Record<string, unknown>[] };
      }
    ).ProviderAuthenticationData.AuthenticationDataRecord;
    expect(records).toHaveLength(2);
    expect(records[0]).toEqual({
      Identification: { RemoteIdentification: { EvcoID: evcoIdFor("user-a", "SK-PWT") } },
    });
    expect(records[1]).toEqual({
      Identification: { RFIDMifareFamilyIdentification: { UID: "04A2BC1D" } },
    });
  });

  it("пустую полную выгрузку не отправляет", () => {
    // Пустой `fullLoad` снял бы у хаба все наши токены разом.
    expect(() =>
      buildPushAuthenticationData({ providerId: "SK-PWT", actionType: "fullLoad", tokens: [] }),
    ).toThrow();
  });

  it("удаление одного токена отправляет", () => {
    const body = buildPushAuthenticationData({
      providerId: "SK-PWT",
      actionType: "delete",
      tokens: [{ kind: "rfid", uid: "04A2BC1D" }],
    });
    expect(body).toMatchObject({ ActionType: "delete" });
  });

  it("незнакомый вид действия не отправляет", () => {
    expect(() =>
      buildPushAuthenticationData({
        providerId: "SK-PWT",
        // @ts-expect-error — проверяем защиту от чужого слова в поле действия
        actionType: "wipe",
        tokens: [{ kind: "rfid", uid: "04A2BC1D" }],
      }),
    ).toThrow();
  });
});
