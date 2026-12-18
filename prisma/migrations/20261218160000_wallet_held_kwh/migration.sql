-- §17: одна правда о свободных кВт·ч. У денег удержание под открытые заявки
-- уже есть (`reservedFiat`), у кВт·ч не было: продавец мог выставить лот и
-- сжечь те же кВт·ч зарядкой. Свободные кВт·ч = "kwhBalance" - "heldKwh".
ALTER TABLE "Wallet" ADD COLUMN "heldKwh" DECIMAL(18,3) NOT NULL DEFAULT 0;
