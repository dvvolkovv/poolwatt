-- CreateEnum
CREATE TYPE "PlwtSessionStatus" AS ENUM ('AWAITING_HOLD', 'EXPIRED_UNPAID', 'ACTIVE', 'FINISHING', 'SETTLED');

-- AlterTable
-- Хвост миграции 20261211080000: DEFAULT там стоял только чтобы заполнить
-- уже существующие строки. Значение ставит Prisma (`@updatedAt`), поэтому
-- умолчание в базе лишнее, и схема его не объявляет.
ALTER TABLE "CoopPayout" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- CreateTable
CREATE TABLE "PlwtChargeSession" (
    "id" TEXT NOT NULL,
    "pointId" TEXT NOT NULL,
    "connectorId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "sessionRef" TEXT NOT NULL,
    "requestedKwh" DECIMAL(18,3) NOT NULL,
    "plannedKwh" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "deliveredKwh" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "status" "PlwtSessionStatus" NOT NULL DEFAULT 'AWAITING_HOLD',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payExpiresAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "lastMeterAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "holdId" TEXT,
    "payer" TEXT,
    "heldUnits" BIGINT NOT NULL DEFAULT 0,
    "capturedUnits" BIGINT NOT NULL DEFAULT 0,
    "refundedUnits" BIGINT NOT NULL DEFAULT 0,
    "holdExpiresAt" TIMESTAMP(3),
    "openBlock" BIGINT,
    "openTx" TEXT,
    "closeBlock" BIGINT,
    "closeTx" TEXT,
    "closeReason" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "idempotencyKey" TEXT,
    "createdByUserId" TEXT,

    CONSTRAINT "PlwtChargeSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlwtSessionTick" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kwhTotal" DECIMAL(18,3) NOT NULL,
    "powerKw" DECIMAL(8,2),

    CONSTRAINT "PlwtSessionTick_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PlwtChargeSession_code_key" ON "PlwtChargeSession"("code");

-- CreateIndex
CREATE UNIQUE INDEX "PlwtChargeSession_sessionRef_key" ON "PlwtChargeSession"("sessionRef");

-- CreateIndex
CREATE UNIQUE INDEX "PlwtChargeSession_idempotencyKey_key" ON "PlwtChargeSession"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PlwtChargeSession_status_payExpiresAt_idx" ON "PlwtChargeSession"("status", "payExpiresAt");

-- CreateIndex
CREATE INDEX "PlwtChargeSession_pointId_status_idx" ON "PlwtChargeSession"("pointId", "status");

-- CreateIndex
CREATE INDEX "PlwtChargeSession_status_lastMeterAt_idx" ON "PlwtChargeSession"("status", "lastMeterAt");

-- CreateIndex
CREATE INDEX "PlwtSessionTick_sessionId_at_idx" ON "PlwtSessionTick"("sessionId", "at");

-- AddForeignKey
ALTER TABLE "PlwtChargeSession" ADD CONSTRAINT "PlwtChargeSession_pointId_fkey" FOREIGN KEY ("pointId") REFERENCES "AcceptancePoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlwtChargeSession" ADD CONSTRAINT "PlwtChargeSession_connectorId_fkey" FOREIGN KEY ("connectorId") REFERENCES "PointConnector"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlwtSessionTick" ADD CONSTRAINT "PlwtSessionTick_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "PlwtChargeSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
