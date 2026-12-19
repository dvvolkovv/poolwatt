// Адреса хаба — то, чем в OICP заменены модули Versions и Credentials: адреса
// фиксированы, а подлинность сторон держится на клиентском сертификате.

import { describe, it, expect } from "vitest";

import { endpointFor, OICP_MODULES, HubAddressError } from "./endpoints";

const ENV = {
  HUB_OICP_URL: "https://service.hubject.com",
  EMSP_PROVIDER_ID: "SK-PWT",
};

describe("endpointFor", () => {
  it("подставляет ID провайдера в путь модуля", () => {
    const url = endpointFor("pullEvseData", ENV);
    expect(url.startsWith("https://service.hubject.com/")).toBe(true);
    expect(url).toContain("SK-PWT");
  });

  it("знает все модули MVP из ТЗ", () => {
    for (const module of OICP_MODULES) {
      expect(() => endpointFor(module, ENV)).not.toThrow();
    }
    expect(OICP_MODULES).toContain("authorizeRemoteStart");
    expect(OICP_MODULES).toContain("pushAuthenticationData");
    expect(OICP_MODULES).toContain("pullEvseStatus");
  });

  it("на испытательный узел Hubject ходить можно", () => {
    expect(() =>
      endpointFor("pullEvseData", { ...ENV, HUB_OICP_URL: "https://service-qa.hubject.com" }),
    ).not.toThrow();
  });

  it("на чужой узел не ходит вовсе", () => {
    // Опечатка в адресе отправила бы контракты водителей и UID карт
    // постороннему.
    expect(() =>
      endpointFor("pullEvseData", { ...ENV, HUB_OICP_URL: "https://service.hubject.com.example.net" }),
    ).toThrow(HubAddressError);
    expect(() =>
      endpointFor("pullEvseData", { ...ENV, HUB_OICP_URL: "https://hubject.example.com" }),
    ).toThrow(HubAddressError);
  });

  it("без TLS не ходит", () => {
    expect(() =>
      endpointFor("pullEvseData", { ...ENV, HUB_OICP_URL: "http://service.hubject.com" }),
    ).toThrow(HubAddressError);
  });

  it("без ID провейдера нужного вида адреса не даёт", () => {
    expect(() => endpointFor("pullEvseData", { ...ENV, EMSP_PROVIDER_ID: "POOLWATT" })).toThrow();
    expect(() => endpointFor("pullEvseData", { ...ENV, EMSP_PROVIDER_ID: undefined })).toThrow();
  });
});
