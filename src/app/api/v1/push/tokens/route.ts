// POST /v1/push/tokens — зарегистрировать токен этого устройства (§25).
// GET  /v1/push/tokens — свои устройства, которым приходят уведомления.
//
// Сам токен наружу не отдаётся: в перечне — платформа, имя и отметки. Токен
// позволяет слать уведомления от нашего имени, и ответу API там не место.

import { NextRequest } from "next/server";
import { z } from "zod";

import { ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { listPushDevices, registerPushToken } from "@/lib/push/token-store";

const Body = z.object({
  token: z.string().trim().min(16).max(4096),
  platform: z.enum(["IOS", "ANDROID", "WEB"]),
  deviceName: z.string().trim().max(80).optional(),
  locale: z.string().trim().max(16).optional(),
  appVersion: z.string().trim().max(32).optional(),
});

export async function GET() {
  const user = await sessionUser();
  if (!user) return unauthorized();
  return ok({ devices: await listPushDevices(user.id) });
}

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, Body);
  if ("response" in parsed) return parsed.response;

  const row = await registerPushToken({
    userId: user.id,
    token: parsed.data.token,
    platform: parsed.data.platform,
    deviceName: parsed.data.deviceName ?? null,
    locale: parsed.data.locale ?? null,
    appVersion: parsed.data.appVersion ?? null,
  });

  return ok({ device: { id: row.id, platform: row.platform, deviceName: row.deviceName } }, 201);
}
