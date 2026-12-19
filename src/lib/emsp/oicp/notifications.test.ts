// Ход зарядки: `eRoamingChargingNotification` → события сеанса.
//
// Это модуль Sessions из перечня ТЗ. В OICP он приходит четырьмя видами
// уведомлений, и каждое надо перевести в событие машины состояний — или честно
// не переводить ни в какое.

import { describe, it, expect } from "vitest";

import { readChargingNotification, NotificationUnusableError } from "./notifications";

const start = {
  Type: "Start",
  SessionID: "S-1",
  EvseID: "SK*ABC*E100",
  ChargingStart: "2026-12-19T10:02:00Z",
  SessionStart: "2026-12-19T10:00:00Z",
  PartnerProductID: "AC",
};

describe("readChargingNotification", () => {
  it("«Start» — это и есть принятый станцией старт", () => {
    const out = readChargingNotification(start);
    expect(out).toMatchObject({
      type: "Start",
      sessionId: "S-1",
      evseId: "SK*ABC*E100",
      event: "startAccepted",
      productId: "AC",
    });
  });

  it("«Progress» двигает кВт·ч и стоимость, но не состояние", () => {
    const out = readChargingNotification({
      Type: "Progress",
      SessionID: "S-1",
      EvseID: "SK*ABC*E100",
      ChargingStart: "2026-12-19T10:02:00Z",
      EventOccurred: "2026-12-19T10:32:00Z",
      ConsumedEnergyProgress: 11.5,
      ChargingDuration: 1_800_000,
    });
    expect(out.event).toBeNull();
    expect(out.energyKwh).toBe(11.5);
    expect(out.durationSec).toBe(1800);
  });

  it("«End» закрывает сеанс, а не списывает деньги", () => {
    // Деньги двигает только CDR — он и есть основание списания.
    const out = readChargingNotification({
      Type: "End",
      SessionID: "S-1",
      EvseID: "SK*ABC*E100",
      ChargingStart: "2026-12-19T10:02:00Z",
      ChargingEnd: "2026-12-19T11:02:00Z",
      ConsumedEnergy: 23.456,
    });
    expect(out.event).toBe("cableUnplugged");
    expect(out.energyKwh).toBe(23.456);
  });

  it("«Error» до старта — это отказ станции", () => {
    const out = readChargingNotification({
      Type: "Error",
      SessionID: "S-1",
      EvseID: "SK*ABC*E100",
      ErrorType: "GeneralError",
      ErrorAdditionalInfo: "connector locked",
    });
    expect(out.event).toBe("startRejected");
    expect(out.errorType).toBe("GeneralError");
    expect(out.hubAdditionalInfo).toBe("connector locked");
  });

  it("стоимость из уведомления не берёт вовсе", () => {
    // Цены в уведомлениях OICP нет; текущая стоимость считается нашим движком
    // по объёму, а не приходит от станции.
    const out = readChargingNotification({
      Type: "Progress",
      SessionID: "S-1",
      EvseID: "SK*ABC*E100",
      ConsumedEnergyProgress: 11.5,
    });
    expect("runningCost" in out).toBe(false);
  });

  it("незнакомый вид уведомления не выдаёт за известный", () => {
    expect(() =>
      readChargingNotification({ Type: "Rebooted", SessionID: "S-1", EvseID: "E1" }),
    ).toThrow(NotificationUnusableError);
  });

  it("уведомление без сеанса не принимается", () => {
    expect(() => readChargingNotification({ ...start, SessionID: undefined })).toThrow(
      NotificationUnusableError,
    );
  });

  it("отрицательный объём не принимается", () => {
    expect(() =>
      readChargingNotification({
        Type: "Progress",
        SessionID: "S-1",
        EvseID: "E1",
        ConsumedEnergyProgress: -3,
      }),
    ).toThrow(NotificationUnusableError);
  });
});
