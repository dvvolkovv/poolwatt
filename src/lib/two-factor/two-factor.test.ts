// §47 «вход с двухфакторной аутентификацией» — состояние фактора.
//
// Главное, что здесь проверяется: незавершённое включение ничего не охраняет
// (секрет создаётся в момент показа QR, и пока человек не ввёл код из
// приложения, никакого второго фактора у него нет), код не срабатывает дважды
// в своё окно, а код восстановления — ровно один раз.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { codeAt, stepFor } from "./totp";
import {
  RECOVERY_CODE_COUNT,
  TwoFactorError,
  beginEnrolment,
  confirmEnrolment,
  disableTwoFactor,
  hasTwoFactor,
  readSecret,
  verifySecondFactor,
} from "./two-factor";

const PREFIX = "test_2fa_";
let meId: string;

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { username: `${PREFIX}anna`, passwordHash: "x" },
  });
  meId = user.id;
});

beforeEach(async () => {
  await prisma.twoFactorRecoveryCode.deleteMany({ where: { userId: meId } });
  await prisma.userTwoFactor.deleteMany({ where: { userId: meId } });
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("beginEnrolment", () => {
  it("даёт секрет и ссылку для приложения, но фактора ещё нет", async () => {
    const started = await beginEnrolment(meId, "anna@example.com");
    expect(started.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(started.otpauthUrl).toContain("otpauth://totp/");
    expect(await hasTwoFactor(meId)).toBe(false);
  });

  it("секрет в базе лежит запечатанным, а не словами", async () => {
    const { secret } = await beginEnrolment(meId, "anna@example.com");
    const row = await prisma.userTwoFactor.findUnique({ where: { userId: meId } });
    expect(row?.secretEnc).not.toContain(secret);
    expect(await readSecret(meId)).toBe(secret);
  });

  it("повторный заход выдаёт новый секрет: старый QR мог остаться на экране", async () => {
    const first = await beginEnrolment(meId, "anna@example.com");
    const second = await beginEnrolment(meId, "anna@example.com");
    expect(second.secret).not.toBe(first.secret);
    expect(await readSecret(meId)).toBe(second.secret);
  });

  it("не трогает уже подтверждённый фактор", async () => {
    const { secret } = await beginEnrolment(meId, "anna@example.com");
    await confirmEnrolment(meId, codeAt(secret, stepFor(Date.now())));
    await expect(beginEnrolment(meId, "anna@example.com")).rejects.toThrow(TwoFactorError);
    expect(await readSecret(meId)).toBe(secret);
  });
});

describe("confirmEnrolment", () => {
  it("верный код включает фактор и выдаёт коды восстановления", async () => {
    const { secret } = await beginEnrolment(meId, "anna@example.com");
    const result = await confirmEnrolment(meId, codeAt(secret, stepFor(Date.now())));
    expect(result.recoveryCodes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(await hasTwoFactor(meId)).toBe(true);
  });

  it("коды восстановления хранятся хешами", async () => {
    const { secret } = await beginEnrolment(meId, "anna@example.com");
    const { recoveryCodes } = await confirmEnrolment(
      meId,
      codeAt(secret, stepFor(Date.now())),
    );
    const rows = await prisma.twoFactorRecoveryCode.findMany({ where: { userId: meId } });
    expect(rows).toHaveLength(RECOVERY_CODE_COUNT);
    for (const row of rows) expect(recoveryCodes).not.toContain(row.codeHash);
  });

  it("неверный код не включает ничего", async () => {
    await beginEnrolment(meId, "anna@example.com");
    await expect(confirmEnrolment(meId, "000000")).rejects.toThrow(TwoFactorError);
    expect(await hasTwoFactor(meId)).toBe(false);
  });

  it("без начатого включения подтверждать нечего", async () => {
    await expect(confirmEnrolment(meId, "123456")).rejects.toThrow(TwoFactorError);
  });

  it("пишет в журнал аудита — §47 «все действия пишутся в журнал»", async () => {
    const { secret } = await beginEnrolment(meId, "anna@example.com");
    await confirmEnrolment(meId, codeAt(secret, stepFor(Date.now())));
    const entries = await prisma.auditLog.findMany({
      where: { entity: "UserTwoFactor", entityId: meId },
    });
    expect(entries.map((e) => e.action)).toContain("two_factor.enabled");
  });
});

describe("verifySecondFactor", () => {
  // Включение само тратит свой шаг, поэтому вход проверяется следующим кодом —
  // так это и выглядит в жизни: включили в настройках, вошли позже.
  const enrolAt = 1_765_000_000_000;
  const loginAt = enrolAt + 60_000;

  async function enabled() {
    const { secret } = await beginEnrolment(meId, "anna@example.com");
    const { recoveryCodes } = await confirmEnrolment(
      meId,
      codeAt(secret, stepFor(enrolAt)),
      enrolAt,
    );
    return { secret, recoveryCodes };
  }

  it("принимает код из приложения", async () => {
    const { secret } = await enabled();
    expect(
      await verifySecondFactor(meId, codeAt(secret, stepFor(loginAt)), loginAt),
    ).toBe(true);
  });

  it("не принимает тот же код второй раз", async () => {
    const { secret } = await enabled();
    const code = codeAt(secret, stepFor(loginAt));
    expect(await verifySecondFactor(meId, code, loginAt)).toBe(true);
    expect(await verifySecondFactor(meId, code, loginAt)).toBe(false);
  });

  it("не принимает код, выданный до включения", async () => {
    const { secret } = await enabled();
    expect(
      await verifySecondFactor(meId, codeAt(secret, stepFor(enrolAt)), loginAt),
    ).toBe(false);
  });

  it("принимает код восстановления, и только один раз", async () => {
    const { recoveryCodes } = await enabled();
    expect(await verifySecondFactor(meId, recoveryCodes[0], loginAt)).toBe(true);
    expect(await verifySecondFactor(meId, recoveryCodes[0], loginAt)).toBe(false);
    expect(await verifySecondFactor(meId, recoveryCodes[1], loginAt)).toBe(true);
  });

  it("код восстановления узнаётся и без дефиса, и строчными буквами", async () => {
    const { recoveryCodes } = await enabled();
    const typed = recoveryCodes[0].replace("-", "").toLowerCase();
    expect(await verifySecondFactor(meId, typed, loginAt)).toBe(true);
  });

  it("у кого фактора нет — проверять нечего", async () => {
    expect(await verifySecondFactor(meId, "123456", loginAt)).toBe(false);
  });

  it("незавершённое включение не пускает", async () => {
    const { secret } = await beginEnrolment(meId, "anna@example.com");
    expect(
      await verifySecondFactor(meId, codeAt(secret, stepFor(loginAt)), loginAt),
    ).toBe(false);
  });
});

describe("disableTwoFactor", () => {
  it("снимает фактор вместе с кодами восстановления", async () => {
    const { secret } = await beginEnrolment(meId, "anna@example.com");
    await confirmEnrolment(meId, codeAt(secret, stepFor(Date.now())));
    await disableTwoFactor(meId);
    expect(await hasTwoFactor(meId)).toBe(false);
    expect(
      await prisma.twoFactorRecoveryCode.count({ where: { userId: meId } }),
    ).toBe(0);
  });
});
