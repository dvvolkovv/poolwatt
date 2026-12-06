import { describe, it, expect } from "vitest";
import { visibleTabs, TAB_HREF } from "./tabs";

// Макет, принятый владельцем 2026-12-06: внизу три вкладки, профиль — круг в
// шапке слева. До этого в панели стояло пять слотов, и два из них были не
// местами, а складом: «Кошелёк» дублировал главный экран, «Моё» был хабом.
describe("visibleTabs — три вкладки", () => {
  it("даёт вошедшему главную, зарядку и биржу", () => {
    expect(visibleTabs(true)).toEqual(["home", "charge", "exchange"]);
  });

  it("даёт гостю те же три: §20 обещает ему пункты, цены и регистрацию", () => {
    expect(visibleTabs(false)).toEqual(["home", "charge", "exchange"]);
  });

  it("не держит в панели ни кошелька, ни хаба, ни профиля", () => {
    const tabs: string[] = visibleTabs(true);
    expect(tabs).not.toContain("wallet");
    expect(tabs).not.toContain("more");
    expect(tabs).not.toContain("profile");
  });

  it("знает адрес каждой вкладки", () => {
    for (const tab of visibleTabs(true)) {
      expect(TAB_HREF[tab]).toBeDefined();
    }
  });

  it("главная живёт в корне оболочки", () => {
    expect(TAB_HREF.home).toBe("");
  });
});
