// GET, POST /v1/contractors — ТЗ §50, US-52, O-7.
//
// Заявка подрядчика о себе и список своих заявок. Публичный каталог
// подрядчиков — другое дело и другая страница; здесь кабинет: то, чем
// распоряжается сам подрядчик.
//
// Одобряет оператор платформы (§9), поэтому заявка рождается на проверке, и
// откликаться на стройки она сможет только после решения.

import type { NextRequest } from "next/server";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { contractorSchema } from "@/lib/contractor-schema";
import { ContractorError, createContractor } from "@/lib/contractors/contractor-service";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const rows = await prisma.contractor.findMany({
    where: { members: { some: { userId: user.id } } },
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { claims: true } } },
  });

  return ok({
    contractors: rows.map((c) => ({
      id: c.id,
      slug: c.slug,
      displayName: c.displayName,
      status: c.status,
      adminNote: c.adminNote,
      country: c.country,
      city: c.city,
      workCategories: c.workCategories,
      renewableTypes: c.renewableTypes,
      countriesServed: c.countriesServed,
      providesEvCharging: c.providesEvCharging,
      claims: c._count.claims,
      createdAt: c.createdAt.toISOString(),
    })),
  });
}

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, contractorSchema);
  if ("response" in parsed) return parsed.response;

  try {
    const created = await createContractor(user.id, parsed.data);
    return ok(
      { contractor: { id: created.id, slug: created.slug, status: created.status } },
      201,
    );
  } catch (err) {
    if (err instanceof ContractorError) return fail(err.message, 400);
    throw err;
  }
}
