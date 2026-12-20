import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import {
  CaptureWithoutCdrError,
  UnknownHoldError,
  captureHold,
  chargeExtraOnHold,
  openHold,
  releaseHold,
} from "./hold-store";
import { openSession } from "./session-store";

const HUB = "hold-store-test";
const PREFIX = "hold-store-";
const EVSE_ID = "SK*ABC*E2001";

const OPEN_ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

let userId = "";
let sessionRowId = "";

async function cleanup() {
  await prisma.roamingHold.deleteMany({ where: { session: { hubId: HUB } } });
  await prisma.roamingSession.deleteMany({ where: { hubId: HUB } });
  await prisma.auditLog.deleteMany({ where: { entity: "RoamingHold" } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeEach(async () => {
  await cleanup();
  const user = await prisma.user.create({
    data: { username: `${PREFIX}driver`, passwordHash: null },
  });
  userId = user.id;
  const { session } = await openSession(
    { hubId: HUB, sessionId: "S-HOLD-1", userId, evseId: EVSE_ID, holdAmount: 23 },
    OPEN_ENV,
  );
  sessionRowId = session.id;
});

afterAll(cleanup);

function input(over: Record<string, unknown> = {}) {
  return {
    sessionRowId,
    userId,
    idempotencyKey: "press-1",
    currency: "EUR",
    amount: 23,
    cryptoAmount: "24.85000000",
    cryptoCurrency: "USDT",
    rate: "1.08043478",
    externalId: "hold-ext-1",
    ...over,
  };
}

describe("открытие холда", () => {
  it("кладёт сумму, валюту, крипту и курс на момент холда", async () => {
    const { hold, duplicate } = await openHold(input(), OPEN_ENV);

    expect(duplicate).toBe(false);
    expect(hold.status).toBe("HELD");
    expect(hold.amount.toString()).toBe("23");
    expect(hold.currency).toBe("EUR");
    expect(hold.cryptoCurrency).toBe("USDT");
    expect(hold.rate?.toString()).toBe("1.08043478");
  });

  it("пишет строку в журнал действий", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);

    const row = await prisma.auditLog.findFirst({
      where: { entity: "RoamingHold", entityId: hold.id, action: "roaming.hold.opened" },
    });
    expect(row).not.toBeNull();
  });

  it("второе нажатие с тем же ключом возвращает первый холд, а не заводит второй", async () => {
    const first = await openHold(input(), OPEN_ENV);
    const second = await openHold(input({ amount: 999 }), OPEN_ENV);

    expect(second.duplicate).toBe(true);
    expect(second.hold.id).toBe(first.hold.id);
    expect(second.hold.amount.toString()).toBe("23");
    expect(await prisma.roamingHold.count({ where: { userId } })).toBe(1);
  });

  it("два одновременных нажатия дают один холд", async () => {
    const results = await Promise.allSettled([
      openHold(input(), OPEN_ENV),
      openHold(input(), OPEN_ENV),
    ]);

    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await prisma.roamingHold.count({ where: { userId } })).toBe(1);
  });

  it("второй холд на тот же сеанс под другим ключом не заводится", async () => {
    await openHold(input(), OPEN_ENV);
    await expect(openHold(input({ idempotencyKey: "press-2", externalId: "hold-ext-2" }), OPEN_ENV)).rejects.toThrow();
    expect(await prisma.roamingHold.count({ where: { userId } })).toBe(1);
  });

  it("при закрытом гейте холда нет вовсе", async () => {
    await expect(openHold(input(), {})).rejects.toBeInstanceOf(FeatureClosedError);
  });
});

describe("отпускание холда", () => {
  it("ставит RELEASED, время и причину", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    const released = await releaseHold(
      { holdId: hold.id, reason: "START_TIMEOUT" },
      OPEN_ENV,
    );

    expect(released.status).toBe("RELEASED");
    expect(released.releaseReason).toBe("START_TIMEOUT");
    expect(released.releasedAt).not.toBeNull();
  });

  it("повторное отпускание ничего не меняет и не падает", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    const first = await releaseHold({ holdId: hold.id, reason: "START_TIMEOUT" }, OPEN_ENV);
    const second = await releaseHold({ holdId: hold.id, reason: "OTHER" }, OPEN_ENV);

    expect(second.releaseReason).toBe("START_TIMEOUT");
    expect(second.releasedAt?.getTime()).toBe(first.releasedAt?.getTime());
  });

  it("списанный холд отпустить нельзя", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    await captureHold({ holdId: hold.id, cdrId: "CDR-1", amount: 20 }, OPEN_ENV);

    await expect(releaseHold({ holdId: hold.id, reason: "late" }, OPEN_ENV)).rejects.toThrow();
  });

  it("неизвестный холд отпустить нельзя", async () => {
    await expect(releaseHold({ holdId: "nope", reason: "x" }, OPEN_ENV)).rejects.toBeInstanceOf(
      UnknownHoldError,
    );
  });
});

describe("списание холда", () => {
  it("списывает только с номером итоговой записи", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);

    await expect(
      captureHold({ holdId: hold.id, cdrId: "", amount: 20 }, OPEN_ENV),
    ).rejects.toBeInstanceOf(CaptureWithoutCdrError);

    const row = await prisma.roamingHold.findUnique({ where: { id: hold.id } });
    expect(row?.status).toBe("HELD");
  });

  it("кладёт сумму, курс на момент списания и номер записи", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    const captured = await captureHold(
      { holdId: hold.id, cdrId: "CDR-1", amount: 20.4, captureRate: "1.07500000" },
      OPEN_ENV,
    );

    expect(captured.status).toBe("CAPTURED");
    expect(captured.capturedAmount?.toString()).toBe("20.4");
    expect(captured.captureRate?.toString()).toBe("1.075");
    expect(captured.cdrId).toBe("CDR-1");
    expect(captured.capturedAt).not.toBeNull();
  });

  it("повторная доставка того же CDR ничего не двигает", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    const first = await captureHold({ holdId: hold.id, cdrId: "CDR-1", amount: 20.4 }, OPEN_ENV);
    const second = await captureHold({ holdId: hold.id, cdrId: "CDR-1", amount: 20.4 }, OPEN_ENV);

    expect(second.capturedAt?.getTime()).toBe(first.capturedAt?.getTime());
    expect(
      await prisma.auditLog.count({
        where: { entity: "RoamingHold", entityId: hold.id, action: "roaming.hold.captured" },
      }),
    ).toBe(1);
  });

  it("второй CDR на тот же холд не переписывает основание списания", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    await captureHold({ holdId: hold.id, cdrId: "CDR-1", amount: 20.4 }, OPEN_ENV);

    await expect(
      captureHold({ holdId: hold.id, cdrId: "CDR-2", amount: 30 }, OPEN_ENV),
    ).rejects.toThrow();
  });

  it("отпущенный холд списать нельзя", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    await releaseHold({ holdId: hold.id, reason: "START_TIMEOUT" }, OPEN_ENV);

    await expect(
      captureHold({ holdId: hold.id, cdrId: "CDR-1", amount: 20 }, OPEN_ENV),
    ).rejects.toThrow();
  });
});

describe("доплата сверх холда", () => {
  it("записывает доплату поверх списанного холда", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    await captureHold({ holdId: hold.id, cdrId: "CDR-1", amount: 23 }, OPEN_ENV);

    const extra = await chargeExtraOnHold(
      { holdId: hold.id, cdrId: "CDR-1", amount: 4.6 },
      OPEN_ENV,
    );

    expect(extra.status).toBe("CAPTURED");
    expect(extra.extraAmount?.toString()).toBe("4.6");
    expect(extra.shortfall).toBeNull();
    expect(extra.extraAt).not.toBeNull();
  });

  it("нехватка средств остаётся долгом и названа числом", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    await captureHold({ holdId: hold.id, cdrId: "CDR-1", amount: 23 }, OPEN_ENV);

    const extra = await chargeExtraOnHold(
      { holdId: hold.id, cdrId: "CDR-1", amount: 4.6, shortfall: 4.6 },
      OPEN_ENV,
    );

    expect(extra.extraAmount).toBeNull();
    expect(extra.shortfall?.toString()).toBe("4.6");
  });

  it("доплата по чужому номеру записи не принимается", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);
    await captureHold({ holdId: hold.id, cdrId: "CDR-1", amount: 23 }, OPEN_ENV);

    await expect(
      chargeExtraOnHold({ holdId: hold.id, cdrId: "CDR-9", amount: 1 }, OPEN_ENV),
    ).rejects.toThrow();
  });

  it("доплата до списания невозможна", async () => {
    const { hold } = await openHold(input(), OPEN_ENV);

    await expect(
      chargeExtraOnHold({ holdId: hold.id, cdrId: "CDR-1", amount: 1 }, OPEN_ENV),
    ).rejects.toThrow();
  });
});
