import { describe, expect, it } from "vitest";

import { mapCountLabel } from "./roaming-map-age";

const labels = {
  loading: "Loading…",
  found: "found",
  updatedAgo: "updated {minutes} min ago",
};
const now = new Date("2026-12-20T12:00:00.000Z");

describe("подпись плашки карты станций", () => {
  it("пока идёт запрос — «идёт загрузка»", () => {
    expect(mapCountLabel({ loading: true, count: 3, lastOkAt: now, now, labels })).toBe("Loading…");
  });

  it("свежий ответ — число найденных станций", () => {
    expect(mapCountLabel({ loading: false, count: 3, lastOkAt: now, now, labels })).toBe("3 found");
  });

  it("ответа нет дольше минуты — возраст последних данных", () => {
    const old = new Date(now.getTime() - 185_000);
    expect(mapCountLabel({ loading: false, count: 3, lastOkAt: old, now, labels })).toBe(
      "updated 3 min ago",
    );
  });

  it("минута ещё не прошла — по-прежнему число, а не возраст", () => {
    const recent = new Date(now.getTime() - 20_000);
    expect(mapCountLabel({ loading: false, count: 3, lastOkAt: recent, now, labels })).toBe(
      "3 found",
    );
  });

  it("удачного ответа не было ни разу — число, а не возраст", () => {
    // «Данных не было вовсе» и «данные устарели» — разные ответы: написать
    // «обновлено N мин назад» там, где не обновлялось ничего, значило бы
    // обещать водителю несуществующие станции.
    expect(mapCountLabel({ loading: false, count: 0, lastOkAt: null, now, labels })).toBe("0 found");
  });

  it("часы сборки впереди часов телефона — возраст не отрицательный", () => {
    const future = new Date(now.getTime() + 120_000);
    expect(mapCountLabel({ loading: false, count: 2, lastOkAt: future, now, labels })).toBe(
      "2 found",
    );
  });
});
