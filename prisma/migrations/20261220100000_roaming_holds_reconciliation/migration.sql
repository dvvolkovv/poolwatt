-- Холды и сверка — результат 4 этапа 1 единого ТЗ: «схема базы данных
-- бэкенда: станции, тарифы, токены, сессии, CDR, холды, журнал сообщений
-- хаба, сверка». Восемь таблиц шлюза построены 19 декабря, эти три — последние
-- из перечня.
--
-- Идемпотентность здесь держат уникальные индексы, а не проверки перед
-- вставкой: между «найти» и «вставить» есть окно, и в него проходит второе
-- удержание денег водителя.

CREATE TYPE "RoamingHoldStatus" AS ENUM ('HELD', 'RELEASED', 'CAPTURED');
CREATE TYPE "RoamingReconciliationKind" AS ENUM ('DAILY_CDR', 'MONTHLY_INVOICE');
CREATE TYPE "RoamingReconciliationStatus" AS ENUM ('OPEN', 'MATCHED', 'MISMATCHED', 'CLOSED');
CREATE TYPE "RoamingReconciliationItemKind" AS ENUM ('MISSING_OURS', 'MISSING_THEIRS', 'AMOUNT_DIFF');

CREATE TABLE "RoamingHold" (
    "id" TEXT NOT NULL,
    "sessionRowId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "RoamingHoldStatus" NOT NULL DEFAULT 'HELD',
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "amount" DECIMAL(18,2) NOT NULL,
    "cryptoAmount" DECIMAL(28,8),
    "cryptoCurrency" TEXT,
    "rate" DECIMAL(28,8),
    "externalId" TEXT,
    "cdrId" TEXT,
    "capturedAmount" DECIMAL(18,2),
    "captureRate" DECIMAL(28,8),
    "capturedAt" TIMESTAMP(3),
    "extraAmount" DECIMAL(18,2),
    "extraAt" TIMESTAMP(3),
    "shortfall" DECIMAL(18,2),
    "releasedAt" TIMESTAMP(3),
    "releaseReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoamingHold_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RoamingHold_sessionRowId_key" ON "RoamingHold"("sessionRowId");
CREATE UNIQUE INDEX "RoamingHold_idempotencyKey_key" ON "RoamingHold"("idempotencyKey");
CREATE UNIQUE INDEX "RoamingHold_externalId_key" ON "RoamingHold"("externalId");
CREATE INDEX "RoamingHold_userId_status_idx" ON "RoamingHold"("userId", "status");
CREATE INDEX "RoamingHold_status_createdAt_idx" ON "RoamingHold"("status", "createdAt");
CREATE INDEX "RoamingHold_cdrId_idx" ON "RoamingHold"("cdrId");

ALTER TABLE "RoamingHold" ADD CONSTRAINT "RoamingHold_sessionRowId_fkey" FOREIGN KEY ("sessionRowId") REFERENCES "RoamingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RoamingHold" ADD CONSTRAINT "RoamingHold_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "RoamingReconciliation" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "kind" "RoamingReconciliationKind" NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" "RoamingReconciliationStatus" NOT NULL DEFAULT 'OPEN',
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "ourCount" INTEGER NOT NULL DEFAULT 0,
    "ourTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "theirCount" INTEGER NOT NULL DEFAULT 0,
    "theirTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "diffCount" INTEGER NOT NULL DEFAULT 0,
    "diffTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "marginTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "note" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoamingReconciliation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RoamingReconciliation_hubId_kind_periodStart_key" ON "RoamingReconciliation"("hubId", "kind", "periodStart");
CREATE INDEX "RoamingReconciliation_hubId_kind_periodStart_idx" ON "RoamingReconciliation"("hubId", "kind", "periodStart");
CREATE INDEX "RoamingReconciliation_status_periodStart_idx" ON "RoamingReconciliation"("status", "periodStart");

CREATE TABLE "RoamingReconciliationItem" (
    "id" TEXT NOT NULL,
    "reconciliationRowId" TEXT NOT NULL,
    "cdrId" TEXT NOT NULL,
    "kind" "RoamingReconciliationItemKind" NOT NULL,
    "ourTotal" DECIMAL(18,2),
    "theirTotal" DECIMAL(18,2),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoamingReconciliationItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RoamingReconciliationItem_reconciliationRowId_cdrId_key" ON "RoamingReconciliationItem"("reconciliationRowId", "cdrId");
CREATE INDEX "RoamingReconciliationItem_kind_idx" ON "RoamingReconciliationItem"("kind");

ALTER TABLE "RoamingReconciliationItem" ADD CONSTRAINT "RoamingReconciliationItem_reconciliationRowId_fkey" FOREIGN KEY ("reconciliationRowId") REFERENCES "RoamingReconciliation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
