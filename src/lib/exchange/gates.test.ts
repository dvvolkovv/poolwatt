import { describe, expect, it } from "vitest";
import {
  FeatureClosedError,
  assertCampaignFiatFundingOpen,
  assertCardTariffsOpen,
  assertAggregatorOpen,
  assertCoopPayoutContractOpen,
  assertPlwtHoldsOpen,
  assertGridSalesOpen,
  assertHubRoamingOpen,
  assertMatchingEngineOn,
  assertOcppOpen,
  campaignFiatFundingOpen,
  cardTariffsOpen,
  ibansOpen,
  aggregatorOpen,
  coopPayoutContractOpen,
  plwtHoldsOpen,
  gridSalesOpen,
  hubRoamingOpen,
  matchingEngineOn,
  ocppOpen,
  publishableIban,
  transfersOpen,
} from "./gates";

describe("IBAN gate — ТЗ §19, §21", () => {
  it("is closed by default", () => {
    expect(ibansOpen({})).toBe(false);
    expect(ibansOpen({ NODE_ENV: "development" })).toBe(false);
  });

  it("opens only as a sandbox and never in production", () => {
    expect(ibansOpen({ IBAN_PROVIDER: "sandbox", NODE_ENV: "test" })).toBe(true);
    expect(ibansOpen({ IBAN_PROVIDER: "sandbox", NODE_ENV: "production" })).toBe(false);
    expect(ibansOpen({ IBAN_PROVIDER: "real", NODE_ENV: "test" })).toBe(false);
  });

  it("hides every stored IBAN while closed", () => {
    expect(publishableIban("LT122100000000001000", { NODE_ENV: "production", IBAN_PROVIDER: "sandbox" })).toBeNull();
    expect(publishableIban("LT122100000000001000", { NODE_ENV: "test", IBAN_PROVIDER: "sandbox" })).toBe("LT122100000000001000");
    expect(publishableIban(null, { NODE_ENV: "test", IBAN_PROVIDER: "sandbox" })).toBeNull();
  });
});

describe("transfer gate — ТЗ §24.4", () => {
  it("opens only on an explicit true", () => {
    expect(transfersOpen({})).toBe(false);
    for (const v of ["", "1", "yes", "TRUE", "false"]) {
      expect(transfersOpen({ KWH_TRANSFERS_ENABLED: v }), v).toBe(false);
    }
    expect(transfersOpen({ KWH_TRANSFERS_ENABLED: "true" })).toBe(true);
  });
});

describe("campaign money gate — ТЗ §42 'Источник финансирования'", () => {
  it("opens only on an explicit true", () => {
    expect(campaignFiatFundingOpen({})).toBe(false);
    for (const v of ["", "1", "yes", "TRUE", "false"]) {
      expect(campaignFiatFundingOpen({ CAMPAIGN_FIAT_FUNDING: v }), v).toBe(false);
    }
    expect(campaignFiatFundingOpen({ CAMPAIGN_FIAT_FUNDING: "true" })).toBe(true);
  });

  it("refuses rather than invents a reserve on an account nobody issued", () => {
    expect(() => assertCampaignFiatFundingOpen()).toThrow(FeatureClosedError);
  });
});

describe("card tariff gate — ТЗ §53", () => {
  it("opens only on an explicit true", () => {
    expect(cardTariffsOpen({})).toBe(false);
    for (const v of ["", "1", "yes", "TRUE", "false"]) {
      expect(cardTariffsOpen({ CARD_TARIFFS_ENABLED: v }), v).toBe(false);
    }
    expect(cardTariffsOpen({ CARD_TARIFFS_ENABLED: "true" })).toBe(true);
  });

  it("refuses rather than invents an interchange rate", () => {
    expect(() => assertCardTariffsOpen()).toThrow(FeatureClosedError);
  });
});

describe("OCPP gate — ТЗ §34, §51, US-20", () => {
  it("is shut without a bridge to a charging network", () => {
    expect(ocppOpen({})).toBe(false);
    expect(ocppOpen({ OCPP_BRIDGE_URL: "   " })).toBe(false);
  });

  it("opens once a bridge is configured", () => {
    expect(ocppOpen({ OCPP_BRIDGE_URL: "https://ocpp.example/v1" })).toBe(true);
  });

  it("refuses rather than pretends it pressed a button on a station", () => {
    expect(() => assertOcppOpen({})).toThrow(FeatureClosedError);
  });
});

describe("aggregator gate — ТЗ §16.7", () => {
  it("is shut by default, so no quote promises energy nobody sells", () => {
    expect(aggregatorOpen({})).toBe(false);
    for (const v of ["", "1", "yes", "TRUE", "false"]) {
      expect(aggregatorOpen({ AGGREGATOR_FALLBACK: v }), v).toBe(false);
    }
  });

  it("opens only on an explicit true", () => {
    expect(aggregatorOpen({ AGGREGATOR_FALLBACK: "true" })).toBe(true);
  });

  it("refuses rather than invents a counterparty outside the book", () => {
    expect(() => assertAggregatorOpen({})).toThrow(FeatureClosedError);
  });
});

describe("coop payout contract gate — ТЗ §21, просьба владельца 2026-12-11", () => {
  const full = {
    COOP_PAYOUT_CONTRACT: "open",
    PAYOUT_CHAIN_RPC: "https://rpc.example/l2",
    PAYOUT_CONTRACT_ADDRESS: "0x0000000000000000000000000000000000000001",
  };

  it("is shut by default: there is no chain, no contract and no key custody", () => {
    expect(coopPayoutContractOpen({})).toBe(false);
  });

  it("stays shut while any of the three answers is missing", () => {
    for (const missing of Object.keys(full)) {
      const env = { ...full, [missing]: undefined };
      expect(coopPayoutContractOpen(env), missing).toBe(false);
    }
  });

  it("opens only when the owner has answered all three", () => {
    expect(coopPayoutContractOpen(full)).toBe(true);
  });

  it("refuses rather than pretends a contract paid somebody", () => {
    expect(() => assertCoopPayoutContractOpen({})).toThrow(FeatureClosedError);
  });
});

describe("PLWT holds gate — поручение команды Trientes 2026-12-15, раздел 3", () => {
  const full = {
    PLWT_HOLDS: "open",
    PLWT_STATION_ADDRESS: "tr5AbcStationAddressSS58",
    PLWT_ORACLE_TOKEN_SHA256: "a".repeat(64),
  };

  it("закрыт по умолчанию: ни адреса станции, ни хеша токена оракула нет", () => {
    expect(plwtHoldsOpen({})).toBe(false);
  });

  it("остаётся закрытым, пока нет хотя бы одного из трёх", () => {
    for (const missing of Object.keys(full)) {
      expect(plwtHoldsOpen({ ...full, [missing]: undefined }), missing).toBe(false);
      expect(plwtHoldsOpen({ ...full, [missing]: "   " }), missing).toBe(false);
    }
  });

  it("открывается только когда владелец поставил все три", () => {
    expect(plwtHoldsOpen(full)).toBe(true);
  });

  it("PLWT_HOLDS признаёт только слово open", () => {
    expect(plwtHoldsOpen({ ...full, PLWT_HOLDS: "true" })).toBe(false);
  });

  it("отказывает, а не делает вид, что зарядку оплатили", () => {
    expect(() => assertPlwtHoldsOpen({})).toThrow(FeatureClosedError);
  });
});

// Этап 4 единого ТЗ, шаг 2: «для продажи в сеть и на балансирующий рынок нужен
// статус агрегатора… у оператора сети в каждой стране». Статуса нет ни в одной
// стране, поэтому лот поставляется внутри реестра, а не в сеть.
describe("gridSalesOpen — продажа в сеть и на балансирующий рынок", () => {
  it("закрыт по умолчанию: статуса агрегатора нет ни в одной стране", () => {
    expect(gridSalesOpen({})).toBe(false);
  });

  it("открывается только словом open и только со списком стран", () => {
    expect(gridSalesOpen({ GRID_SALES: "open" })).toBe(false);
    expect(gridSalesOpen({ GRID_SALES: "true", GRID_SALES_COUNTRIES: "SK" })).toBe(false);
    expect(gridSalesOpen({ GRID_SALES: "open", GRID_SALES_COUNTRIES: "  " })).toBe(false);
    expect(gridSalesOpen({ GRID_SALES: "open", GRID_SALES_COUNTRIES: "SK,CZ" })).toBe(true);
  });

  it("страна со статусом — только из списка владельца", () => {
    const env = { GRID_SALES: "open", GRID_SALES_COUNTRIES: "SK, CZ" };
    expect(gridSalesOpen(env, "SK")).toBe(true);
    expect(gridSalesOpen(env, "cz")).toBe(true);
    expect(gridSalesOpen(env, "LT")).toBe(false);
  });

  it("отказывает, а не делает вид, что энергия ушла в сеть", () => {
    expect(() => assertGridSalesOpen({})).toThrow(FeatureClosedError);
  });
});

// §17: новый путь заявки измерен и работает, но пока другие пути расхода
// кВт·ч ходят мимо резервов матчера, открывать его нельзя — будет две правды
// о том, сколько свободно.
describe("matchingEngineOn — матчинг в памяти", () => {
  it("закрыт по умолчанию", () => {
    expect(matchingEngineOn({})).toBe(false);
  });

  it("признаёт только слово on", () => {
    expect(matchingEngineOn({ MATCHING_ENGINE: "true" })).toBe(false);
    expect(matchingEngineOn({ MATCHING_ENGINE: "ON" })).toBe(false);
    expect(matchingEngineOn({ MATCHING_ENGINE: "on" })).toBe(true);
  });

  it("отказывает словами про причину, а не «не включено»", () => {
    expect(() => assertMatchingEngineOn({})).toThrow(/резерв/i);
  });
});

// Этап 1 единого ТЗ: роуминг через хаб. Гейт требует три ответа сразу, потому
// что без любого из них чужая станция в системе — выдумка.
describe("hubRoamingOpen — роуминг через хаб", () => {
  const full = {
    HUB_ROAMING: "open",
    EMSP_PROVIDER_ID: "SK-PWT",
    HUB_OICP_URL: "https://service.hubject.com",
    HUB_OICP_TOKEN: "t",
  };

  it("открыт при всех трёх ответах", () => {
    expect(hubRoamingOpen(full)).toBe(true);
  });

  it("закрыт по умолчанию", () => {
    expect(hubRoamingOpen({})).toBe(false);
  });

  it("закрыт без слова владельца", () => {
    expect(hubRoamingOpen({ ...full, HUB_ROAMING: undefined })).toBe(false);
    expect(hubRoamingOpen({ ...full, HUB_ROAMING: "true" })).toBe(false);
  });

  it("закрыт без адреса хаба и без учётных данных", () => {
    expect(hubRoamingOpen({ ...full, HUB_OICP_URL: "  " })).toBe(false);
    expect(hubRoamingOpen({ ...full, HUB_OICP_TOKEN: undefined })).toBe(false);
  });

  it("заглушка вместо ID провайдера гейт не открывает", () => {
    expect(hubRoamingOpen({ ...full, EMSP_PROVIDER_ID: "PROVIDER" })).toBe(false);
    expect(hubRoamingOpen({ ...full, EMSP_PROVIDER_ID: "SK-xxx" })).toBe(false);
    expect(hubRoamingOpen({ ...full, EMSP_PROVIDER_ID: "" })).toBe(false);
  });

  it("отказывает словами про договор, а не «не включено»", () => {
    expect(() => assertHubRoamingOpen({})).toThrow(FeatureClosedError);
    expect(() => assertHubRoamingOpen({})).toThrow(/провайдер/i);
  });
});
