import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FeatureClosedError,
  assertCampaignMoneyFundingOpen,
  assertAggregatorOpen,
  assertCoopPayoutContractOpen,
  assertPlwtHoldsOpen,
  assertGridSalesOpen,
  assertHubRoamingOpen,
  assertMatchingEngineOn,
  assertOcppOpen,
  campaignMoneyFundingOpen,
  cryptoAcquiringOpen,
  receiptRefundsOpen,
  aggregatorOpen,
  coopPayoutContractOpen,
  plwtHoldsOpen,
  gridSalesOpen,
  hubRoamingOpen,
  matchingEngineOn,
  ocppOpen,
  transfersOpen,
} from "./gates";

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
  const crypto = { CRYPTO_ACQUIRING: "true" };

  it("opens only on an explicit true", () => {
    expect(campaignMoneyFundingOpen({})).toBe(false);
    for (const v of ["", "1", "yes", "TRUE", "false"]) {
      expect(campaignMoneyFundingOpen({ ...crypto, CAMPAIGN_MONEY_FUNDING: v }), v).toBe(false);
    }
    expect(campaignMoneyFundingOpen({ ...crypto, CAMPAIGN_MONEY_FUNDING: "true" })).toBe(true);
  });

  it("stays shut without crypto acquiring: money reaches a partner no other way", () => {
    expect(campaignMoneyFundingOpen({ CAMPAIGN_MONEY_FUNDING: "true" })).toBe(false);
  });

  it("refuses rather than invents a reserve nobody funded", () => {
    expect(() => assertCampaignMoneyFundingOpen()).toThrow(FeatureClosedError);
  });
});

describe("receipt refund gate — ТЗ §46", () => {
  it("is shut until crypto acquiring is connected", () => {
    expect(receiptRefundsOpen({})).toBe(false);
    expect(receiptRefundsOpen({ RECEIPT_REFUNDS: "open" })).toBe(false);
    expect(receiptRefundsOpen({ CRYPTO_ACQUIRING: "true" })).toBe(false);
  });

  it("opens on the owner's word once there is a rail to refund along", () => {
    expect(receiptRefundsOpen({ RECEIPT_REFUNDS: "open", CRYPTO_ACQUIRING: "true" })).toBe(true);
    expect(cryptoAcquiringOpen({ CRYPTO_ACQUIRING: "true" })).toBe(true);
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

// Решение владельца 2026-12-19: банковского контура в проекте нет — ни IBAN, ни
// SEPA, ни карт. Деньги входят и выходят только криптоэквайрингом Trientes.
// Сторож нужен потому, что вернуть такой гейт — одна строка, а на экране это
// снова выглядит как обещание банковского счёта, которого никто не откроет.
describe("no bank rails anywhere in the gates (решение владельца 2026-12-19)", () => {
  const source = readFileSync(new URL("./gates.ts", import.meta.url), "utf8");

  it("knows nothing about IBANs, SEPA or card schemes", () => {
    for (const word of ["iban", "sepa", "interchange", "card scheme", "EMI"]) {
      expect(source.toLowerCase(), word).not.toContain(word.toLowerCase());
    }
  });

  it("exports no card tariff gate", () => {
    expect(source).not.toContain("cardTariffs");
  });
});
