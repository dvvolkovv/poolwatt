// Правила страницы настроек — ТЗ §15, §25, §46, O-7.
//
// Главное, что проверяется: смена пароля гасит выданные токены (решение этого
// прогона), первый пароль нельзя поставить поверх существующего, чужой адрес
// почты не присваивается, а отвязать Taler ID без пароля нельзя — иначе
// человек запер бы сам себя снаружи.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("@/lib/resend", () => ({ sendVerificationEmail: vi.fn(async () => undefined) }));

import { sendVerificationEmail } from "@/lib/resend";
import { prisma } from "@/lib/prisma";
import { refreshSessionToken } from "@/lib/account-state/session-token";
import { hashPassword, verifyPassword } from "@/lib/password";
import { mintToken, verifyUserToken } from "@/lib/api-tokens/token-service";
import { TALERID_PROVIDER_ID } from "@/lib/talerid/config";
import {
  SettingsError,
  changePassword,
  deleteOwnAccount,
  readAccountSettings,
  requestEmailChange,
  setFirstPassword,
  unlinkTalerId,
  updatePreferences,
  updateProfile,
  updateReceiptDelivery,
} from "./settings-service";

const PREFIX = "test_settings_";
const LOCALES = ["en", "ru", "sk", "lt", "uk"];

let meId: string;
let strangerId: string;

async function makeUser(name: string, password: string | null) {
  const user = await prisma.user.create({
    data: {
      username: `${PREFIX}${name}`,
      passwordHash: password ? await hashPassword(password) : null,
    },
  });
  return user.id;
}

async function wipe() {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();
  meId = await makeUser("me", "Str0ngPass!2026");
  strangerId = await makeUser("stranger", "Str0ngPass!2026");
  await prisma.user.update({
    where: { id: strangerId },
    data: { email: `${PREFIX}taken@example.com` },
  });
});

afterAll(async () => {
  await wipe();
});

describe("readAccountSettings", () => {
  it("рассказывает, есть ли пароль и привязка, и не отдаёт хеш", async () => {
    const view = await readAccountSettings(meId);
    expect(view).not.toBeNull();
    expect(view!.hasPassword).toBe(true);
    expect(view!.talerIdLinked).toBe(false);
    expect(JSON.stringify(view)).not.toMatch(/\$2[aby]\$/);
  });

  it("на чужой идентификатор отвечает null, а не чужими настройками", async () => {
    expect(await readAccountSettings("nosuchuser")).toBeNull();
  });
});

describe("updateProfile", () => {
  it("пишет имя и телефон, пустая строка очищает", async () => {
    await updateProfile(meId, { name: "Anna Example", phone: "+421900111222" });
    let user = await prisma.user.findUniqueOrThrow({ where: { id: meId } });
    expect(user.name).toBe("Anna Example");
    expect(user.phone).toBe("+421900111222");

    await updateProfile(meId, { name: "", phone: null });
    user = await prisma.user.findUniqueOrThrow({ where: { id: meId } });
    expect(user.name).toBeNull();
    expect(user.phone).toBeNull();
  });

  it("телефон не в формате E.164 не проходит", async () => {
    await expect(updateProfile(meId, { phone: "0900 111 222" })).rejects.toThrow(SettingsError);
  });

  it("день рождения §42 — пара: один день без месяца не записывается", async () => {
    await expect(updateProfile(meId, { birthDay: 30 })).rejects.toThrow(SettingsError);
    await updateProfile(meId, { birthDay: 30, birthMonth: 4 });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: meId } });
    expect([user.birthDay, user.birthMonth]).toEqual([30, 4]);
  });

  it("31 февраля не бывает", async () => {
    await expect(updateProfile(meId, { birthDay: 31, birthMonth: 2 })).rejects.toThrow(
      SettingsError,
    );
  });

  it("пустой запрос — это ошибка, а не молчаливое «сохранено»", async () => {
    await expect(updateProfile(meId, {})).rejects.toThrow(SettingsError);
  });
});

describe("changePassword", () => {
  it("меняет пароль и гасит все живые токены", async () => {
    const userId = await makeUser("rotator", "Str0ngPass!2026");
    const minted = await mintToken(userId, { name: "phone", scopes: ["read"] });
    expect(await verifyUserToken(minted.token)).not.toBeNull();

    const { revokedTokens } = await changePassword(userId, {
      currentPassword: "Str0ngPass!2026",
      newPassword: "An0therPass!2026",
    });

    expect(revokedTokens).toBe(1);
    expect(await verifyUserToken(minted.token)).toBeNull();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await verifyPassword("An0therPass!2026", user.passwordHash!)).toBe(true);
  });

  // Пункт 6 дополнения от 2026-12-16: смена пароля гасит и сеансы браузера.
  // Личные токены §15 гасятся отзывом, а JWT отзывать нечем — он подписан и
  // лежит в куке; гасит его поднятая версия.
  it("поднимает версию токенов: старый сеанс браузера не переживает смену", async () => {
    const userId = await makeUser("versioned", "Str0ngPass!2026");
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).tokenVersion;
    const stale = { userId, tokenVersion: before };

    await changePassword(userId, {
      currentPassword: "Str0ngPass!2026",
      newPassword: "An0therPass!2026",
    });

    const after = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).tokenVersion;
    expect(after).toBe(before + 1);
    expect(await refreshSessionToken(stale)).toBeNull();
  });

  it("снимает замок §47 на попытки входа", async () => {
    const userId = await makeUser("locked", "Str0ngPass!2026");
    await prisma.user.update({
      where: { id: userId },
      data: { failedLogins: 10, lockedUntil: new Date(Date.now() + 600_000) },
    });
    await changePassword(userId, {
      currentPassword: "Str0ngPass!2026",
      newPassword: "An0therPass!2026",
    });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.failedLogins).toBe(0);
    expect(user.lockedUntil).toBeNull();
  });

  it("неверный текущий пароль не меняет ничего и называет поле", async () => {
    const userId = await makeUser("wrongcurrent", "Str0ngPass!2026");
    await expect(
      changePassword(userId, { currentPassword: "nope", newPassword: "An0therPass!2026" }),
    ).rejects.toMatchObject({ field: "currentPassword" });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await verifyPassword("Str0ngPass!2026", user.passwordHash!)).toBe(true);
  });

  it("тот же пароль заново — отказ", async () => {
    const userId = await makeUser("samepass", "Str0ngPass!2026");
    await expect(
      changePassword(userId, {
        currentPassword: "Str0ngPass!2026",
        newPassword: "Str0ngPass!2026",
      }),
    ).rejects.toThrow(SettingsError);
  });

  it("аккаунту без пароля менять нечего", async () => {
    const userId = await makeUser("nopass", null);
    await expect(
      changePassword(userId, { currentPassword: "x", newPassword: "An0therPass!2026" }),
    ).rejects.toThrow(/не задан/i);
  });
});

describe("setFirstPassword", () => {
  it("ставит первый пароль аккаунту Taler ID", async () => {
    const userId = await makeUser("firstpass", null);
    await setFirstPassword(userId, "An0therPass!2026");
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await verifyPassword("An0therPass!2026", user.passwordHash!)).toBe(true);
  });

  it("первый пароль тоже поднимает версию", async () => {
    const userId = await makeUser("firstpassver", null);
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).tokenVersion;
    await setFirstPassword(userId, "An0therPass!2026");
    const after = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).tokenVersion;
    expect(after).toBe(before + 1);
  });

  it("не переписывает существующий пароль", async () => {
    const userId = await makeUser("hadpass", "Str0ngPass!2026");
    await expect(setFirstPassword(userId, "An0therPass!2026")).rejects.toThrow(/уже задан/i);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await verifyPassword("Str0ngPass!2026", user.passwordHash!)).toBe(true);
  });
});

describe("requestEmailChange", () => {
  it("пишет письмо и не присваивает адрес до перехода по ссылке", async () => {
    vi.mocked(sendVerificationEmail).mockClear();
    const userId = await makeUser("mailer", "Str0ngPass!2026");
    const result = await requestEmailChange(userId, {
      email: `  ${PREFIX}New@Example.com `,
      locale: "sk",
    });

    expect(result.email).toBe(`${PREFIX}new@example.com`);
    expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.email).toBeNull();
    expect(user.preferredLocale).toBe("sk");

    const view = await readAccountSettings(userId);
    expect(view!.pendingEmail).toBe(`${PREFIX}new@example.com`);
  });

  it("чужой адрес не отдаётся", async () => {
    const userId = await makeUser("thief", "Str0ngPass!2026");
    await expect(
      requestEmailChange(userId, { email: `${PREFIX}taken@example.com` }),
    ).rejects.toMatchObject({ field: "email" });
  });

  it("четвёртое письмо за час на один адрес не уходит", async () => {
    const userId = await makeUser("spammer", "Str0ngPass!2026");
    const email = `${PREFIX}limit@example.com`;
    for (let i = 0; i < 3; i += 1) {
      await requestEmailChange(userId, { email });
    }
    await expect(requestEmailChange(userId, { email })).rejects.toThrow(/через час/i);
  });
});

describe("updatePreferences", () => {
  it("пишет язык, валюту и тему", async () => {
    await updatePreferences(meId, { locale: "lt", currency: "EUR", theme: "dark" }, LOCALES);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: meId } });
    expect([user.preferredLocale, user.preferredCurrency, user.preferredTheme]).toEqual([
      "lt",
      "EUR",
      "dark",
    ]);
  });

  it("неизвестный язык и выдуманная валюта не записываются", async () => {
    await expect(
      updatePreferences(meId, { locale: "xx", currency: "XYZ" }, LOCALES),
    ).rejects.toThrow(SettingsError);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: meId } });
    expect(user.preferredLocale).toBe("lt");
  });
});

describe("updateReceiptDelivery", () => {
  it("§46 — обе галки снимаются, а не только ставятся", async () => {
    await updateReceiptDelivery(meId, { email: false, push: true });
    let user = await prisma.user.findUniqueOrThrow({ where: { id: meId } });
    expect([user.receiptEmail, user.receiptPush]).toEqual([false, true]);

    await updateReceiptDelivery(meId, { email: true, push: false });
    user = await prisma.user.findUniqueOrThrow({ where: { id: meId } });
    expect([user.receiptEmail, user.receiptPush]).toEqual([true, false]);
  });
});

describe("unlinkTalerId", () => {
  it("отвязывает, когда пароль есть", async () => {
    const userId = await makeUser("linked", "Str0ngPass!2026");
    await prisma.account.create({
      data: {
        userId,
        type: "oidc",
        provider: TALERID_PROVIDER_ID,
        providerAccountId: `${PREFIX}linked`,
      },
    });
    await unlinkTalerId(userId);
    expect(
      await prisma.account.count({ where: { userId, provider: TALERID_PROVIDER_ID } }),
    ).toBe(0);
  });

  it("без пароля не отвязывает: это единственная дорога внутрь", async () => {
    const userId = await makeUser("onlylink", null);
    await prisma.account.create({
      data: {
        userId,
        type: "oidc",
        provider: TALERID_PROVIDER_ID,
        providerAccountId: `${PREFIX}onlylink`,
      },
    });
    await expect(unlinkTalerId(userId)).rejects.toThrow("password_required");
    expect(
      await prisma.account.count({ where: { userId, provider: TALERID_PROVIDER_ID } }),
    ).toBe(1);
  });
});

describe("deleteOwnAccount", () => {
  it("удаляет по своему нику, регистр не важен", async () => {
    const userId = await makeUser("goodbye", "Str0ngPass!2026");
    await deleteOwnAccount(userId, `  ${PREFIX.toUpperCase()}GOODBYE `);
    expect(await prisma.user.findUnique({ where: { id: userId } })).toBeNull();
  });

  it("чужой ник не подтверждение", async () => {
    const userId = await makeUser("stays", "Str0ngPass!2026");
    await expect(deleteOwnAccount(userId, `${PREFIX}me`)).rejects.toMatchObject({
      field: "confirm",
    });
    expect(await prisma.user.findUnique({ where: { id: userId } })).not.toBeNull();
  });
});
