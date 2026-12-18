// PATCH /v1/listing-applications/{id}/decision — ТЗ §15, US-02.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { domainError, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { decideApplication } from "@/lib/exchange/listing-service";
import { sendListingDecisionToOwner } from "@/lib/resend-listing";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const bodySchema = z
  .object({
    approve: z.boolean(),
    comment: z.string().max(2000).optional().nullable(),
    screeningNote: z.string().max(2000).optional().nullable(),
  })
  // US-02: "отказ требует комментария" — enforced here as well as in the
  // service, so the API contract documents it.
  .refine((v) => v.approve || Boolean(v.comment?.trim()), {
    message: "A rejection requires a comment",
    path: ["comment"],
  });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const { id } = await params;
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const before = await prisma.listingApplication.findUnique({ where: { id } });
    const actor = adminFromRequest(operator.id, req);
    const result = await decideApplication(
      {
        applicationId: id,
        reviewerId: operator.id,
        approve: parsed.data.approve,
        comment: parsed.data.comment ?? null,
        screeningNote: parsed.data.screeningNote ?? null,
      },
      // То же действие, что решение на странице заявки, — и то же имя в журнале.
      (tx, decision) =>
        recordAdminAction(
          {
            actor,
            action: "listing.decided",
            targetType: "ListingApplication",
            targetId: id,
            before,
            after: decision.application,
            details: {
              approve: parsed.data.approve,
              accountId: decision.accountId,
              promotedAssets: decision.promotedAssets,
            },
          },
          tx,
        ),
    );
    await sendListingDecisionToOwner({
      applicationId: id,
      ownerUserId: result.ownerUserId,
      approved: parsed.data.approve,
      comment: parsed.data.comment ?? null,
    });
    return ok({
      application: {
        id: result.application.id,
        status: result.application.status,
        decidedAt: result.application.decidedAt?.toISOString() ?? null,
        decisionComment: result.application.decisionComment,
      },
      accountId: result.accountId,
      promotedAssets: result.promotedAssets,
    });
  } catch (err) {
    return domainError(err);
  }
}
