// PUT, DELETE /v1/contractors/{id} — ТЗ §50, US-52, O-7.
//
// Правка своей заявки и снятие её с проверки. И то и другое — только пока
// решения нет: одобренную карточку переписывал бы подрядчик в обход
// проверки §9, а снятая одобренная исчезла бы из каталога вместе со своими
// откликами.

import type { NextRequest } from "next/server";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { contractorSchema } from "@/lib/contractor-schema";
import {
  ContractorError,
  updateContractor,
  withdrawContractor,
} from "@/lib/contractors/contractor-service";

type Params = { params: Promise<{ id: string }> };

function errorResponse(err: ContractorError) {
  return fail(err.message, /not found/i.test(err.message) ? 404 : 400);
}

export async function PUT(req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, contractorSchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const updated = await updateContractor(id, user.id, parsed.data);
    return ok({ contractor: { id: updated.id, slug: updated.slug, status: updated.status } });
  } catch (err) {
    if (err instanceof ContractorError) return errorResponse(err);
    throw err;
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  try {
    await withdrawContractor(id, user.id);
  } catch (err) {
    if (err instanceof ContractorError) return errorResponse(err);
    throw err;
  }
  return ok({ withdrawn: id });
}
