import { describe, expect, it } from "vitest";
import { driverCost } from "./driver-cost";
import { buildSessionView, HOLD_WARN_RATIO } from "./session-view";

const base = {
  status: "CHARGING" as const,
  currency: "EUR",
  holdAmount: 40,
  energyKwh: 12.5,
  driverCost: 10,
  startedAt: new Date("2026-12-19T10:00:00.000Z"),
  lastSeenAt: new Date("2026-12-19T10:30:00.000Z"),
  endedAt: null,
};
const now = new Date("2026-12-19T10:30:20.000Z");

describe("buildSessionView", () => {
  it("длительность считается до последнего слова хаба, а не до «сейчас»", () => {
    expect(buildSessionView(base, now).durationSec).toBe(1800);
  });

  it("доля удержания — от суммы холда", () => {
    expect(buildSessionView(base, now).holdUsedPercent).toBe(25);
  });

  it("за 80 % холда поднимается признак", () => {
    const v = buildSessionView({ ...base, driverCost: 32 }, now);
    expect(v.holdUsedPercent).toBe(HOLD_WARN_RATIO * 100);
    expect(v.holdWarning).toBe(true);
  });

  it("доля считается от денег водителя: 100 % там, где цена оператора дала бы 85 %", () => {
    // Та самая ошибка, ради которой затеяно переименование: в поле лежала цена
    // оператора, а делилась она на удержание — деньги водителя с наценкой.
    const money = driverCost({ cpoTotal: 85, energyKwh: 200, markup: { percent: 18 } });
    expect(money?.total).toBe(100.3);

    const v = buildSessionView({ ...base, holdAmount: 100, driverCost: money!.total }, now);
    expect(v.holdUsedPercent).toBe(100);
    expect(v.holdWarning).toBe(true);

    // Ценой оператора экран показал бы 85 %, верхний порог ТЗ не сработал бы
    // вовсе, а нижний — с опозданием на размер наценки.
    const wrong = buildSessionView({ ...base, holdAmount: 100, driverCost: 85 }, now);
    expect(wrong.holdUsedPercent).toBe(85);
  });

  it("экран сам денег не считает: число проходит насквозь", () => {
    // Наценка в него уже вошла там, где её считают. Прибавь экран к ней
    // что-нибудь своё — счётчиков наценки снова стало бы два.
    const v = buildSessionView({ ...base, holdAmount: 100, driverCost: 11.8 }, now);
    expect(v.driverCost).toBe(11.8);
    expect(v.holdUsedPercent).toBe(11);
  });

  it("стоимости ещё нет — доли нет, а не ноль процентов", () => {
    const v = buildSessionView({ ...base, driverCost: null }, now);
    expect(v.holdUsedPercent).toBeNull();
    expect(v.holdWarning).toBe(false);
  });

  it("холд нулевой — на ноль не делим", () => {
    expect(buildSessionView({ ...base, holdAmount: 0 }, now).holdUsedPercent).toBeNull();
  });

  it("доля не вылезает за сто процентов", () => {
    expect(buildSessionView({ ...base, driverCost: 60 }, now).holdUsedPercent).toBe(100);
  });

  it("законченный сеанс считает длительность до конца", () => {
    const v = buildSessionView(
      { ...base, status: "COMPLETED", endedAt: new Date("2026-12-19T11:00:00.000Z") },
      now,
    );
    expect(v.durationSec).toBe(3600);
    expect(v.live).toBe(false);
  });

  it("сеанс, о котором хаб давно молчит, помечен устаревшим", () => {
    const v = buildSessionView(base, new Date("2026-12-19T10:35:00.000Z"));
    expect(v.freshness.stale).toBe(true);
  });

  it("ещё не стартовавший сеанс не показывает времени", () => {
    const v = buildSessionView(
      { ...base, status: "STARTING", startedAt: null, energyKwh: 0, driverCost: null },
      now,
    );
    expect(v.durationSec).toBeNull();
    expect(v.live).toBe(true);
  });

  it("ожидание итога от оператора названо состоянием, а не молчанием", () => {
    const v = buildSessionView(
      { ...base, status: "COMPLETED", endedAt: new Date("2026-12-19T10:30:00.000Z") },
      now,
    );
    expect(v.awaitingCdr).toBe(true);
  });

  it("рассчитанный сеанс итога больше не ждёт", () => {
    const v = buildSessionView({ ...base, status: "SETTLED" }, now);
    expect(v.awaitingCdr).toBe(false);
    expect(v.live).toBe(false);
  });
});
