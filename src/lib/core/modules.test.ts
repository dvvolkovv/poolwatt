import { describe, expect, it } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";

import {
  CORE_MODULES,
  assertModuleEnabled,
  moduleEnabled,
  moduleStatusList,
  type ModuleKey,
} from "./modules";

// Окружение собирается строкой: правила модулей живут в переменных, а не в
// базе, поэтому тест подменяет ровно то, что подменил бы владелец на сервере.
const PLWT_OPEN = {
  PLWT_HOLDS: "open",
  PLWT_STATION_ADDRESS: "pwt1station",
  PLWT_ORACLE_TOKEN_SHA256: "a".repeat(64),
};

describe("moduleEnabled — глобальный слой", () => {
  it("открытый модуль работает без страны и роли", () => {
    expect(moduleEnabled("listing", {}, {})).toBe(true);
  });

  it("непостроенный модуль закрыт, и его не открывает ни одна переменная", () => {
    expect(
      moduleEnabled(
        "escrow",
        { country: "SK", roles: ["NETWORK_OWNER"] },
        {
          MODULE_ESCROW_COUNTRIES: "SK",
          MODULE_ESCROW_ROLES: "NETWORK_OWNER",
        },
      ),
    ).toBe(false);
  });

  // Этап 1: ядро шлюза построено (тарифный движок и машина состояний), всё
  // остальное ждёт договора с хабом — значит модуль идёт за гейтом, а не
  // числится непостроенным.
  it("hubRoaming идёт за гейтом и не открывается страной", () => {
    expect(moduleEnabled("hubRoaming", { country: "SK" }, {})).toBe(false);
    expect(
      moduleEnabled(
        "hubRoaming",
        { country: "SK" },
        {
          HUB_ROAMING: "open",
          EMSP_PROVIDER_ID: "SK-PWT",
          HUB_OICP_URL: "https://service.hubject.com",
          HUB_OICP_TOKEN: "t",
          MODULE_HUB_ROAMING_COUNTRIES: "SK",
        },
      ),
    ).toBe(true);
  });

  it("модуль за гейтом следует за гейтом", () => {
    expect(moduleEnabled("plwtPayments", {}, {})).toBe(false);
    expect(moduleEnabled("plwtPayments", {}, PLWT_OPEN)).toBe(true);
  });

  it("закрытый гейт не открывается ни страной, ни ролью", () => {
    expect(
      moduleEnabled(
        "plwtPayments",
        { country: "SK", roles: ["PLATFORM"] },
        {
          MODULE_PLWT_PAYMENTS_COUNTRIES: "SK",
          MODULE_PLWT_PAYMENTS_ROLES: "PLATFORM",
        },
      ),
    ).toBe(false);
  });
});

describe("moduleEnabled — слой страны", () => {
  it("пустой список стран означает «везде»", () => {
    expect(moduleEnabled("listing", { country: "UA" }, {})).toBe(true);
    expect(
      moduleEnabled("listing", { country: "UA" }, { MODULE_LISTING_COUNTRIES: "" }),
    ).toBe(true);
  });

  it("страна из списка открывает, страна вне списка закрывает", () => {
    const env = { MODULE_LISTING_COUNTRIES: "SK,LT" };
    expect(moduleEnabled("listing", { country: "SK" }, env)).toBe(true);
    expect(moduleEnabled("listing", { country: "UA" }, env)).toBe(false);
  });

  it("регистр и пробелы в списке стран не значат ничего", () => {
    const env = { MODULE_LISTING_COUNTRIES: " sk , LT " };
    expect(moduleEnabled("listing", { country: "SK" }, env)).toBe(true);
    expect(moduleEnabled("listing", { country: "lt" }, env)).toBe(true);
  });

  it("модуль, ограниченный странами, закрыт там, где страна неизвестна", () => {
    // Иначе страницей без зоны обходился бы весь список: «страны не знаю,
    // значит можно» — это дыра, а не удобство.
    const env = { MODULE_LISTING_COUNTRIES: "SK" };
    expect(moduleEnabled("listing", {}, env)).toBe(false);
    expect(moduleEnabled("listing", { country: null }, env)).toBe(false);
  });
});

describe("moduleEnabled — слой роли", () => {
  it("пустой список ролей означает «всем»", () => {
    expect(moduleEnabled("listing", { roles: [] }, {})).toBe(true);
  });

  it("одной совпавшей роли достаточно", () => {
    const env = { MODULE_STORAGE_ROLES: "NETWORK_OWNER,PLATFORM" };
    expect(
      moduleEnabled("storage", { roles: ["PRODUCER", "PLATFORM"] }, env),
    ).toBe(true);
    expect(moduleEnabled("storage", { roles: ["PRODUCER"] }, env)).toBe(false);
  });

  it("модуль, ограниченный ролями, закрыт у человека без ролей", () => {
    const env = { MODULE_STORAGE_ROLES: "NETWORK_OWNER" };
    expect(moduleEnabled("storage", {}, env)).toBe(false);
    expect(moduleEnabled("storage", { roles: [] }, env)).toBe(false);
  });

  it("страна и роль действуют вместе, а не вместо друг друга", () => {
    const env = {
      MODULE_STORAGE_COUNTRIES: "SK",
      MODULE_STORAGE_ROLES: "NETWORK_OWNER",
    };
    expect(
      moduleEnabled("storage", { country: "SK", roles: ["NETWORK_OWNER"] }, env),
    ).toBe(true);
    expect(
      moduleEnabled("storage", { country: "LT", roles: ["NETWORK_OWNER"] }, env),
    ).toBe(false);
    expect(
      moduleEnabled("storage", { country: "SK", roles: ["PRODUCER"] }, env),
    ).toBe(false);
  });
});

describe("перечень модулей", () => {
  it("каждый модуль ядра назван и привязан к этапу ТЗ", () => {
    const keys = Object.keys(CORE_MODULES) as ModuleKey[];
    expect(keys).toContain("hubRoaming");
    expect(keys).toContain("escrow");
    expect(keys).toContain("analytics");
    for (const key of keys) {
      expect(CORE_MODULES[key].stage).toBeGreaterThanOrEqual(1);
      expect(CORE_MODULES[key].stage).toBeLessThanOrEqual(5);
    }
  });

  it("неизвестный ключ — отказ, а не «включено»", () => {
    expect(() =>
      moduleEnabled("nothing" as ModuleKey, {}, {}),
    ).toThrow(/неизвестный модуль/i);
  });
});

describe("moduleStatusList", () => {
  it("непостроенное и закрытое гейтом различаются", () => {
    const list = moduleStatusList({});
    const byKey = Object.fromEntries(list.map((item) => [item.key, item]));
    expect(byKey.escrow.state).toBe("notBuilt");
    expect(byKey.hubRoaming.state).toBe("gateClosed");
    expect(byKey.plwtPayments.state).toBe("gateClosed");
    expect(byKey.listing.state).toBe("open");
  });

  it("открытый гейт меняет состояние, а не перечень", () => {
    const before = moduleStatusList({});
    const after = moduleStatusList(PLWT_OPEN);
    expect(after.length).toBe(before.length);
    expect(after.find((item) => item.key === "plwtPayments")?.state).toBe("open");
  });

  it("ограничения по стране и роли видны как есть", () => {
    const list = moduleStatusList({
      MODULE_STORAGE_COUNTRIES: " sk , lt ",
      MODULE_STORAGE_ROLES: "network_owner",
    });
    const storage = list.find((item) => item.key === "storage");
    expect(storage?.countries).toEqual(["SK", "LT"]);
    expect(storage?.roles).toEqual(["NETWORK_OWNER"]);
  });

  it("порядок — по этапам ТЗ", () => {
    const stages = moduleStatusList({}).map((item) => item.stage);
    expect(stages).toEqual([...stages].sort((a, b) => a - b));
  });
});

describe("assertModuleEnabled", () => {
  it("молчит на открытом модуле", () => {
    expect(() => assertModuleEnabled("listing", {}, {})).not.toThrow();
  });

  it("на закрытом бросает ту же ошибку, что и гейты", () => {
    expect(() => assertModuleEnabled("escrow", {}, {})).toThrow(
      FeatureClosedError,
    );
  });
});
