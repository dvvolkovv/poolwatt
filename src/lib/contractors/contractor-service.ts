// Кабинет подрядчика — ТЗ §50, US-52.
//
// Подрядчик заявляет о себе, оператор платформы проверяет (§9), и только
// одобренный может откликаться на заявки о строительстве. До 2026-12-09
// правила жили внутри серверного действия страницы, причём набор полей был
// выписан дважды — в создании и в правке, — и в коде стояла честная записка
// «keep in sync». Теперь набор один (`contractorData`), и расходиться
// нечему.

import { prisma } from "@/lib/prisma";
import { contractorSchema, type ContractorInput } from "@/lib/contractor-schema";
import { slugify } from "@/lib/slugify";

export class ContractorError extends Error {}

function parse(input: ContractorInput) {
  const parsed = contractorSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path[0];
    throw new ContractorError(
      field ? `${String(field)}: ${issue?.message}` : (issue?.message ?? "Invalid contractor"),
    );
  }
  return parsed.data;
}

type Parsed = ReturnType<typeof parse>;

/**
 * Поля подрядчика — один набор на создание и на правку.
 *
 * Поля зарядок стираются, когда подрядчик сказал, что зарядками не
 * занимается: оставленный прошлый ответ врал бы в его карточке.
 */
function contractorData(d: Parsed) {
  return {
    entityType: d.entityType,
    displayName: d.displayName,
    legalName: d.legalName ?? null,
    registrationNumber: d.registrationNumber ?? null,
    country: d.country,
    city: d.city,
    foundedYear: d.foundedYear ?? null,
    workCategories: d.workCategories,
    renewableTypes: d.renewableTypes,
    countriesServed: d.countriesServed,
    bio: d.bio,
    websiteUrl: d.websiteUrl ?? null,
    logoUrl: d.logoUrl ?? null,
    contactEmail: d.contactEmail,
    contactPhone: d.contactPhone,
    providesEvCharging: d.providesEvCharging,
    evPowerSource: d.providesEvCharging ? (d.evPowerSource ?? null) : null,
    evStationCount: d.providesEvCharging ? (d.evStationCount ?? null) : null,
    evConnectorTypes: d.providesEvCharging ? (d.evConnectorTypes ?? []) : [],
    evPowerLevels: d.providesEvCharging ? (d.evPowerLevels ?? []) : [],
    evUsageType: d.providesEvCharging ? (d.evUsageType ?? null) : null,
    evMaxPowerKw: d.providesEvCharging ? (d.evMaxPowerKw ?? null) : null,
    evDescription: d.providesEvCharging ? (d.evDescription ?? null) : null,
  };
}

async function uniqueSlug(base: string): Promise<string> {
  const root = slugify(base);
  const taken = new Set(
    (
      await prisma.contractor.findMany({
        where: { slug: { startsWith: root } },
        select: { slug: true },
      })
    ).map((c) => c.slug),
  );
  if (!taken.has(root)) return root;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${root}-${n}`.slice(0, 60);
    if (!taken.has(candidate)) return candidate;
  }
  return `${root}-${Date.now()}`.slice(0, 60);
}

export async function createContractor(userId: string, input: ContractorInput) {
  const d = parse(input);
  const slug = await uniqueSlug(d.displayName);

  const created = await prisma.$transaction(async (tx) => {
    const contractor = await tx.contractor.create({ data: { slug, ...contractorData(d) } });
    // Заявитель — владелец: иначе никто не сможет править собственную заявку.
    await tx.contractorMember.create({
      data: { contractorId: contractor.id, userId, role: "OWNER" },
    });
    return contractor;
  });

  // Оператор узнаёт, что появилось на проверку. Письмо никогда не отменяет
  // заявку.
  try {
    const { sendContractorNewToAdmin } = await import("@/lib/resend-contractor");
    await sendContractorNewToAdmin(created);
  } catch (err) {
    console.error("[contractor] admin notification failed:", err);
  }

  return created;
}

/** Своя заявка на проверке. Чужая и несуществующая отвечают одинаково. */
async function myPendingContractor(id: string, userId: string, verb: string) {
  const contractor = await prisma.contractor.findUnique({
    where: { id },
    select: { id: true, status: true, displayName: true, country: true, entityType: true },
  });
  if (!contractor) throw new ContractorError("Contractor not found");

  const member = await prisma.contractorMember.findUnique({
    where: { contractorId_userId: { contractorId: id, userId } },
    select: { role: true },
  });
  if (member?.role !== "OWNER") throw new ContractorError("Contractor not found");

  // Одобренную карточку правит оператор: по ней уже принято решение, и
  // подрядчик, переписав её, обошёл бы проверку §9.
  if (contractor.status !== "PENDING") {
    throw new ContractorError(`Cannot ${verb} a contractor that is no longer PENDING`);
  }
  return contractor;
}

export async function updateContractor(id: string, userId: string, input: ContractorInput) {
  await myPendingContractor(id, userId, "edit");
  const d = parse(input);
  return prisma.contractor.update({ where: { id }, data: contractorData(d) });
}

export async function withdrawContractor(id: string, userId: string): Promise<void> {
  const contractor = await myPendingContractor(id, userId, "withdraw");

  // Записи участников уходят каскадом.
  await prisma.contractor.delete({ where: { id } });

  try {
    const { sendContractorWithdrawnToAdmin } = await import("@/lib/resend-contractor");
    await sendContractorWithdrawnToAdmin(contractor);
  } catch (err) {
    console.error("[contractor] withdraw notification failed:", err);
  }
}
