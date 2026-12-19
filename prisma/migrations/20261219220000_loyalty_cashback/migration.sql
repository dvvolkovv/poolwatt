-- Кэшбэк и программа лояльности (решение владельца 2026-12-19): настройка с
-- двух сторон — ставка продавца со ступенями и уровни обслуживания клиента.

CREATE TABLE "CashbackOffer" (
    "id" TEXT NOT NULL,
    "operatorId" TEXT,
    "companyId" TEXT,
    "nomenclature" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "activeFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activeTo" TIMESTAMP(3),
    "authoredBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashbackOffer_pkey" PRIMARY KEY ("id")
);

-- Предложение принадлежит ровно одной стороне: ни ничьё, ни сразу двоим.
ALTER TABLE "CashbackOffer" ADD CONSTRAINT "CashbackOffer_one_seller"
  CHECK (("operatorId" IS NULL) <> ("companyId" IS NULL));

CREATE INDEX "CashbackOffer_operatorId_nomenclature_activeTo_idx" ON "CashbackOffer"("operatorId", "nomenclature", "activeTo");
CREATE INDEX "CashbackOffer_companyId_nomenclature_activeTo_idx" ON "CashbackOffer"("companyId", "nomenclature", "activeTo");
CREATE INDEX "CashbackOffer_activeTo_activeFrom_idx" ON "CashbackOffer"("activeTo", "activeFrom");

ALTER TABLE "CashbackOffer" ADD CONSTRAINT "CashbackOffer_operatorId_fkey" FOREIGN KEY ("operatorId") REFERENCES "ChargerOperator"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CashbackOffer" ADD CONSTRAINT "CashbackOffer_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CashbackOfferLevel" (
    "id" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "minVolumeKwh" DECIMAL(18,3) NOT NULL,
    "ratePct" DECIMAL(5,2) NOT NULL,

    CONSTRAINT "CashbackOfferLevel_pkey" PRIMARY KEY ("id")
);

-- Ставка — процент, и за сто она не уходит: отдать больше суммы продажи
-- нельзя, а отрицательный кэшбэк — это уже не кэшбэк.
ALTER TABLE "CashbackOfferLevel" ADD CONSTRAINT "CashbackOfferLevel_rate_range"
  CHECK ("ratePct" >= 0 AND "ratePct" <= 100);
ALTER TABLE "CashbackOfferLevel" ADD CONSTRAINT "CashbackOfferLevel_volume_nonneg"
  CHECK ("minVolumeKwh" >= 0);

CREATE UNIQUE INDEX "CashbackOfferLevel_offerId_minVolumeKwh_key" ON "CashbackOfferLevel"("offerId", "minVolumeKwh");
CREATE INDEX "CashbackOfferLevel_offerId_idx" ON "CashbackOfferLevel"("offerId");

ALTER TABLE "CashbackOfferLevel" ADD CONSTRAINT "CashbackOfferLevel_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "CashbackOffer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "LoyaltyTier" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rank" INTEGER NOT NULL DEFAULT 0,
    "clientSharePct" DECIMAL(5,2) NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoyaltyTier_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "LoyaltyTier" ADD CONSTRAINT "LoyaltyTier_share_range"
  CHECK ("clientSharePct" >= 0 AND "clientSharePct" <= 100);

CREATE UNIQUE INDEX "LoyaltyTier_name_key" ON "LoyaltyTier"("name");
CREATE INDEX "LoyaltyTier_active_rank_idx" ON "LoyaltyTier"("active", "rank");

-- Уровень по умолчанию ровно один: двух «по умолчанию» не бывает, и выбирать
-- между ними монеткой программа не должна.
CREATE UNIQUE INDEX "LoyaltyTier_single_default" ON "LoyaltyTier"(("isDefault")) WHERE "isDefault";

CREATE TABLE "LoyaltyMembership" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "assignedById" TEXT,
    "reason" TEXT,
    "activeFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoyaltyMembership_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LoyaltyMembership_userId_key" ON "LoyaltyMembership"("userId");
CREATE INDEX "LoyaltyMembership_tierId_idx" ON "LoyaltyMembership"("tierId");

ALTER TABLE "LoyaltyMembership" ADD CONSTRAINT "LoyaltyMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LoyaltyMembership" ADD CONSTRAINT "LoyaltyMembership_tierId_fkey" FOREIGN KEY ("tierId") REFERENCES "LoyaltyTier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LoyaltyMembership" ADD CONSTRAINT "LoyaltyMembership_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
