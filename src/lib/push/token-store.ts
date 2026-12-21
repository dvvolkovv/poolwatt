// Токены устройств — куда слать уведомление (§25, US-08 и US-29).
//
// Токен выдаёт приложению Firebase и живёт он до переустановки. Три правила
// этого файла записаны в схеме рядом с таблицей; здесь только то, как они
// исполняются:
//
//   * тот же токен от другой учётки **переезжает**, а прежняя строка
//     закрывается причиной `rebound`;
//   * отозванный токен не удаляется — по строке видно, почему уведомления
//     перестали приходить;
//   * наружу токен не отдаётся вовсе: в перечне устройств его нет, в журналах
//     и логах — только последние шесть знаков.

import type { PushPlatform, PushToken } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type RevokeReason = "self" | "rebound" | "provider-unregistered";

export type RegisterInput = {
  userId: string;
  token: string;
  platform: PushPlatform;
  deviceName?: string | null;
  locale?: string | null;
  appVersion?: string | null;
};

/** Хвост токена для журнала: по нему строку находят, а отправить по нему нельзя. */
export function tokenTail(token: string): string {
  return `…${token.slice(-6)}`;
}

export async function registerPushToken(input: RegisterInput): Promise<PushToken> {
  const existing = await prisma.pushToken.findUnique({ where: { token: input.token } });

  // Переезд между учётками: закрываем прежнюю строку и заводим новую, а не
  // переписываем `userId`. История «у кого был этот телефон» — часть ответа на
  // вопрос «кому ушло уведомление».
  //
  // К токену закрытой строки дописывается её id: сам токен уникален, и без
  // этого новую строку завести нельзя вовсе. Хвост токена при этом остаётся
  // узнаваемым — по нему и ищут строку в журнале.
  if (existing && existing.userId !== input.userId) {
    return prisma.$transaction(async (tx) => {
      await tx.pushToken.update({
        where: { id: existing.id },
        data: { token: `${input.token}#${existing.id}`, revokedAt: new Date(), revokedReason: "rebound" },
      });
      return tx.pushToken.create({
        data: {
          userId: input.userId,
          token: input.token,
          platform: input.platform,
          deviceName: input.deviceName ?? null,
          locale: input.locale ?? null,
          appVersion: input.appVersion ?? null,
        },
      });
    });
  }

  const fields = {
    platform: input.platform,
    deviceName: input.deviceName ?? existing?.deviceName ?? null,
    locale: input.locale ?? existing?.locale ?? null,
    appVersion: input.appVersion ?? existing?.appVersion ?? null,
    lastSeenAt: new Date(),
    // Повторная регистрация включает уведомления снова: человек заново дал
    // разрешение на этом же устройстве.
    revokedAt: null,
    revokedReason: null,
  };

  return prisma.pushToken.upsert({
    where: { token: input.token },
    create: { userId: input.userId, token: input.token, ...fields },
    update: fields,
  });
}

/** Живые токены учётки — то, по чему идёт отправка. */
export async function tokensForUser(userId: string): Promise<string[]> {
  const rows = await prisma.pushToken.findMany({
    where: { userId, revokedAt: null },
    select: { token: true },
    orderBy: { lastSeenAt: "desc" },
  });
  return rows.map((row) => row.token);
}

export type PushDevice = {
  id: string;
  platform: PushPlatform;
  deviceName: string | null;
  createdAt: Date;
  lastSeenAt: Date;
};

export async function listPushDevices(userId: string): Promise<PushDevice[]> {
  return prisma.pushToken.findMany({
    where: { userId, revokedAt: null },
    select: { id: true, platform: true, deviceName: true, createdAt: true, lastSeenAt: true },
    orderBy: { createdAt: "desc" },
  });
}

/** Выключить уведомления на своём устройстве. Чужое — `false`, без объяснений. */
export async function revokePushToken(userId: string, id: string): Promise<boolean> {
  const done = await prisma.pushToken.updateMany({
    where: { id, userId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: "self" satisfies RevokeReason },
  });
  return done.count > 0;
}

/**
 * Закрыть токен по самому токену — так отвечает провайдер: «такого устройства
 * нет». Учётка здесь не спрашивается: ответ пришёл об устройстве.
 */
export async function revokeTokenValue(token: string, reason: RevokeReason): Promise<void> {
  await prisma.pushToken.updateMany({
    where: { token, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
}
