-- Этап 4 единого ТЗ: правило диспетчера хранилища. Только добавляющая правка;
-- выключенное правило оставляет поведение хранилища прежним.
ALTER TABLE "Asset" ADD COLUMN "storagePlanOn" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Asset" ADD COLUMN "dischargeAbovePrice" DECIMAL(12,4);
ALTER TABLE "Asset" ADD COLUMN "chargeBelowPrice" DECIMAL(12,4);
ALTER TABLE "Asset" ADD COLUMN "maxSocPct" INTEGER NOT NULL DEFAULT 100;
