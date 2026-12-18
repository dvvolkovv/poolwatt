// Единый реестр участников: кто этот человек в системе.
//
// Этап 0 единого ТЗ требует один путь листинга и кабинет по роли, причём у
// одного участника ролей может быть несколько. В коде роли уже есть — но
// размазаны по связям: компания, карточка производителя, закреплённая сеть,
// членство у подрядчика, доля в кооперативе, рабочая роль сотрудника. Этот
// файл сводит их в одно множество и ничего нового в базе не заводит.
//
// Почему чтение, а не таблица: право в `/v1` проверяется по самой связи
// (владелец компании, сотрудник с разрешением), и класть рядом вторую правду
// о том же — способ получить расхождение между реестром и доступом. Реестр
// отвечает на вопрос «что показать и какие модули включить», а не «можно ли».

import type { CompanyType } from "@prisma/client";
import { CoopMemberStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";

/** Перечень ролей ядра. Порядок важен: в нём роли и возвращаются. */
export const PARTICIPANT_ROLES = [
  "NETWORK_OWNER",
  "PRODUCER",
  "HOUSEHOLD",
  "WHOLESALE_BUYER",
  "CONTRACTOR",
  "COOP_MEMBER",
  "STAFF",
  "PLATFORM",
] as const;

export type ParticipantRole = (typeof PARTICIPANT_ROLES)[number];

/** Связи, из которых выводится роль. Снимок, а не запрос. */
export type ParticipantLinks = {
  /** Типы юрлиц, которыми человек владеет (`Company.ownerUserId`). */
  companyTypes: readonly CompanyType[];
  /** Карточка производителя на витрине закреплена за ним. */
  hasProducerCard: boolean;
  /** Карточка сети зарядок закреплена за ним. */
  hasNetwork: boolean;
  isContractor: boolean;
  isCoopMember: boolean;
  /** Сотрудник сети с рабочей ролью. */
  isStaff: boolean;
  /** Право ADMIN — единственная роль, которая берётся из `User.role`. */
  isPlatform: boolean;
  /**
   * Этап 2: дом как участник. Признак — своя строка `Company` типа
   * `HOUSEHOLD`: юрлица за домом нет, но путь листинга, кошелёк, объекты и
   * биржа у него те же, что у станции.
   */
  hasHouseholdAsset: boolean;
};

export function rolesFromLinks(links: ParticipantLinks): ParticipantRole[] {
  const has = (type: CompanyType) => links.companyTypes.includes(type);

  const matched: Record<ParticipantRole, boolean> = {
    NETWORK_OWNER: links.hasNetwork || has("OPERATOR"),
    PRODUCER: links.hasProducerCard || has("PRODUCER"),
    HOUSEHOLD: links.hasHouseholdAsset || has("HOUSEHOLD"),
    WHOLESALE_BUYER: has("WHOLESALE"),
    CONTRACTOR: links.isContractor,
    COOP_MEMBER: links.isCoopMember,
    STAFF: links.isStaff,
    PLATFORM: links.isPlatform,
  };

  return PARTICIPANT_ROLES.filter((role) => matched[role]);
}

/**
 * Связи одного человека. Каждый запрос здесь — тот же, которым живёт сама
 * страница раздела, как в `readCabinetContext`: расхождение между реестром и
 * страницей было бы обещанием пустого раздела.
 */
export async function readParticipantLinks(
  userId: string,
): Promise<ParticipantLinks> {
  const [companies, producer, network, membership, member, staff, user] =
    await Promise.all([
      prisma.company.findMany({
        where: { ownerUserId: userId },
        select: { type: true },
      }),
      prisma.producer.findFirst({
        where: { claimedById: userId },
        select: { id: true },
      }),
      prisma.chargerOperator.findFirst({
        where: { claimedById: userId },
        select: { id: true },
      }),
      prisma.contractorMember.findFirst({
        where: { userId },
        select: { contractorId: true },
      }),
      prisma.coopMember.findFirst({
        where: { userId, status: CoopMemberStatus.ACTIVE, shares: { gt: 0 } },
        select: { id: true },
      }),
      prisma.employee.findFirst({
        where: { userId, role: { permissions: { has: "workorders.read" } } },
        select: { id: true },
      }),
      prisma.user.findUnique({ where: { id: userId }, select: { role: true } }),
    ]);

  return {
    companyTypes: companies.map((company) => company.type),
    hasProducerCard: Boolean(producer),
    hasNetwork: Boolean(network),
    isContractor: Boolean(membership),
    isCoopMember: Boolean(member),
    isStaff: Boolean(staff),
    isPlatform: user?.role === "ADMIN",
    // Тип компании `HOUSEHOLD` уже даёт роль ниже; отдельного признака у дома
    // пока нет, и выдумывать его здесь нечем.
    hasHouseholdAsset: false,
  };
}

/** Роли участника по базе — для страниц и для слоя модулей. */
export async function readParticipantRoles(
  userId: string,
): Promise<ParticipantRole[]> {
  return rolesFromLinks(await readParticipantLinks(userId));
}
