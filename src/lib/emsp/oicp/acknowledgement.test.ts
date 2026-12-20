import { describe, expect, it } from "vitest";

import {
  HUB_STATUS_CODES,
  authorizationStart,
  hubAcknowledgement,
} from "./acknowledgement";

describe("конверт ответа хабу", () => {
  it("принято — Result: true и код 000", () => {
    expect(hubAcknowledgement({ accepted: true, sessionId: "s-1" })).toEqual({
      Result: true,
      StatusCode: { Code: "000", Description: HUB_STATUS_CODES["000"] },
      SessionID: "s-1",
    });
  });

  it("отказ — Result: false, код и наше пояснение", () => {
    expect(
      hubAcknowledgement({ accepted: false, code: "022", additionalInfo: "нет SessionID" }),
    ).toEqual({
      Result: false,
      StatusCode: {
        Code: "022",
        Description: HUB_STATUS_CODES["022"],
        AdditionalInfo: "нет SessionID",
      },
    });
  });

  it("без сеанса ключа SessionID в конверте нет вовсе", () => {
    const body = hubAcknowledgement({ accepted: false, code: "022" });
    expect("SessionID" in body).toBe(false);
  });

  it("коды берутся только из согласованной таблицы", () => {
    expect(Object.keys(HUB_STATUS_CODES).sort()).toEqual(["000", "019", "022", "102", "210"]);
  });

  it("разрешение по карте: наш ProviderID, сеанс и Authorized", () => {
    expect(
      authorizationStart({
        authorized: true,
        sessionId: "s-7",
        providerId: "SK-PWT",
      }),
    ).toEqual({
      SessionID: "s-7",
      ProviderID: "SK-PWT",
      AuthorizationStatus: "Authorized",
      StatusCode: { Code: "000", Description: HUB_STATUS_CODES["000"] },
    });
  });

  it("отказ по карте несёт причину и остаётся NotAuthorized", () => {
    const body = authorizationStart({
      authorized: false,
      sessionId: "s-8",
      providerId: "SK-PWT",
      code: "102",
      additionalInfo: "карта не выдана",
    });
    expect(body).toMatchObject({
      AuthorizationStatus: "NotAuthorized",
      StatusCode: { Code: "102", AdditionalInfo: "карта не выдана" },
    });
  });
});
