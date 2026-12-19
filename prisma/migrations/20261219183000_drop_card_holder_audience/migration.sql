-- Решение владельца 2026-12-19: карт Poolwatt не будет. Цель «держатели карт»
-- не совпадала ни с кем и раньше (строк с нею в базе ноль), а в списке целей
-- оператора обещала продукт, которого не появится.
ALTER TYPE "MarketingAudience" RENAME TO "MarketingAudience_old";
CREATE TYPE "MarketingAudience" AS ENUM ('ALL', 'NEWCOMERS', 'REGULARS', 'COOP_MEMBERS');
ALTER TABLE "MarketingContent" ALTER COLUMN "audience" DROP DEFAULT;
ALTER TABLE "MarketingContent"
  ALTER COLUMN "audience" TYPE "MarketingAudience"
  USING ("audience"::text::"MarketingAudience");
ALTER TABLE "MarketingContent" ALTER COLUMN "audience" SET DEFAULT 'ALL';
DROP TYPE "MarketingAudience_old";
