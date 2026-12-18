-- Этап 4 единого ТЗ: лоты хранилищ на бирже и API для сетевых и сбытовых
-- компаний. Миграция только добавляющая: ни одна существующая колонка не
-- меняется, биржа и диспетчер читают то же, что читали.

CREATE TYPE "StorageLotStatus" AS ENUM ('OPEN', 'SOLD', 'SETTLED', 'CANCELLED', 'EXPIRED');

CREATE TABLE "StorageLot" (
    "id" TEXT NOT NULL,
    "sellerUserId" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "offeredKwh" DECIMAL(18,3) NOT NULL,
    "deliveredKwh" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "pricePerKwh" DECIMAL(12,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "status" "StorageLotStatus" NOT NULL DEFAULT 'OPEN',
    "buyerUserId" TEXT,
    "boughtAt" TIMESTAMP(3),
    "purpose" TEXT,
    "reservedFiat" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "buyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "StorageLot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "StorageLotDelivery" (
    "id" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "intervalStart" TIMESTAMP(3) NOT NULL,
    "amountKwh" DECIMAL(18,3) NOT NULL,
    "price" DECIMAL(12,4) NOT NULL,
    "fiatAmount" DECIMAL(18,2) NOT NULL,
    "sellerFee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "buyerFee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StorageLotDelivery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StorageLot_buyKey_key" ON "StorageLot"("buyKey");
CREATE INDEX "StorageLot_zoneId_status_windowStart_idx" ON "StorageLot"("zoneId", "status", "windowStart");
CREATE INDEX "StorageLot_sellerUserId_status_windowEnd_idx" ON "StorageLot"("sellerUserId", "status", "windowEnd");
CREATE INDEX "StorageLot_buyerUserId_status_idx" ON "StorageLot"("buyerUserId", "status");
CREATE UNIQUE INDEX "StorageLotDelivery_lotId_intervalStart_key" ON "StorageLotDelivery"("lotId", "intervalStart");

ALTER TABLE "StorageLot" ADD CONSTRAINT "StorageLot_sellerUserId_fkey" FOREIGN KEY ("sellerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StorageLot" ADD CONSTRAINT "StorageLot_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "GridZone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StorageLot" ADD CONSTRAINT "StorageLot_buyerUserId_fkey" FOREIGN KEY ("buyerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "StorageLotDelivery" ADD CONSTRAINT "StorageLotDelivery_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "StorageLot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
