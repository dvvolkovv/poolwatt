-- Этап 0 единого ТЗ: поля карточки объекта задаются шаблоном, а не колонками.
-- Правка только добавляющая: ни одна существующая колонка не меняется, и
-- биржа с оракулом продолжают читать то же, что читали.

-- Новые типы источников. ALTER TYPE ... ADD VALUE внутри транзакции разрешён
-- с PostgreSQL 12, пока значение не используется в той же транзакции.
ALTER TYPE "AssetKind" ADD VALUE IF NOT EXISTS 'GEOTHERMAL';
ALTER TYPE "AssetKind" ADD VALUE IF NOT EXISTS 'HOUSEHOLD';

CREATE TYPE "CardFieldType" AS ENUM ('TEXT', 'NUMBER', 'INTEGER', 'BOOLEAN', 'SELECT');

CREATE TABLE "CardTemplate" (
    "id" TEXT NOT NULL,
    "kind" "AssetKind" NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "valueType" "CardFieldType" NOT NULL DEFAULT 'TEXT',
    "unit" TEXT,
    "options" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "required" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CardTemplate_kind_key_key" ON "CardTemplate"("kind", "key");
CREATE INDEX "CardTemplate_kind_position_idx" ON "CardTemplate"("kind", "position");

ALTER TABLE "Asset" ADD COLUMN "attributes" JSONB NOT NULL DEFAULT '{}';
