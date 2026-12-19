-- Спор водителя о сумме роумингового сеанса (этап 1 единого ТЗ, экран 7).
-- Один спор на сеанс: уникальный индекс, а не проверка перед вставкой —
-- между проверкой и вставкой есть окно, в которое второе нажатие заводит
-- второй спор об одних и тех же деньгах.
CREATE TABLE "RoamingDispute" (
    "id" TEXT NOT NULL,
    "sessionRowId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "cdrId" TEXT,
    "reason" TEXT NOT NULL,
    "comment" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "RoamingDispute_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RoamingDispute_sessionRowId_key" ON "RoamingDispute"("sessionRowId");
CREATE INDEX "RoamingDispute_status_createdAt_idx" ON "RoamingDispute"("status", "createdAt");
CREATE INDEX "RoamingDispute_userId_idx" ON "RoamingDispute"("userId");

ALTER TABLE "RoamingDispute" ADD CONSTRAINT "RoamingDispute_sessionRowId_fkey" FOREIGN KEY ("sessionRowId") REFERENCES "RoamingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RoamingDispute" ADD CONSTRAINT "RoamingDispute_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
