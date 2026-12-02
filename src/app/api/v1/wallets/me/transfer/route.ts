// POST /v1/wallets/me/transfer — ТЗ §24, US-19.
// GET returns the remaining AML allowance for the transfer screen.
import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  domainError,
  idempotencyKey,
  idempotent,
  ok,
  parseBody,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { transfersOpen } from "@/lib/exchange/gates";
import { transferAllowance, transferKwh } from "@/lib/exchange/transfer-service";
import { requireZone } from "@/lib/exchange/zone-service";

const bodySchema = z.object({
  zoneId: z.string().min(1),
  toUsername: z.string().min(3).max(30),
  amountKwh: z.number().positive().max(100_000),
  note: z.string().max(200).optional().nullable(),
  requireConfirmation: z.boolean().optional(),
  // §25 SCA — ответ встроенного аутентификатора; форма у него своя, разбирает
  // её библиотека WebAuthn, поэтому здесь он проходит как есть.
  assertion: z.unknown().optional(),
});

export async function POST(req: NextRequest) {
  const user = await sessionUser({ scope: "trade" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const key = idempotencyKey(req);
  try {
    return await idempotent({
      endpoint: "POST /v1/wallets/me/transfer",
      key,
      userKey: user.id,
      body: parsed.data,
      run: async () => {
        const zone = await requireZone(parsed.data.zoneId);
        const transfer = await transferKwh({
          fromUserId: user.id,
          toUsername: parsed.data.toUsername,
          zoneId: zone.id,
          amountKwh: parsed.data.amountKwh,
          note: parsed.data.note ?? null,
          requireConfirmation: parsed.data.requireConfirmation,
          sca: (parsed.data.assertion ?? null) as never,
          idempotencyKey: key,
        });
        return { status: 201, data: { transfer } };
      },
    });
  } catch (err) {
    return domainError(err);
  }
}

export async function GET(req: NextRequest) {
  const user = await sessionUser({ scope: "trade" });
  if (!user) return unauthorized();

  const zoneParam = new URL(req.url).searchParams.get("zoneId");
  if (!zoneParam) return domainError(new Error("zoneId is required"));

  try {
    const zone = await requireZone(zoneParam);
    return ok({ open: transfersOpen(), allowance: await transferAllowance(user.id, zone.id) });
  } catch (err) {
    return domainError(err);
  }
}
