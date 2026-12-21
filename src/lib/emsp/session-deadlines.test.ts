// Чистая часть сроков сеанса: что ещё не сделано по этому сеансу. База здесь
// не нужна — эти случаи прогоняются где угодно.

import { describe, expect, it } from "vitest";

import { type DeadlineRow, pendingActions, sinceFor } from "./session-deadlines";

const MINUTE = 60_000;
const HOUR = 3_600_000;

const NOW = new Date("2026-12-20T12:00:00.000Z");

function row(over: Partial<DeadlineRow> = {}): DeadlineRow {
  return {
    id: "row-1",
    sessionId: "session-1",
    status: "STARTING",
    createdAt: new Date(NOW.getTime() - 5 * MINUTE),
    endedAt: null,
    updatedAt: new Date(NOW.getTime() - 5 * MINUTE),
    delayNoticeAt: null,
    hubEscalatedAt: null,
    stopCommandAt: null,
    hasCdr: false,
    ...over,
  };
}

describe("с какого момента считается срок", () => {
  it("у начатого сеанса — с его заведения: команда ушла тогда же", () => {
    const at = new Date(NOW.getTime() - 2 * MINUTE);
    expect(sinceFor(row({ status: "STARTING", createdAt: at }))).toEqual(at);
  });

  it("у завершённого — с конца зарядки", () => {
    const ended = new Date(NOW.getTime() - 30 * HOUR);
    expect(sinceFor(row({ status: "COMPLETED", endedAt: ended }))).toEqual(ended);
  });

  it("конца зарядки нет — берётся последняя правка строки, а не «сейчас»", () => {
    // «Сейчас» означало бы, что срок никогда не наступит.
    const updated = new Date(NOW.getTime() - 30 * HOUR);
    expect(sinceFor(row({ status: "COMPLETED", endedAt: null, updatedAt: updated }))).toEqual(
      updated,
    );
  });
});

describe("что по сеансу ещё не сделано", () => {
  it("станция молчит больше минуты — отмена старта", () => {
    const stale = row({ createdAt: new Date(NOW.getTime() - 2 * MINUTE) });
    expect(pendingActions(stale, NOW)).toEqual(["cancelAndRelease"]);
  });

  it("минута ещё не вышла — ничего", () => {
    const fresh = row({ createdAt: new Date(NOW.getTime() - 30_000) });
    expect(pendingActions(fresh, NOW)).toEqual([]);
  });

  it("сутки без итога — сказать водителю", () => {
    const waiting = row({ status: "COMPLETED", endedAt: new Date(NOW.getTime() - 25 * HOUR) });
    expect(pendingActions(waiting, NOW)).toEqual(["notifyDelay"]);
  });

  it("уже сказали — второй раз не говорим", () => {
    const told = row({
      status: "COMPLETED",
      endedAt: new Date(NOW.getTime() - 25 * HOUR),
      delayNoticeAt: new Date(NOW.getTime() - HOUR),
    });
    expect(pendingActions(told, NOW)).toEqual([]);
  });

  it("двое суток без итога — и сказать, и обратиться к оператору", () => {
    const stuck = row({ status: "COMPLETED", endedAt: new Date(NOW.getTime() - 49 * HOUR) });
    expect(pendingActions(stuck, NOW)).toEqual(["notifyDelay", "askHub"]);
  });

  it("обращение уже было — остаётся только то, чего не было", () => {
    const escalated = row({
      status: "COMPLETED",
      endedAt: new Date(NOW.getTime() - 49 * HOUR),
      delayNoticeAt: new Date(NOW.getTime() - 20 * HOUR),
      hubEscalatedAt: new Date(NOW.getTime() - HOUR),
    });
    expect(pendingActions(escalated, NOW)).toEqual([]);
  });

  it("итог пришёл — сроки сеанса кончились", () => {
    const settled = row({
      status: "COMPLETED",
      endedAt: new Date(NOW.getTime() - 49 * HOUR),
      hasCdr: true,
    });
    expect(pendingActions(settled, NOW)).toEqual([]);
  });

  it("у зарядки и расчёта сроков нет", () => {
    for (const status of ["CHARGING", "SETTLED", "PAYMENT_DUE", "FAILED"] as const) {
      expect(pendingActions(row({ status }), NOW), status).toEqual([]);
    }
  });
});

describe("останов ждёт команды, а не часов", () => {
  it("сеанс в останове без отметки — команду надо послать", () => {
    // Решение остановить принял приёмник уведомлений: удержание исчерпано.
    // Исходящий вызов делает прогон, потому что внутри ответа хабу чужой узел
    // может молчать тридцать секунд.
    expect(pendingActions(row({ status: "STOPPING" }), NOW)).toEqual(["sendStop"]);
  });

  it("команда уже ушла — второй раз не посылаем: повтор меняет мир", () => {
    const sent = row({ status: "STOPPING", stopCommandAt: new Date(NOW.getTime() - MINUTE) });
    expect(pendingActions(sent, NOW)).toEqual([]);
  });

  it("часы тут ни при чём: и свежий останов ждёт команды", () => {
    const fresh = row({ status: "STOPPING", createdAt: new Date(NOW.getTime() - 1000) });
    expect(pendingActions(fresh, NOW)).toEqual(["sendStop"]);
  });

  it("итог уже пришёл — останавливать нечего", () => {
    expect(pendingActions(row({ status: "STOPPING", hasCdr: true }), NOW)).toEqual([]);
  });
});
