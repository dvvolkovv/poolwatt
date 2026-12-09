// Карточка производителя — ТЗ §12, US-02.
//
// Правит её тот, кто заявил объект своим (`claimedById`), и никто больше:
// карточка — это то, что видит покупатель на бирже. До 2026-12-09 правило
// жило внутри серверного действия страницы, и метод `/v1` переспросить его
// было нечем.
//
// Пустая строка здесь значит «не указано», а не значение: иначе ссылка на
// сайт стала бы пустой ссылкой, а не отсутствующей.

import { prisma } from "@/lib/prisma";

export class ProducerCardError extends Error {}

export interface ProducerCardInput {
  displayName?: string;
  bio?: string | null;
  logoUrl?: string | null;
  websiteUrl?: string | null;
  twitterUrl?: string | null;
}

export interface ProducerProfileInput {
  description?: string | null;
  founded?: number | null;
  employees?: string | null;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  ceo?: string | null;
  stockTicker?: string | null;
}

function nullify(value: string | null | undefined): string | null {
  return value && value.trim() !== "" ? value.trim() : null;
}

/** Объект этого человека, или отказ. Чужой и несуществующий — одинаково. */
export async function requireClaimedProducer(producerId: string, userId: string) {
  const producer = await prisma.producer.findUnique({
    where: { id: producerId },
    select: { id: true, handle: true, claimedById: true },
  });
  if (!producer) throw new ProducerCardError("Producer not found");
  if (producer.claimedById !== userId) throw new ProducerCardError("Not your producer");
  return producer;
}

export async function saveProducerCard(
  producerId: string,
  userId: string,
  input: ProducerCardInput,
) {
  await requireClaimedProducer(producerId, userId);

  const data: Record<string, string | null> = {};
  if (input.displayName !== undefined) {
    const name = input.displayName.trim();
    if (!name) throw new ProducerCardError("A producer needs a display name");
    data.displayName = name;
  }
  if (input.bio !== undefined) data.bio = nullify(input.bio);
  if (input.logoUrl !== undefined) data.logoUrl = nullify(input.logoUrl);
  if (input.websiteUrl !== undefined) data.websiteUrl = nullify(input.websiteUrl);
  if (input.twitterUrl !== undefined) data.twitterUrl = nullify(input.twitterUrl);

  return prisma.producer.update({ where: { id: producerId }, data });
}

/**
 * Профиль — вторая половина карточки §12 (кто это, с какого года, чем
 * занимается). Одна запись на объект: то же имя второй раз — правка.
 */
export async function saveProducerProfile(
  producerId: string,
  userId: string,
  input: ProducerProfileInput,
) {
  await requireClaimedProducer(producerId, userId);

  const data: Record<string, string | number | null> = {};
  if (input.description !== undefined) data.description = nullify(input.description);
  if (input.founded !== undefined) data.founded = input.founded ?? null;
  if (input.employees !== undefined) data.employees = nullify(input.employees);
  if (input.website !== undefined) data.website = nullify(input.website);
  if (input.email !== undefined) data.email = nullify(input.email);
  if (input.phone !== undefined) data.phone = nullify(input.phone);
  if (input.address !== undefined) data.address = nullify(input.address);
  if (input.ceo !== undefined) data.ceo = nullify(input.ceo);
  if (input.stockTicker !== undefined) data.stockTicker = nullify(input.stockTicker);

  return prisma.producerProfile.upsert({
    where: { producerId },
    create: { producerId, ...data },
    update: data,
  });
}

/** Отвязать объект от себя: кабинет закрывается, объект остаётся в списке. */
export async function unlinkProducerClaim(producerId: string, userId: string) {
  await requireClaimedProducer(producerId, userId);
  return prisma.producer.update({
    where: { id: producerId },
    data: { claimedById: null, claimedAt: null },
  });
}
