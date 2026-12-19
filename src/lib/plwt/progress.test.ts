// Ход сессии PLWT по коду — задание 20261219T1213Z-f57f11 (кошелёк Trientes 1.0.17).
//
// Тесты идут через настоящий маршрут; сессию отдаёт мок `readSessionByCode`,
// поэтому базы прогон не трогает.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import type { PlwtSessionView } from "./hold-service";

vi.mock("./hold-service", () => ({ readSessionByCode: vi.fn() }));

const { readSessionByCode } = await import("./hold-service");
const { GET } = await import("@/app/api/v1/plwt/sessions/[code]/progress/route");
const { kwhToWh, progressLimiterState, resetProgressLimiter } = await import("./progress");

const read = vi.mocked(readSessionByCode);
const CODE = "Ab3dEf6hJk9mNp2q";

function session(over: Partial<PlwtSessionView> = {}): PlwtSessionView {
  return {
    id: "sess_1",
    code: CODE,
    sessionRef: "0xref",
    status: "ACTIVE",
    simulated: true,
    pointId: "pt_1",
    pointName: "Точка у реки",
    pointAddress: "Набережная 1, Братислава",
    operatorId: "op_1",
    connectorId: "c_1",
    connectorType: "CCS2",
    connectorPowerKw: 50,
    requestedKwh: "12.000",
    plannedKwh: "10.000",
    deliveredKwh: "1.234",
    createdAt: "2026-12-19T10:00:00.000Z",
    payExpiresAt: "2026-12-19T10:10:00.000Z",
    startedAt: "2026-12-19T10:02:00.000Z",
    lastMeterAt: "2026-12-19T10:05:00.000Z",
    endedAt: null,
    holdId: "hold_42",
    payer: "tr5PayerAddressOfTheDriver",
    heldUnits: "10000",
    capturedUnits: "1000",
    refundedUnits: "0",
    holdExpiresAt: null,
    openBlock: "100",
    openTx: "0xopen",
    closeBlock: null,
    closeTx: null,
    closeReason: null,
    ...over,
  };
}

let ipCounter = 0;
function request(code: string, ip = `198.51.100.${(ipCounter = (ipCounter + 1) % 250)}`) {
  return new NextRequest(`http://127.0.0.1:3000/api/v1/plwt/sessions/${encodeURIComponent(code)}/progress`, {
    headers: { "x-forwarded-for": `10.9.9.9, ${ip}` },
  });
}

const call = (code: string, ip?: string) => GET(request(code, ip), { params: Promise.resolve({ code }) });

const GATE = {
  PLWT_HOLDS: "open",
  PLWT_STATION_ADDRESS: "tr5StationAddressForTests",
  PLWT_ORACLE_TOKEN_SHA256: "a".repeat(64),
};
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const [k, v] of Object.entries(GATE)) {
    if (!(k in saved)) saved[k] = process.env[k];
    process.env[k] = v;
  }
  resetProgressLimiter();
  read.mockReset();
  read.mockResolvedValue(session());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("ответ по договору", () => {
  it("ACTIVE, 1.234 из 10.000 → 200, 1234 и 10000 Вт·ч, simulation как у сессии", async () => {
    const res = await call(CODE);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      v: 1,
      status: "ACTIVE",
      deliveredWh: 1234,
      planWh: 10000,
      updatedAt: Date.parse("2026-12-19T10:05:00.000Z"),
      simulation: true,
    });
    read.mockResolvedValue(session({ simulated: false }));
    expect((await (await call("Other0code")).json()).simulation).toBe(false);
  });

  it("разбор Вт·ч: «10», «2.5», «2.031», «0» — без float", () => {
    expect(kwhToWh("10", "f")).toBe(10000);
    expect(kwhToWh("2.5", "f")).toBe(2500);
    expect(kwhToWh("2.031", "f")).toBe(2031);
    expect(kwhToWh("0", "f")).toBe(0);
  });

  it("«1.2345» → 500 с общим телом, в журнале нет кода", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    read.mockResolvedValue(session({ deliveredKwh: "1.2345" }));
    const res = await call(CODE);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal error" });
    const logged = errors.mock.calls.flat().map(String).join("\n");
    expect(logged).not.toBe("");
    expect(logged).not.toContain(CODE);
    expect(logged).not.toContain("1.2345");
  });

  it("AWAITING_HOLD → planWh из requestedKwh, deliveredWh 0", async () => {
    read.mockResolvedValue(
      session({ status: "AWAITING_HOLD", plannedKwh: "0.000", deliveredKwh: "0.000", requestedKwh: "12.000", startedAt: null, lastMeterAt: null }),
    );
    const body = await (await call(CODE)).json();
    expect(body).toMatchObject({ status: "AWAITING_HOLD", planWh: 12000, deliveredWh: 0 });
    expect(body.updatedAt).toBe(Date.parse("2026-12-19T10:00:00.000Z"));
  });

  for (const status of ["FINISHING", "SETTLED", "EXPIRED_UNPAID"] as const) {
    it(`${status} — статус как есть`, async () => {
      read.mockResolvedValue(session({ status, endedAt: "2026-12-19T10:30:00.000Z" }));
      const res = await call(CODE);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe(status);
      expect(body.updatedAt).toBe(Date.parse("2026-12-19T10:30:00.000Z"));
    });
  }

  it("ключи — ровно v, status, deliveredWh, planWh, updatedAt, simulation; ничего сверх", async () => {
    const res = await call(CODE);
    const text = await res.text();
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(
      ["deliveredWh", "planWh", "simulation", "status", "updatedAt", "v"],
    );
    for (const secret of ["payer", "holdId", "sessionRef", CODE, "tr5Payer", "hold_42", "0xref", "Набережная", "Точка у реки"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("Cache-Control: no-store и Content-Type: application/json — у 200 и у 404", async () => {
    const ok = await call(CODE);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("content-type")).toBe("application/json");
    read.mockResolvedValue(null);
    const missing = await call("Nope1234");
    expect(missing.headers.get("cache-control")).toBe("no-store");
  });
});

describe("404 одно на всё", () => {
  async function notFoundBody() {
    read.mockResolvedValue(null);
    const res = await call("NoSuchCode123");
    expect(res.status).toBe(404);
    return res.text();
  }

  it("код не той формы («../x», 65 знаков, пробел) → 404 с тем же телом, что у «нет такой»", async () => {
    const expected = await notFoundBody();
    read.mockClear();
    for (const bad of ["../x", "a".repeat(65), "ab cd"]) {
      const res = await call(bad);
      expect(res.status, bad).toBe(404);
      expect(await res.text(), bad).toBe(expected);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("нет такой → 404", async () => {
    expect(await notFoundBody()).toBe(JSON.stringify({ error: "not found" }));
  });

  it("гейт plwtHoldsOpen закрыт → 404 с тем же телом, база не читается", async () => {
    const expected = await notFoundBody();
    read.mockClear();
    process.env.PLWT_HOLDS = "closed";
    read.mockResolvedValue(session());
    const res = await call(CODE);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(expected);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("предел запросов", () => {
  it("31-й запрос с одного IP за минуту → 429 с Retry-After", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));
    for (let i = 0; i < 30; i += 1) {
      const res = await call(`code${i}`, "203.0.113.7");
      expect(res.status, `запрос ${i + 1}`).toBe(200);
    }
    const res = await call("code30", "203.0.113.7");
    expect(res.status).toBe(429);
    const retry = Number(res.headers.get("retry-after"));
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(60);
    expect(progressLimiterState().refusedIp).toBe(1);
    // Другой адрес — свой счёт.
    expect((await call("code31", "203.0.113.8")).status).toBe(200);
  });

  it("второй запрос на тот же код раньше 2 с → 429, через 2 с — 200", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));
    expect((await call(CODE, "203.0.113.20")).status).toBe(200);
    vi.setSystemTime(new Date("2026-12-19T12:00:01.500Z"));
    const early = await call(CODE, "203.0.113.21");
    expect(early.status).toBe(429);
    expect(early.headers.get("retry-after")).toBe("1");
    expect(progressLimiterState().refusedCode).toBe(1);
    vi.setSystemTime(new Date("2026-12-19T12:00:02.000Z"));
    expect((await call(CODE, "203.0.113.22")).status).toBe(200);
  });

  it("в ключах ограничителя нет кода — только sha256", async () => {
    await call(CODE, "203.0.113.30");
    const { keys } = progressLimiterState();
    const hash = createHash("sha256").update(CODE).digest("hex");
    expect(keys).toContain(`plwt-progress:code:${hash}`);
    expect(keys).toContain("plwt-progress:ip:203.0.113.30");
    expect(keys.join("\n")).not.toContain(CODE);
  });

  it("IP — последний адрес цепочки, его дописывает свой nginx", async () => {
    await call(CODE, "203.0.113.40");
    expect(progressLimiterState().keys).toContain("plwt-progress:ip:203.0.113.40");
    expect(progressLimiterState().keys.join("\n")).not.toContain("10.9.9.9");
  });
});

describe("договор с оракулом не тронут", () => {
  const CONTRACT: Record<string, string> = {
    "src/app/api/internal/plwt/sessions/[id]/captured/route.ts": "b563e8c3fce0f7048897732d6590a266",
    "src/app/api/internal/plwt/sessions/[id]/hold/route.ts": "92fb17488d4938ad5149f3118111d43b",
    "src/app/api/internal/plwt/sessions/[id]/settled/route.ts": "43c03ef15d968481ffe8c39c5577e581",
    "src/app/api/internal/plwt/sessions/[id]/sim-meter/route.ts": "060fc172918cb84911566aab4f33312f",
    "src/app/api/internal/plwt/sessions/[id]/stop/route.ts": "25d858bef295f4ef8dbca2cb66a4c216",
    "src/app/api/internal/plwt/sessions/route.ts": "57a9b391fd534325e9ca4648852d0b77",
    "src/lib/plwt/hold-service.ts": "30b68b4b8290f1d88e14b4344cdd5585",
    "src/lib/plwt/route-helpers.ts": "64ed957e79f04467484e024025de1f03",
  };

  it("md5 восьми файлов прежние", () => {
    for (const [file, md5] of Object.entries(CONTRACT)) {
      expect(createHash("md5").update(readFileSync(file)).digest("hex"), file).toBe(md5);
    }
  });
});
