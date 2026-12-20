// Здоровье шлюза — чистая часть: как считается доля неудач, когда час «пустой»
// и чем команда без ответа отличается от команды с отказом.
//
// Эти правила проверяются без базы нарочно: на боевом боксе прогон с базой
// запрещён, и если бы вся мера здоровья жила в запросах, проверить её было бы
// негде.

import { describe, expect, it } from "vitest";

import {
  AVAILABILITY_FLOOR,
  commandOutcomes,
  failureByModule,
  healthLine,
  type GatewayHealth,
} from "./gateway-health";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 3_600_000;

function answer(args: {
  module: string;
  ok: boolean;
  ageMs?: number;
  direction?: "IN" | "OUT";
}) {
  return {
    module: args.module,
    direction: args.direction ?? ("IN" as const),
    ok: args.ok,
    receivedAt: new Date(NOW.getTime() - (args.ageMs ?? MINUTE)),
  };
}

describe("доля неудач за час", () => {
  it("пустой час — «тишина», а не сто процентов доступности", () => {
    const summary = failureByModule([], NOW);
    expect(summary.state).toBe("idle");
    expect(summary.total).toBe(0);
    expect(summary.share).toBeNull();
    expect(summary.modules).toEqual([]);
  });

  it("считает по ответам хаба, а не по отправленному", () => {
    // У каждой отправки ровно одна строка ответа. Счёт по обеим строкам дал бы
    // вдвое большее число обменов и вдвое меньшую долю неудач.
    const summary = failureByModule(
      [
        answer({ module: "Locations", ok: true, direction: "OUT" }),
        answer({ module: "Locations", ok: false }),
      ],
      NOW,
    );
    expect(summary.total).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.share).toBe(1);
  });

  it("обмены старше часа в счёт не идут", () => {
    const summary = failureByModule(
      [
        answer({ module: "Locations", ok: false, ageMs: 2 * HOUR }),
        answer({ module: "Locations", ok: true }),
      ],
      NOW,
    );
    expect(summary.total).toBe(1);
    expect(summary.failed).toBe(0);
  });

  it("разбивает по модулям и ставит худший первым", () => {
    const summary = failureByModule(
      [
        answer({ module: "Locations", ok: true }),
        answer({ module: "Locations", ok: true }),
        answer({ module: "Commands", ok: false }),
        answer({ module: "Commands", ok: true }),
      ],
      NOW,
    );
    expect(summary.modules.map((m) => m.module)).toEqual(["Commands", "Locations"]);
    expect(summary.modules[0]).toMatchObject({ total: 2, failed: 1, share: 0.5 });
    expect(summary.modules[1]).toMatchObject({ total: 2, failed: 0, share: 0 });
  });

  it("доля неудач ниже порога ТЗ — «в порядке»", () => {
    const rows = Array.from({ length: 1000 }, (_, i) =>
      answer({ module: "Sessions", ok: i > 0 }),
    );
    const summary = failureByModule(rows, NOW);
    expect(summary.share).toBeCloseTo(0.001, 6);
    expect(summary.state).toBe("ok");
  });

  it("доля неудач выше порога ТЗ — «внимание»", () => {
    const rows = Array.from({ length: 100 }, (_, i) => answer({ module: "Sessions", ok: i > 0 }));
    const summary = failureByModule(rows, NOW);
    expect(summary.share).toBeCloseTo(0.01, 6);
    expect(summary.state).toBe("attention");
    expect(1 - AVAILABILITY_FLOOR).toBeLessThan(0.01);
  });
});

describe("исходы команд", () => {
  const sent = (correlationId: string, ageMs = MINUTE) => ({
    correlationId,
    action: "AuthorizeRemoteStart",
    receivedAt: new Date(NOW.getTime() - ageMs),
  });
  const got = (correlationId: string, ok: boolean, ageMs = MINUTE) => ({
    correlationId,
    action: "AuthorizeRemoteStart",
    ok,
    error: ok ? null : "хаб ответил 502",
    receivedAt: new Date(NOW.getTime() - ageMs),
  });

  it("команда с удачным ответом в разбор не попадает", () => {
    const out = commandOutcomes([sent("s-1")], [got("s-1", true)]);
    expect(out).toMatchObject({ unanswered: [], refused: [] });
  });

  it("строка отправки без строки ответа — «ответа не было вовсе»", () => {
    const out = commandOutcomes([sent("s-1")], []);
    expect(out.unanswered.map((r) => r.correlationId)).toEqual(["s-1"]);
    expect(out.refused).toEqual([]);
  });

  it("ответ с отказом — отдельное число, разбирается иначе", () => {
    // Без ответа — наша поломка (процесс умер посреди вызова); отказ — поломка
    // хаба. Одно число на двоих не сказало бы, к кому идти.
    const out = commandOutcomes([sent("s-1")], [got("s-1", false)]);
    expect(out.unanswered).toEqual([]);
    expect(out.refused.map((r) => r.correlationId)).toEqual(["s-1"]);
    expect(out.refused[0]?.error).toBe("хаб ответил 502");
  });

  it("отправка без номера сеанса считается без ответа: связать её не с чем", () => {
    const out = commandOutcomes([{ ...sent("x"), correlationId: null }], [got("s-1", true)]);
    expect(out.unanswered).toHaveLength(1);
    expect(out.unanswered[0]?.correlationId).toBeNull();
  });

  it("свежие ответы первыми — разбирают последнее", () => {
    const out = commandOutcomes(
      [sent("s-1", 10 * MINUTE), sent("s-2", MINUTE)],
      [],
    );
    expect(out.unanswered.map((r) => r.correlationId)).toEqual(["s-2", "s-1"]);
  });
});

describe("строка состояния для диспетчерской", () => {
  const base: GatewayHealth = {
    hubId: "hubject",
    gateOpen: false,
    now: NOW,
    failures: failureByModule([], NOW),
    freshness: [],
    stale: { ok: true, stale: [], never: [] },
    stuck: { overDay: 0, overTwoDays: 0 },
    commands: { unanswered: [], refused: [] },
  };

  it("закрытый гейт назван первым: обменов не будет по замыслу", () => {
    expect(healthLine(base)).toContain("гейт роуминга закрыт");
  });

  it("при открытом гейте и тишине говорит про тишину, а не про порядок", () => {
    const line = healthLine({ ...base, gateOpen: true });
    expect(line).toContain("обменов за час не было");
    expect(line).not.toContain("в порядке");
  });

  it("называет поимённо, что не в порядке", () => {
    const line = healthLine({
      ...base,
      gateOpen: true,
      failures: failureByModule(
        Array.from({ length: 100 }, (_, i) => answer({ module: "Sessions", ok: i > 0 })),
        NOW,
      ),
      stale: { ok: false, stale: ["pullEvseData"], never: ["pullEvsePricing"] },
      stuck: { overDay: 3, overTwoDays: 1 },
      commands: {
        unanswered: [{ correlationId: "s-1", action: "AuthorizeRemoteStart", receivedAt: NOW }],
        refused: [],
      },
    });
    expect(line).toContain("Sessions");
    expect(line).toContain("pullEvseData");
    expect(line).toContain("pullEvsePricing");
    expect(line).toContain("48 ч");
    expect(line).toContain("команд без ответа: 1");
  });

  it("всё в порядке при живом обмене — так и говорит", () => {
    const line = healthLine({
      ...base,
      gateOpen: true,
      failures: failureByModule([answer({ module: "Sessions", ok: true })], NOW),
    });
    expect(line).toContain("в порядке");
  });
});
