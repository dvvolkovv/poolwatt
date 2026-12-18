-- Этап 2 единого ТЗ: адрес, координаты и торговая зона участника. Дом
-- заводится раньше своих панелей, и держать их у объектов негде.
ALTER TABLE "Company" ADD COLUMN "address" TEXT;
ALTER TABLE "Company" ADD COLUMN "latitude" DOUBLE PRECISION;
ALTER TABLE "Company" ADD COLUMN "longitude" DOUBLE PRECISION;
ALTER TABLE "Company" ADD COLUMN "homeZoneId" TEXT;

CREATE INDEX "Company_homeZoneId_idx" ON "Company"("homeZoneId");

ALTER TABLE "Company" ADD CONSTRAINT "Company_homeZoneId_fkey"
  FOREIGN KEY ("homeZoneId") REFERENCES "GridZone"("id") ON DELETE SET NULL ON UPDATE CASCADE;
