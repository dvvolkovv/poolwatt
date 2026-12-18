-- §17: журнал приёма заявок. Только добавляющая миграция — существующий путь
-- заявки (одна транзакция на заявку) в неё не заглядывает вовсе.

CREATE TABLE "OrderIntake" (
    "id" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "outcome" JSONB,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "OrderIntake_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OrderIntake_zoneId_seq_key" ON "OrderIntake"("zoneId", "seq");
CREATE INDEX "OrderIntake_zoneId_settledAt_idx" ON "OrderIntake"("zoneId", "settledAt");

ALTER TABLE "OrderIntake" ADD CONSTRAINT "OrderIntake_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "GridZone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
