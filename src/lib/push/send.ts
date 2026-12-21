// Отправка уведомления человеку — единственная дверь для шести мест, которые
// его зовут: авария, наряд, подарок, итог зарядки за сутки, 80 % удержания и
// конец окна брони.
//
// Два правила, на которых всё держится:
//
//   * **Закрытый гейт — ответ, а не исключение.** Каждое из шести мест сначала
//     отправляет письмо; упавший или невозможный push не должен отменять
//     письмо. Поэтому ответ — `skipped: "gate-closed"`, и перечень каналов
//     вызывающий пишет **по итогу**, а не по намерению. До 21.12 было ровно
//     наоборот: в перечень дописывали «push», ничего не отправив.
//   * **Мёртвый токен закрывается сразу, живой — никогда.** «Такого устройства
//     нет» — это об устройстве; 503, таймаут и незагруженный ключ APNs — о нас
//     или о провайдере. Отозвать по вторым значило бы отключить уведомления
//     живому человеку из-за своей же поломки.

import { pushOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import { fcmSend, type FcmResult, type PushMessage } from "./fcm";
import { revokeTokenValue, tokenTail, tokensForUser } from "./token-store";

type Env = Record<string, string | undefined>;

export type PushSendResult = {
  sent: number;
  failed: number;
  revoked: number;
  /** Почему не отправляли вовсе: гейт закрыт или устройств нет. */
  skipped: "gate-closed" | "no-devices" | null;
  /** Причины неудач — с хвостом токена, без самого токена. */
  errors: string[];
};

export type SendDeps = {
  send?: (token: string, message: PushMessage, env: Env) => Promise<FcmResult>;
};

export type { PushMessage };

export async function sendPushToUser(
  userId: string,
  message: PushMessage,
  env: Env = process.env,
  deps: SendDeps = {},
): Promise<PushSendResult> {
  const out: PushSendResult = { sent: 0, failed: 0, revoked: 0, skipped: null, errors: [] };

  if (!pushOpen(env)) {
    out.skipped = "gate-closed";
    return out;
  }

  const tokens = await tokensForUser(userId);
  if (tokens.length === 0) {
    out.skipped = "no-devices";
    return out;
  }

  const send = deps.send ?? ((token, body, environment) => fcmSend(token, body, environment));

  for (const token of tokens) {
    try {
      const result = await send(token, message, env);
      if (result.ok) {
        out.sent += 1;
        await prisma.pushToken.updateMany({
          where: { token },
          data: { lastSeenAt: new Date() },
        });
        continue;
      }

      out.failed += 1;
      out.errors.push(`${tokenTail(token)}: ${result.error ?? "провайдер отказал"}`);
      if (result.unregistered) {
        await revokeTokenValue(token, "provider-unregistered");
        out.revoked += 1;
      }
    } catch (error) {
      // Сюда попадает только поломка у нас: сам `fcmSend` отказы провайдера
      // возвращает ответом. Уронить вызывающего нельзя — за ним письмо.
      out.failed += 1;
      out.errors.push(
        `${tokenTail(token)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return out;
}

/**
 * Перечень каналов для журнала: «push» попадает в него, только если хоть одно
 * устройство уведомление приняло.
 */
export function pushChannel(result: PushSendResult): string[] {
  return result.sent > 0 ? ["push"] : [];
}
