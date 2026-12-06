import { describe, it, expect } from "vitest";
import { visibleTabs, moreSections, sectionHref } from "./tabs";

describe("visibleTabs — §20", () => {
  it("shows a visitor only the map, the main screen and the profile", () => {
    expect(visibleTabs(false)).toEqual(["home", "charge", "profile"]);
  });

  it("gives a signed-in account the wallet and the hub", () => {
    expect(visibleTabs(true)).toEqual([
      "home",
      "wallet",
      "charge",
      "more",
      "profile",
    ]);
  });

  it("never offers more than five tabs", () => {
    expect(visibleTabs(true).length).toBeLessThanOrEqual(5);
    expect(visibleTabs(false).length).toBeLessThanOrEqual(5);
  });
});

describe("moreSections — §22", () => {
  it("offers a visitor nothing: every section needs an account", () => {
    expect(
      moreSections({ signedIn: false, isOperator: false, hasAsset: false, isCoopMember: false, isStaff: false }),
    ).toEqual([]);
  });

  it("offers a plain account the exchange, bookings, support, the account, the card, contacts and roaming", () => {
    expect(
      moreSections({ signedIn: true, isOperator: false, hasAsset: false, isCoopMember: false, isStaff: false }),
    ).toEqual([
      "exchange",
      "routePlan",
      "bookings",
      "support",
      "account",
      "card",
      "contacts",
      "roaming",
    ]);
  });

  // §51.5 — заявку видно, и искать её не должно быть дольше, чем отправить.
  it("puts support before the account and the card, which still wait for the EMI", () => {
    const sections = moreSections({
      signedIn: true, isOperator: false,
      hasAsset: false,
      isCoopMember: false,
      isStaff: false,
    });
    expect(sections.indexOf("support")).toBeLessThan(sections.indexOf("account"));
  });

  it("puts bookings before the account and the card, which still wait for the EMI", () => {
    const sections = moreSections({ signedIn: true, isOperator: false, hasAsset: false, isCoopMember: false, isStaff: false });
    expect(sections.indexOf("bookings")).toBeLessThan(sections.indexOf("account"));
  });

  it("puts the station first for a prosumer", () => {
    expect(
      moreSections({ signedIn: true, isOperator: false, hasAsset: true, isCoopMember: false, isStaff: false })[0],
    ).toBe("station");
  });

  it("keeps both the station and the cooperative for a member who produces", () => {
    const sections = moreSections({
      signedIn: true, isOperator: false,
      hasAsset: true,
      isCoopMember: true,
      isStaff: false,
    });
    expect(sections).toContain("station");
    expect(sections).toContain("coop");
  });

  it("gives a member without a station no station section", () => {
    expect(
      moreSections({ signedIn: true, isOperator: false, hasAsset: false, isCoopMember: true, isStaff: false }),
    ).not.toContain("station");
  });
});

describe("moreSections — US-49's engineer", () => {
  const base = { signedIn: true, isOperator: false, hasAsset: false, isCoopMember: false };

  it("offers work orders to staff and to nobody else", () => {
    expect(moreSections({ ...base, isStaff: true })).toContain("work");
    expect(moreSections({ ...base, isStaff: false })).not.toContain("work");
  });

  it("puts work orders first: for an engineer it is the job, not a setting", () => {
    expect(moreSections({ ...base, isStaff: true })[0]).toBe("work");
  });

  it("puts work orders before the station for somebody who is both", () => {
    const sections = moreSections({ ...base, hasAsset: true, isStaff: true });
    expect(sections.indexOf("work")).toBeLessThan(sections.indexOf("station"));
  });

  it("shows a visitor nothing at all, staff or not", () => {
    expect(
      moreSections({ signedIn: false, isOperator: false, hasAsset: true, isCoopMember: true, isStaff: true }),
    ).toEqual([]);
  });
});

describe("moreSections — чат команды §48", () => {
  const base = { signedIn: true, isOperator: false, hasAsset: false, isCoopMember: false };

  it("предлагается сотруднику и никому больше", () => {
    expect(moreSections({ ...base, isStaff: true })).toContain("chat");
    expect(moreSections({ ...base, isStaff: false })).not.toContain("chat");
  });

  it("стоит сразу за нарядами: это та же работа", () => {
    const sections = moreSections({ ...base, isStaff: true });
    expect(sections.indexOf("chat")).toBe(sections.indexOf("work") + 1);
  });
});

// §9 — панель оператора в телефоне. До 2026-12-06 в хабе её не было вовсе:
// шапки сайта с гамбургером в оболочке §22 нет, и владелец, вошедший с
// телефона, не находил админку ни одной плиткой.
describe("moreSections — панель оператора §9", () => {
  const base = { signedIn: true, isOperator: false, hasAsset: false, isCoopMember: false, isStaff: false };

  it("предлагается оператору платформы и никому больше", () => {
    expect(moreSections({ ...base, isOperator: true })).toContain("admin");
    expect(moreSections(base)).not.toContain("admin");
  });

  it("стоит первой: за панелью в телефон и заходят", () => {
    expect(moreSections({ ...base, isOperator: true })[0]).toBe("admin");
    expect(moreSections({ ...base, isOperator: true, isStaff: true })[0]).toBe("admin");
  });

  it("гостю не показывается, кем бы он ни был записан", () => {
    expect(moreSections({ ...base, signedIn: false, isOperator: true })).toEqual([]);
  });
});

describe("sectionHref", () => {
  it("держит разделы оболочки внутри /app", () => {
    expect(sectionHref("ru", "bookings")).toBe("/ru/app/bookings");
  });

  it("ведёт в панель оператора мимо оболочки: её страницы живут не в /app", () => {
    expect(sectionHref("ru", "admin")).toBe("/ru/admin");
  });
});

// §6, §9 — биржа в телефоне. Владелец 2026-12-06: «добавь раздел „Биржа“ в
// мобильное приложение». До этого торговать можно было только в браузере: в
// оболочке §22 заявку не выставить и книгу заявок не посмотреть.
describe("moreSections — биржа §6", () => {
  const base = { signedIn: true, isOperator: false, hasAsset: false, isCoopMember: false, isStaff: false };

  it("предлагается каждому, кто вошёл: покупать кВт·ч вправе любой счёт", () => {
    expect(moreSections(base)).toContain("exchange");
  });

  it("гостю не предлагается", () => {
    expect(moreSections({ ...base, signedIn: false })).toEqual([]);
  });

  it("стоит впереди брони и маршрута: это деньги, а не поездка", () => {
    const sections = moreSections(base);
    expect(sections.indexOf("exchange")).toBeLessThan(sections.indexOf("routePlan"));
    expect(sections.indexOf("exchange")).toBeLessThan(sections.indexOf("bookings"));
  });

  it("у просьюмера идёт за своей станцией и кооперативом", () => {
    const sections = moreSections({ ...base, hasAsset: true, isCoopMember: true });
    expect(sections.indexOf("station")).toBeLessThan(sections.indexOf("exchange"));
    expect(sections.indexOf("coop")).toBeLessThan(sections.indexOf("exchange"));
  });

  it("живёт внутри оболочки: нижняя панель с экрана биржи не исчезает", () => {
    expect(sectionHref("ru", "exchange")).toBe("/ru/app/exchange");
  });
});
