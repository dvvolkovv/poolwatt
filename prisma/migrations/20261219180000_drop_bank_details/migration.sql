-- Решение владельца 2026-12-19: банковского контура у проекта нет — только
-- криптоэквайринг Trientes. Счёт остаётся внутренней бухгалтерией платформы, а
-- номер счёта и банк уходят вовсе: хранить реквизиты, которых никто не выдавал,
-- значит обещать перевод, который некому исполнить.
DROP INDEX IF EXISTS "SettlementAccount_iban_key";
ALTER TABLE "SettlementAccount" DROP COLUMN IF EXISTS "iban";
ALTER TABLE "SettlementAccount" DROP COLUMN IF EXISTS "bic";
