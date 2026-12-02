-- AlterEnum
ALTER TYPE "AlertRuleKind" ADD VALUE 'GENERATION_BELOW_FORECAST';

-- CreateTable
CREATE TABLE "WeatherExpectation" (
    "assetId" TEXT NOT NULL,
    "intervalStart" TIMESTAMP(3) NOT NULL,
    "expectedKwh" DECIMAL(18,3) NOT NULL,
    "radiationWm2" DECIMAL(10,2),
    "source" TEXT NOT NULL DEFAULT 'open-meteo',
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WeatherExpectation_pkey" PRIMARY KEY ("assetId","intervalStart")
);

-- CreateIndex
CREATE INDEX "WeatherExpectation_intervalStart_idx" ON "WeatherExpectation"("intervalStart");

-- AddForeignKey
ALTER TABLE "WeatherExpectation" ADD CONSTRAINT "WeatherExpectation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
