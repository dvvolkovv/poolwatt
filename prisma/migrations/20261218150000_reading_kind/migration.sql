-- §30, US-27: второй канал телеметрии — собственное потребление дома.
--
-- Только добавляющая по смыслу: у всех существующих показаний вид GENERATION,
-- то есть ровно то, чем они были. Уникальность расширяется видом, потому что
-- за один интервал объект отдаёт теперь две величины — выработку и
-- потребление, и они не должны вытеснять друг друга.

CREATE TYPE "ReadingKind" AS ENUM ('GENERATION', 'CONSUMPTION');

ALTER TABLE "MeterReading" ADD COLUMN "kind" "ReadingKind" NOT NULL DEFAULT 'GENERATION';

DROP INDEX IF EXISTS "MeterReading_assetId_intervalStart_key";
DROP INDEX IF EXISTS "MeterReading_assetId_intervalStart_idx";

CREATE UNIQUE INDEX "MeterReading_assetId_kind_intervalStart_key" ON "MeterReading"("assetId", "kind", "intervalStart");
CREATE INDEX "MeterReading_assetId_kind_intervalStart_idx" ON "MeterReading"("assetId", "kind", "intervalStart");
