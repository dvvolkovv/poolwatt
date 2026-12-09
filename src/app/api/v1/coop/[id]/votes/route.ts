// GET /v1/coop/{id}/votes — US-21 ("результаты видны после закрытия
// голосования"): open votes carry no tallies, closed ones carry the result.
//
// POST — созыв собрания (§21, O-7). Созывает председатель: владелец компании
// кооператива. До этого прогона голосование вообще нельзя было завести ни со
// страницы, ни методом — только руками в базе.
import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  cabinetError,
  forbidden,
  ok,
  parseBody,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { openMeeting, readMemberShares, readVoteOutcome } from "@/lib/exchange/coop-service";
import { prisma } from "@/lib/prisma";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const member = await readMemberShares(id, user.id);
  if (!member && user.role !== "ADMIN") return forbidden("Members only");

  const votes = await prisma.coopVote.findMany({
    where: { coopId: id },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return ok({
    votes: await Promise.all(
      votes.map(async (vote) => ({
        id: vote.id,
        question: vote.question,
        options: vote.options,
        status: vote.status,
        opensAt: vote.opensAt.toISOString(),
        closesAt: vote.closesAt.toISOString(),
        closedAt: vote.closedAt?.toISOString() ?? null,
        result: vote.status === "CLOSED" ? await readVoteOutcome(vote.id) : null,
      })),
    ),
  });
}

const openSchema = z.object({
  question: z.string().trim().min(3).max(500),
  options: z.array(z.string().trim().min(1).max(200)).min(2).max(20),
  closesAt: z.string().datetime(),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, openSchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const vote = await openMeeting({
      coopId: id,
      userId: user.id,
      question: parsed.data.question,
      options: parsed.data.options,
      closesAt: new Date(parsed.data.closesAt),
    });
    return ok(
      {
        vote: {
          id: vote.id,
          question: vote.question,
          options: vote.options,
          status: vote.status,
          opensAt: vote.opensAt.toISOString(),
          closesAt: vote.closesAt.toISOString(),
        },
      },
      201,
    );
  } catch (err) {
    return cabinetError(err);
  }
}
