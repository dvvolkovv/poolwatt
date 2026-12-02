import { describe, expect, it } from "vitest";
import {
  parseTileMember,
  pickTileToWarm,
  roundBBox,
  tileMember,
  WARM_AFTER_MS,
} from "./hot-tiles";

const BRATISLAVA = { south: 48.1, west: 17.05, north: 48.2, east: 17.2 };

describe("roundBBox / tileMember", () => {
  it("огрубляет до сотой доли градуса, как ключ кэша Overpass", () => {
    expect(roundBBox({ south: 48.10004, west: 17.04996, north: 48.2, east: 17.2 })).toEqual(
      BRATISLAVA,
    );
  });

  it("дрожание рамки на метр не плодит вторую запись", () => {
    const a = tileMember(BRATISLAVA);
    const b = tileMember({ ...BRATISLAVA, south: BRATISLAVA.south + 0.0001 });
    expect(a).toBe(b);
  });

  it("читается обратно", () => {
    expect(parseTileMember(tileMember(BRATISLAVA))).toEqual(BRATISLAVA);
  });

  it("мусор не становится прямоугольником", () => {
    expect(parseTileMember("")).toBeNull();
    expect(parseTileMember("1,2,3")).toBeNull();
    expect(parseTileMember("a,b,c,d")).toBeNull();
    // Перевёрнутый прямоугольник: север ниже юга.
    expect(parseTileMember("48.2,17.05,48.1,17.2")).toBeNull();
  });
});

describe("pickTileToWarm", () => {
  const other = { south: 50, west: 10, north: 50.1, east: 10.1 };

  it("без просроченных плиток не греет ничего", () => {
    expect(
      pickTileToWarm([
        { bbox: BRATISLAVA, cacheAgeMs: 1000 },
        { bbox: other, cacheAgeMs: 2000 },
      ]),
    ).toBeNull();
  });

  it("берёт самую залежавшуюся", () => {
    expect(
      pickTileToWarm([
        { bbox: BRATISLAVA, cacheAgeMs: WARM_AFTER_MS + 1000 },
        { bbox: other, cacheAgeMs: WARM_AFTER_MS + 9000 },
      ]),
    ).toEqual(other);
  });

  it("плитка без кэша идёт первой: на ней водитель ждёт дольше всех", () => {
    expect(
      pickTileToWarm([
        { bbox: BRATISLAVA, cacheAgeMs: 10 * WARM_AFTER_MS },
        { bbox: other, cacheAgeMs: null },
      ]),
    ).toEqual(other);
  });

  it("пустой реестр переживает молча", () => {
    expect(pickTileToWarm([])).toBeNull();
  });
});
