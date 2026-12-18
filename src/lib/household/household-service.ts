// Домохозяйство как участник площадки (этап 2 единого ТЗ).
//
// Дом не юрлицо, но путь у него тот же, что у станции и производителя: одна
// регистрация, одна заявка на листинг, кабинет по роли. Поэтому за домом
// стоит обычная строка `Company` типа `HOUSEHOLD` — и дом сразу получает
// кошелёк, объекты, ключи телеметрии, биржу и пульт, без второй ветки кода.
//
// Чего здесь намеренно нет: финансирования установки и очереди на монтаж.
// Они идут через смарт-контракт эскроу, которого нет, и выдумывать его
// нельзя — это этап 4 и решение владельца.

import type { AssetKind, Prisma, PrismaClient } from "@prisma/client";

import { createAsset } from "@/lib/exchange/asset-service";
import { num } from "@/lib/exchange/decimal";
import { roundKwh } from "@/lib/exchange/precision";
import { createCompany } from "@/lib/exchange/listing-service";
import { prisma } from "@/lib/prisma";

type Db = PrismaClient | Prisma.TransactionClient;

export class HouseholdError extends Error {}

/** Типы объектов, которые бывают у дома. Ветряк на крыше — не наш случай. */
export const HOUSEHOLD_ASSET_KINDS: AssetKind[] = ["SOLAR", "STORAGE", "HOUSEHOLD"];

export type HouseholdAssetView = {
  id: string;
  kind: AssetKind;
  name: string;
  capacityKw: number;
  storageKwh: number | null;
  storedKwh: number;
  status: string;
  todayKwh: number;
  monthKwh: number;
  lastReadingAt: Date | null;
  hasKey: boolean;
};

export type HouseholdView = {
  companyId: string;
  label: string;
  country: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  zoneId: string;
  zoneCode: string;
  currency: string;
  /** Проверка дома: тот же путь листинга, что у остальных участников. */
  verification: "PENDING" | "APPROVED" | "REJECTED";
  applicationId: string | null;
  applicationStatus: string | null;
  assets: HouseholdAssetView[];
  hasStorage: boolean;
  totals: {
    todayKwh: number;
    monthKwh: number;
    storedKwh: number;
    toMarketPct: number;
    toStoragePct: number;
    toSelfPct: number;
  };
};

/** Дом этого человека, если он есть. */
export async function readHousehold(
  userId: string,
  now = new Date(),
  db: Db = prisma,
): Promise<HouseholdView | null> {
  const company = await db.company.findFirst({
    where: { ownerUserId: userId, type: "HOUSEHOLD" },
    include: {
      applications: { orderBy: { createdAt: "desc" }, take: 1 },
      homeZone: { select: { id: true, code: true, currency: true } },
      assets: {
        orderBy: { createdAt: "asc" },
        include: {
          apiKeys: { where: { revokedAt: null }, select: { id: true } },
        },
      },
    },
  });
  if (!company) return null;

  const dayAgo = new Date(now.getTime() - 24 * 3_600_000);
  const monthAgo = new Date(now.getTime() - 30 * 24 * 3_600_000);

  const assetIds = company.assets.map((asset) => asset.id);
  const readings = assetIds.length
    ? await db.meterReading.findMany({
        where: {
          assetId: { in: assetIds },
          kind: "GENERATION",
          validationStatus: "VALID",
          intervalStart: { gte: monthAgo, lte: now },
        },
        select: { assetId: true, intervalStart: true, intervalEnd: true, energyKwh: true },
      })
    : [];

  const sumFor = (assetId: string, since: Date) =>
    roundKwh(
      readings
        .filter((r) => r.assetId === assetId && r.intervalStart >= since)
        .reduce((total, r) => total + num(r.energyKwh), 0),
    );

  const assets: HouseholdAssetView[] = company.assets.map((asset) => {
    const mine = readings
      .filter((r) => r.assetId === asset.id)
      .sort((a, b) => b.intervalEnd.getTime() - a.intervalEnd.getTime());
    return {
      id: asset.id,
      kind: asset.kind,
      name: asset.name,
      capacityKw: num(asset.capacityKw),
      storageKwh: asset.storageKwh != null ? num(asset.storageKwh) : null,
      storedKwh: num(asset.storedKwh),
      status: asset.status,
      todayKwh: sumFor(asset.id, dayAgo),
      monthKwh: sumFor(asset.id, monthAgo),
      lastReadingAt: mine[0]?.intervalEnd ?? null,
      hasKey: asset.apiKeys.length > 0,
    };
  });

  const first = company.assets[0];
  // Доли распределения дом ставит на самом объекте; в сводке показывается то,
  // что стоит у первого — у дома объектов немного, и правило у них общее.
  const totals = {
    todayKwh: roundKwh(assets.reduce((sum, a) => sum + a.todayKwh, 0)),
    monthKwh: roundKwh(assets.reduce((sum, a) => sum + a.monthKwh, 0)),
    storedKwh: roundKwh(assets.reduce((sum, a) => sum + a.storedKwh, 0)),
    toMarketPct: first?.shareToMarketPct ?? 100,
    toStoragePct: first?.shareToStoragePct ?? 0,
    toSelfPct: first?.shareToSelfPct ?? 0,
  };

  const application = company.applications[0] ?? null;

  return {
    companyId: company.id,
    label: company.legalName,
    country: company.country,
    address: company.address,
    latitude: company.latitude,
    longitude: company.longitude,
    zoneId: company.homeZone?.id ?? "",
    zoneCode: company.homeZone?.code ?? "",
    currency: company.homeZone?.currency ?? "EUR",
    verification: company.kybStatus,
    applicationId: application?.id ?? null,
    applicationStatus: application?.status ?? null,
    assets,
    hasStorage: assets.some((a) => (a.storageKwh ?? 0) > 0),
    totals,
  };
}

export type RegisterHouseholdInput = {
  userId: string;
  /** Как дом называется в кабинете: «дом у леса», адрес, что угодно своё. */
  label: string;
  country: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  gridZoneId: string;
};

/**
 * Завести дом. Адрес дома живёт в строке участника, координаты и зона — у его
 * объектов: именно объект отдаёт показания и попадает на карту.
 */
export async function registerHousehold(
  input: RegisterHouseholdInput,
): Promise<{ companyId: string }> {
  const label = input.label.trim();
  if (label.length < 2) throw new HouseholdError("У дома должно быть название");
  const address = input.address.trim();
  if (address.length < 4) throw new HouseholdError("Нужен адрес дома");

  const existing = await prisma.company.findFirst({
    where: { ownerUserId: input.userId, type: "HOUSEHOLD" },
    select: { id: true },
  });
  if (existing) throw new HouseholdError("Дом у этой учётки уже заведён");

  const zone = await prisma.gridZone.findUnique({
    where: { id: input.gridZoneId },
    select: { id: true, country: true },
  });
  if (!zone) throw new HouseholdError("Нет такой торговой зоны");

  const company = await createCompany({
    legalName: label,
    country: input.country,
    // Регистрационного номера в реестре юрлиц у дома нет, а пара «страна +
    // номер» уникальна. Поэтому номер — это сама учётка: выдуманного номера
    // в реестре не появляется, и второй дом той же учётке не завести.
    regNumber: `HH-${input.userId}`,
    type: "HOUSEHOLD",
    ownerUserId: input.userId,
  });

  await prisma.company.update({
    where: { id: company.id },
    data: {
      address,
      latitude: input.latitude,
      longitude: input.longitude,
      homeZoneId: zone.id,
    },
  });

  await prisma.auditLog.create({
    data: {
      actor: input.userId,
      entity: "Company",
      entityId: company.id,
      action: "household.registered",
      after: { country: company.country, zoneId: zone.id } as Prisma.InputJsonValue,
    },
  });

  return { companyId: company.id };
}

export type HouseholdAssetInput = {
  kind: AssetKind;
  name: string;
  capacityKw: number;
  storageKwh: number | null;
  latitude?: number | null;
  longitude?: number | null;
  gridZoneId?: string;
};

/** Панели, домашнее хранилище или сам дом как объект — в карточку дома. */
export async function addHouseholdAsset(
  userId: string,
  input: HouseholdAssetInput,
): Promise<{ assetId: string }> {
  const company = await prisma.company.findFirst({
    where: { ownerUserId: userId, type: "HOUSEHOLD" },
    select: {
      id: true,
      address: true,
      latitude: true,
      longitude: true,
      homeZoneId: true,
    },
  });
  if (!company) throw new HouseholdError("Сначала заведите дом");

  if (!HOUSEHOLD_ASSET_KINDS.includes(input.kind)) {
    throw new HouseholdError("У дома бывают панели, хранилище или сам дом");
  }

  const gridZoneId = input.gridZoneId ?? company.homeZoneId;
  if (!gridZoneId) throw new HouseholdError("Не названа торговая зона");

  const asset = await createAsset({
    companyId: company.id,
    kind: input.kind,
    name: input.name,
    capacityKw: input.capacityKw,
    storageKwh: input.storageKwh,
    // Адрес и координаты у объектов дома общие: это одна крыша.
    address: company.address,
    latitude: input.latitude ?? company.latitude,
    longitude: input.longitude ?? company.longitude,
    gridZoneId,
    actorUserId: userId,
  });

  return { assetId: asset.id };
}
