// Очереди оператора платформы — ТЗ §9, §29.4, §41, §46, §50.
//
// Главный вопрос дня оператора — «что ждёт решения». До 2026-12-09 ответ
// складывался из шести разных страниц, и потому модерация упиралась в одного
// человека с браузером: очередь нельзя было ни раздать, ни поставить на
// расписание, ни показать внешней системе контроля.
//
// Считается только то, что действительно ждёт: черновик пункта и черновик
// материала в очереди не стоят — их автор ещё не отправил.

import type {
  BuildRequestStatus,
  ContractorStatus,
  ListingApplicationStatus,
  MarketingStatus,
  PointStatus,
  ReceiptClaimStatus,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";

// Сколько в каждой очереди — это `readAdminQueues` в `overview.ts`: число на
// карточке панели и число в ответе метода должны быть одним и тем же числом.
// Здесь — сами списки.

const TAKE = 100;

/** §29.4 — карточки пунктов в заданном состоянии, старшие сверху. */
export async function readPointQueue(status: PointStatus) {
  const rows = await prisma.acceptancePoint.findMany({
    where: { status },
    orderBy: [{ submittedAt: "asc" }, { createdAt: "asc" }],
    take: TAKE,
    include: {
      operator: { select: { id: true, displayName: true } },
      _count: { select: { connectors: true } },
    },
  });
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    status: p.status,
    country: p.country,
    city: p.city,
    connectors: p._count.connectors,
    operator: p.operator ? { id: p.operator.id, name: p.operator.displayName } : null,
    reviewNote: p.reviewNote,
    submittedAt: p.submittedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
  }));
}

/** §41 — материалы партнёров в заданном состоянии. */
export async function readContentQueue(status: MarketingStatus) {
  const rows = await prisma.marketingContent.findMany({
    where: { status },
    orderBy: [{ submittedAt: "asc" }, { createdAt: "asc" }],
    take: TAKE,
    include: {
      operator: { select: { id: true, displayName: true } },
      assets: { orderBy: { position: "asc" }, select: { id: true, contentType: true } },
    },
  });
  return rows.map((c) => ({
    id: c.id,
    type: c.type,
    title: c.title,
    body: c.body,
    linkUrl: c.linkUrl,
    status: c.status,
    placements: c.placements,
    audience: c.audience,
    reviewNote: c.reviewNote,
    operator: { id: c.operator.id, name: c.operator.displayName },
    assets: c.assets.map((a) => ({
      id: a.id,
      contentType: a.contentType,
      url: `/api/v1/marketing/media/${a.id}`,
    })),
    submittedAt: c.submittedAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
  }));
}

/** §4, §12 — заявки на листинг в заданном состоянии. */
export async function readListingQueue(status: ListingApplicationStatus) {
  const rows = await prisma.listingApplication.findMany({
    where: { status },
    orderBy: [{ submittedAt: "asc" }, { createdAt: "asc" }],
    take: TAKE,
    include: {
      company: {
        select: {
          id: true,
          legalName: true,
          country: true,
          type: true,
          kybStatus: true,
          _count: { select: { assets: true } },
        },
      },
    },
  });
  return rows.map((a) => ({
    id: a.id,
    status: a.status,
    decisionComment: a.decisionComment,
    company: {
      id: a.company.id,
      legalName: a.company.legalName,
      country: a.company.country,
      type: a.company.type,
      kybStatus: a.company.kybStatus,
      assets: a.company._count.assets,
    },
    submittedAt: a.submittedAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
  }));
}

/** §50 — заявки подрядчиков о себе. */
export async function readContractorQueue(status: ContractorStatus) {
  const rows = await prisma.contractor.findMany({
    where: { status },
    orderBy: { createdAt: "asc" },
    take: TAKE,
    include: { members: { where: { role: "OWNER" }, select: { userId: true } } },
  });
  return rows.map((c) => ({
    id: c.id,
    slug: c.slug,
    displayName: c.displayName,
    legalName: c.legalName,
    status: c.status,
    country: c.country,
    city: c.city,
    workCategories: c.workCategories,
    renewableTypes: c.renewableTypes,
    providesEvCharging: c.providesEvCharging,
    adminNote: c.adminNote,
    ownerUserId: c.members[0]?.userId ?? null,
    createdAt: c.createdAt.toISOString(),
  }));
}

/** §50 — заявки о строительстве в заданном состоянии. */
export async function readBuildRequestQueue(status: BuildRequestStatus) {
  const rows = await prisma.buildRequest.findMany({
    where: { status },
    orderBy: { createdAt: "asc" },
    take: TAKE,
    include: {
      user: { select: { id: true, username: true, name: true, phone: true } },
      _count: { select: { claims: true, producerClaims: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    source: r.source,
    peakKw: Number(r.peakKw),
    wantPowerbank: r.wantPowerbank,
    wantEvCharger: r.wantEvCharger,
    country: r.country,
    city: r.city,
    addressLine: r.addressLine,
    budget: r.budget,
    timeline: r.timeline,
    adminNote: r.adminNote,
    // Оператор звонит хозяину дома, поэтому контакты здесь уместны: он и
    // без того видит их на своей странице.
    owner: { id: r.user.id, username: r.user.username, name: r.user.name, phone: r.user.phone },
    claims: r._count.claims + r._count.producerClaims,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** §46 — чеки, возвращённые в поддержку. */
export async function readClaimQueueView(status?: ReceiptClaimStatus) {
  const { readClaimQueue } = await import("@/lib/receipts/receipt-claims");
  const rows = await readClaimQueue(status);
  return rows.map((c) => ({
    id: c.id,
    receiptId: c.receiptId,
    receiptNumber: c.receiptNumber,
    operatorId: c.operatorId,
    operatorName: c.operatorName,
    claimedBy: c.claimedBy,
    reason: c.reason,
    comment: c.comment,
    status: c.status,
    resolution: c.resolution,
    resolvedAt: c.resolvedAt?.toISOString() ?? null,
    createdAt: c.createdAt.toISOString(),
    issuedReceiptId: c.issuedReceiptId,
    issuedReceiptNumber: c.issuedReceiptNumber,
  }));
}
