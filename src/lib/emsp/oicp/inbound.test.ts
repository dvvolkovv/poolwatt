// Чистая часть приёма: что делать с уведомлением, зная только его вид и
// состояние сеанса, и чем отвечает авторизация по карте. База здесь не нужна —
// эти случаи прогоняются где угодно.

import { describe, expect, it } from "vitest";

import { planNotification, receiveAuthorizeStart } from "./inbound";

const OPEN = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
  HUB_INBOUND_KEY: "k".repeat(32),
};

describe("planNotification — что делать с уведомлением", () => {
  it("обычный ход зарядки применяется", () => {
    expect(planNotification("Start", "STARTING")).toEqual({ kind: "apply", event: "startAccepted" });
    expect(planNotification("Progress", "CHARGING")).toEqual({ kind: "apply", event: null });
    expect(planNotification("End", "CHARGING")).toEqual({ kind: "apply", event: "cableUnplugged" });
    expect(planNotification("Error", "STARTING")).toEqual({
      kind: "apply",
      event: "startRejected",
    });
  });

  it("поздний ход зарядки принимается вежливо и ничего не двигает", () => {
    for (const state of ["COMPLETED", "SETTLED", "PAYMENT_DUE", "FAILED"] as const) {
      expect(planNotification("Progress", state)).toEqual({ kind: "late" });
    }
  });

  it("повтор «кабель вынут» после завершения — применяется и ничего не меняет", () => {
    expect(planNotification("End", "COMPLETED")).toEqual({ kind: "apply", event: "cableUnplugged" });
    expect(planNotification("End", "SETTLED")).toEqual({ kind: "apply", event: "cableUnplugged" });
  });

  it("станция говорит «начал» по сеансу, который мы уже закрыли отказом, — расхождение", () => {
    // Холд отпущен, водителю сказано «старт не удался», а машина заряжает.
    // Такое разбирают люди, и молча двигать сеанс нельзя.
    expect(planNotification("Start", "FAILED")).toEqual({ kind: "conflict" });
  });

  it("станция отказывает в старте посреди зарядки — тоже расхождение", () => {
    expect(planNotification("Error", "CHARGING")).toEqual({ kind: "conflict" });
  });
});

describe("авторизация по карте", () => {
  it("карта Poolwatt неизвестна: токенов не выдано ни одного", () => {
    const result = receiveAuthorizeStart(
      {
        EvseID: "SK*ABC*E1001",
        SessionID: "f9a1c0de-0000-4000-8000-000000000001",
        Identification: { RFIDMifareFamilyIdentification: { UID: "04A1B2C3D4E5F6" } },
      },
      OPEN,
    );

    expect(result.body).toMatchObject({
      SessionID: "f9a1c0de-0000-4000-8000-000000000001",
      ProviderID: "SK-PWT",
      AuthorizationStatus: "NotAuthorized",
      StatusCode: { Code: "102" },
    });
    expect(result.journal.ok).toBe(false);
    expect(result.journal.module).toBe("Authorization");
  });

  it("без сеанса в запросе сеанс называем сами: станции нужно, чем назвать зарядку", () => {
    const result = receiveAuthorizeStart(
      { EvseID: "SK*ABC*E1001", Identification: { RFIDMifareFamilyIdentification: { UID: "04A1" } } },
      OPEN,
    );
    expect(String(result.body.SessionID)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("UID, не похожий на UID, — отказ в данных запроса", () => {
    const result = receiveAuthorizeStart(
      { EvseID: "SK*ABC*E1001", Identification: { RFIDMifareFamilyIdentification: { UID: "ZZZ" } } },
      OPEN,
    );
    expect(result.body).toMatchObject({
      AuthorizationStatus: "NotAuthorized",
      StatusCode: { Code: "022" },
    });
  });

  it("контракт чужого провайдера — 019, а не «карта неизвестна»", () => {
    const result = receiveAuthorizeStart(
      {
        EvseID: "SK*ABC*E1001",
        Identification: { RemoteIdentification: { EvcoID: "DEABC123456789" } },
      },
      OPEN,
    );
    expect(result.body).toMatchObject({ StatusCode: { Code: "019" } });
  });

  it("наш контракт подтвердить нечем: реестра выданных токенов нет", () => {
    const result = receiveAuthorizeStart(
      {
        EvseID: "SK*ABC*E1001",
        Identification: { RemoteIdentification: { EvcoID: "SKPWTABCDEFGH" } },
      },
      OPEN,
    );
    expect(result.body).toMatchObject({
      AuthorizationStatus: "NotAuthorized",
      StatusCode: { Code: "210" },
    });
    expect(result.journal.error).toMatch(/реестр/i);
  });

  it("без опознания водителя вовсе — отказ в данных запроса", () => {
    const result = receiveAuthorizeStart({ EvseID: "SK*ABC*E1001" }, OPEN);
    expect(result.body).toMatchObject({ StatusCode: { Code: "022" } });
  });

  it("ни один ответ сегодня не говорит «можно»", () => {
    const bodies = [
      receiveAuthorizeStart({ EvseID: "E", Identification: {} }, OPEN),
      receiveAuthorizeStart(
        { EvseID: "E", Identification: { RFIDMifareFamilyIdentification: { UID: "04A1" } } },
        OPEN,
      ),
      receiveAuthorizeStart(
        { EvseID: "E", Identification: { RemoteIdentification: { EvcoID: "SKPWTABCDEFGH" } } },
        OPEN,
      ),
    ].map((r) => r.body.AuthorizationStatus);
    expect(new Set(bodies)).toEqual(new Set(["NotAuthorized"]));
  });

  it("причина отказа в журнале называет обе внешние стороны: токен и эквайринг", () => {
    const result = receiveAuthorizeStart(
      {
        EvseID: "SK*ABC*E1001",
        Identification: { RFIDMifareFamilyIdentification: { UID: "04A1B2C3D4E5F6" } },
      },
      OPEN,
    );
    // Какая именно беда у эквайринга — закрытый гейт или ненаписанный
    // исполнитель — зависит от окружения; важно, что она названа.
    expect(result.journal.error).toMatch(/ACQUIRING_(CLOSED|NOT_BUILT)/);
  });
});
