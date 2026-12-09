// GET/POST /v1/companies/{id}/listing-application — черновик заявки §4, O-7.
//
// Заявка на листинг заполняется в два приёма: сначала черновик, потом в него
// кладут документы KYB, и только потом она уходит оператору. Черновика как
// адреса не было, поэтому нативный клиент не мог начать подачу вовсе: метод
// `POST /v1/listing-applications` требовал документы ссылками, то есть
// заранее выложенные куда-то ещё.
//
// POST создаёт черновик или возвращает уже открытый: второй вызов не плодит
// вторую заявку, поэтому ключ идемпотентности ему не нужен.

import { forbidden, notFound, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { documentsOf, draftApplicationFor } from "@/lib/exchange/listing-service";
import { prisma } from "@/lib/prisma";

async function companyOfActor(companyId: string, user: { id: string; role: string }) {
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { id: true, legalName: true, ownerUserId: true },
  });
  if (!company) return { status: "not-found" as const };
  if (company.ownerUserId !== user.id && user.role !== "ADMIN") {
    return { status: "forbidden" as const };
  }
  return { status: "ok" as const, company };
}

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const guard = await companyOfActor(id, user);
  if (guard.status === "not-found") return notFound("Company not found");
  if (guard.status === "forbidden") return forbidden("This company belongs to someone else");

  const draft = await draftApplicationFor(id);
  return ok(
    {
      application: {
        id: draft.id,
        companyId: id,
        status: draft.status,
        documents: documentsOf(draft),
      },
    },
    201,
  );
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser({ scope: "read" });
  if (!user) return unauthorized();

  const { id } = await params;
  const guard = await companyOfActor(id, user);
  if (guard.status === "not-found") return notFound("Company not found");
  if (guard.status === "forbidden") return forbidden("This company belongs to someone else");

  const application = await prisma.listingApplication.findFirst({
    where: { companyId: id },
    orderBy: { createdAt: "desc" },
  });
  if (!application) return notFound("No application yet");

  return ok({
    application: {
      id: application.id,
      companyId: id,
      status: application.status,
      submittedAt: application.submittedAt?.toISOString() ?? null,
      decidedAt: application.decidedAt?.toISOString() ?? null,
      decisionComment: application.decisionComment,
      documents: documentsOf(application),
    },
  });
}
