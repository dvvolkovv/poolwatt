-- CreateEnum
CREATE TYPE "PayoutRail" AS ENUM ('INTERNAL', 'CONTRACT');

-- CreateEnum
CREATE TYPE "CoopPayoutStatus" AS ENUM ('CALCULATED', 'SETTLING', 'PARTIAL', 'SETTLED');

-- AlterTable
ALTER TABLE "CoopPayout" ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "rail" "PayoutRail" NOT NULL DEFAULT 'INTERNAL',
ADD COLUMN     "settledAt" TIMESTAMP(3),
ADD COLUMN     "settlementRef" TEXT,
ADD COLUMN     "status" "CoopPayoutStatus" NOT NULL DEFAULT 'CALCULATED',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "CoopPayoutAllocation" ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "rail" "PayoutRail",
ADD COLUMN     "reference" TEXT,
ADD COLUMN     "settlementRef" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "CoopPayout_idempotencyKey_key" ON "CoopPayout"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "CoopPayoutAllocation_reference_key" ON "CoopPayoutAllocation"("reference");

