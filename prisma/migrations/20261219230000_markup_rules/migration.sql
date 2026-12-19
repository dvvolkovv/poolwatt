-- Наценка Poolwatt: базовая ставка и правила-поправки (решение владельца
-- 2026-12-19). Любое условие NULL означает «любой»; самое точное правило
-- побеждает, при равной точности решает priority.

CREATE TABLE "MarkupRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "countryCode" TEXT,
    "zoneCode" TEXT,
    "operatorKey" TEXT,
    "stationKind" TEXT,
    "cpoPriceFrom" DECIMAL(10,4),
    "cpoPriceTo" DECIMAL(10,4),
    "percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "perKwh" DECIMAL(10,4) NOT NULL DEFAULT 0,
    "perSession" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "activeFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activeTo" TIMESTAMP(3),
    "authoredBy" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarkupRule_pkey" PRIMARY KEY ("id")
);

-- Наценка — это доля цены и две добавки; отрицательной она не бывает, а доля
-- больше ста процентов означала бы, что мы берём больше самой энергии.
ALTER TABLE "MarkupRule" ADD CONSTRAINT "MarkupRule_percent_range"
  CHECK ("percent" >= 0 AND "percent" <= 100);
ALTER TABLE "MarkupRule" ADD CONSTRAINT "MarkupRule_addends_nonneg"
  CHECK ("perKwh" >= 0 AND "perSession" >= 0);
-- Перевёрнутая вилка цены ничего не отбирает: «от 0,50 до 0,20» не выполнится
-- никогда, и правило молча не работало бы.
ALTER TABLE "MarkupRule" ADD CONSTRAINT "MarkupRule_price_band"
  CHECK ("cpoPriceFrom" IS NULL OR "cpoPriceTo" IS NULL OR "cpoPriceFrom" < "cpoPriceTo");

CREATE INDEX "MarkupRule_activeTo_activeFrom_idx" ON "MarkupRule"("activeTo", "activeFrom");
CREATE INDEX "MarkupRule_countryCode_activeTo_idx" ON "MarkupRule"("countryCode", "activeTo");

-- Базовая ставка 18 % — число владельца, названное 19.12.2026. Поправки к ней
-- заводят экономисты на /admin/markup; удалив все правила, они выключают
-- расчёт, а не продают энергию даром.
INSERT INTO "MarkupRule" ("id", "name", "percent", "authoredBy", "note")
VALUES (
  'markup-base-18',
  'Базовая ставка',
  18,
  'owner:2026-12-19',
  'Решение владельца 19.12.2026: базовая ставка 18 %, поправки — по локациям и уровню цен'
);
