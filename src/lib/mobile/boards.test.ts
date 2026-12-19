import { describe, it, expect } from "vitest";
import {
  chargeTiles,
  destHref,
  DEST_GLYPH,
  profileGroups,
  type MobileDest,
} from "./boards";
import type { ShellCapabilities } from "./tabs";

const GUEST: ShellCapabilities = {
  signedIn: false,
  hasAsset: false,
  isCoopMember: false,
  isStaff: false,
  isOperator: false,
};

const PLAIN: ShellCapabilities = { ...GUEST, signedIn: true };

const keys = (caps: ShellCapabilities): MobileDest[] =>
  profileGroups(caps).flatMap((g) => g.tiles.map((t) => t.key));

describe("profileGroups — доска профиля по макету 2026-12-06", () => {
  it("даёт гостю только вход: доска профиля — это учётная запись", () => {
    expect(profileGroups(GUEST)).toEqual([]);
  });

  it("идёт группами в порядке макета", () => {
    expect(profileGroups(PLAIN).map((g) => g.key)).toEqual([
      "account",
      "documents",
      "money",
      "business",
      "support",
    ]);
  });

  it("в учётной записи — вход, безопасность, язык и токены доступа", () => {
    const group = profileGroups(PLAIN).find((g) => g.key === "account");
    expect(group?.tiles.map((t) => t.key)).toEqual([
      "profileLogin",
      "security",
      "language",
      "tokens",
    ]);
  });

  it("ставит панель оператора первой группой и никому, кроме оператора", () => {
    const groups = profileGroups({ ...PLAIN, isOperator: true });
    expect(groups[0]?.key).toBe("panel");
    expect(groups[0]?.tiles.map((t) => t.key)).toEqual(["admin"]);
    expect(keys(PLAIN)).not.toContain("admin");
  });

  it("показывает группу «работа» только сотруднику сети", () => {
    const groups = profileGroups({ ...PLAIN, isStaff: true });
    const work = groups.find((g) => g.key === "work");
    expect(work?.tiles.map((t) => t.key)).toEqual(["work", "chat"]);
    expect(profileGroups(PLAIN).find((g) => g.key === "work")).toBeUndefined();
  });

  it("ставит работу впереди поддержки: для инженера это работа, а не настройка", () => {
    const order = profileGroups({ ...PLAIN, isStaff: true }).map((g) => g.key);
    expect(order.indexOf("work")).toBeLessThan(order.indexOf("support"));
  });

  it("заканчивает выходом", () => {
    const tiles = keys(PLAIN);
    expect(tiles[tiles.length - 1]).toBe("signOut");
  });

  it("держит свою станцию и кооператив в «моём предприятии» у того, у кого они есть", () => {
    const own = keys({ ...PLAIN, hasAsset: true, isCoopMember: true });
    expect(own).toContain("station");
    expect(own).toContain("coop");
  });

  it("предлагает стать производителем тому, у кого станции нет, вместо пульта продаж", () => {
    expect(keys(PLAIN)).toContain("producer");
    expect(keys(PLAIN)).not.toContain("station");
  });
});

// Правило макета: «закрытая возможность не исчезает и не притворяется
// кнопкой: плитка остаётся пунктирной и подписывает, чего ждёт».
describe("profileGroups — закрытые возможности", () => {
  const tile = (caps: ShellCapabilities, key: MobileDest) =>
    profileGroups(caps)
      .flatMap((g) => g.tiles)
      .find((t) => t.key === key);

  it("помечает личность и крипто-кошелёк закрытыми всегда", () => {
    expect(tile(PLAIN, "identity")?.gated).toBe(true);
    expect(tile(PLAIN, "crypto")?.gated).toBe(true);
  });

  // Решение владельца 2026-12-19: банковского счёта и карты в проекте нет.
  // Плитка, подписанная «ждёт EMI», обещала бы то, чего не будет, — поэтому её
  // не закрыли, а убрали вовсе.
  it("не показывает ни банковского счёта, ни карты", () => {
    const all = profileGroups({ ...PLAIN, isOperator: true, isStaff: true, hasAsset: true })
      .flatMap((g) => g.tiles)
      .map((t) => t.key as string);
    expect(all).not.toContain("card");
    expect(all.filter((k) => k === "account")).toHaveLength(0);
  });

  it("закрывает переводы, пока нет заключения юриста §24.4", () => {
    expect(tile(PLAIN, "transfers")?.gated).toBe(true);
    expect(
      profileGroups(PLAIN, { KWH_TRANSFERS_ENABLED: "true" })
        .flatMap((g) => g.tiles)
        .find((t) => t.key === "transfers")?.gated,
    ).toBe(false);
  });

  it("не помечает закрытым то, что работает сегодня", () => {
    expect(tile(PLAIN, "profileLogin")?.gated).toBe(false);
    expect(tile(PLAIN, "receipts")?.gated).toBe(false);
    expect(tile(PLAIN, "support")?.gated).toBe(false);
  });
});

describe("chargeTiles — что ищут на вкладке зарядки", () => {
  it("идёт в порядке макета", () => {
    expect(chargeTiles(PLAIN).map((t) => t.key)).toEqual([
      "map",
      "routePlan",
      "bookings",
      "favorites",
      "roaming",
      "complaint",
    ]);
  });

  it("гостю оставляет карту и маршрут: §20 обещает ему пункты и цены", () => {
    expect(chargeTiles(GUEST).map((t) => t.key)).toEqual(["map", "routePlan"]);
  });

  it("карта, маршрут и брони работают сегодня", () => {
    const keys = chargeTiles(PLAIN)
      .filter((t) => !t.gated)
      .map((t) => t.key);
    expect(keys).toEqual(["map", "routePlan", "bookings", "favorites", "complaint"]);
  });

  it("роуминг ждёт договора с хабом: плитка немая, пока гейт закрыт", () => {
    expect(chargeTiles(PLAIN).find((t) => t.key === "roaming")?.gated).toBe(true);
  });

  it("с открытым гейтом роуминг становится ссылкой", () => {
    const open = {
      HUB_ROAMING: "open",
      EMSP_PROVIDER_ID: "SK-PWT",
      HUB_OICP_URL: "https://service.hubject.com",
      HUB_OICP_TOKEN: "secret-token",
    };
    expect(chargeTiles(PLAIN, open).find((t) => t.key === "roaming")?.gated).toBe(false);
  });
});

describe("destHref", () => {
  it("держит экраны оболочки внутри /app", () => {
    expect(destHref("ru", "bookings")).toBe("/ru/app/bookings");
    expect(destHref("ru", "map")).toBe("/ru/app/map");
  });

  it("ведёт мимо оболочки туда, где своего телефонного экрана нет", () => {
    expect(destHref("ru", "admin")).toBe("/ru/admin");
    expect(destHref("ru", "profileLogin")).toBe("/ru/me/settings");
    expect(destHref("ru", "favorites")).toBe("/ru/me/favorites");
  });

  // Закрытая плитка — не ссылка: её рисует `ClosedTile`, и вести ей некуда.
  it("не даёт адреса тому, чего ещё нет", () => {
    expect(destHref("ru", "identity")).toBeNull();
    expect(destHref("ru", "crypto")).toBeNull();
    expect(destHref("ru", "signOut")).toBeNull();
  });

  it("знает знак каждого места и адрес каждого открытого", () => {
    const every = [
      ...profileGroups({
        signedIn: true,
        hasAsset: true,
        isCoopMember: true,
        isStaff: true,
        isOperator: true,
      }).flatMap((g) => g.tiles),
      ...chargeTiles(PLAIN),
    ];
    for (const t of every) {
      expect(DEST_GLYPH[t.key], t.key).toBeTruthy();
      if (t.gated || t.key === "signOut") continue;
      expect(destHref("ru", t.key), t.key).toMatch(/^\/ru\//);
    }
  });
});
