-- Этап 5 единого ТЗ, часть «в»: подписка на аналитику и учёт обращений.
-- Только добавляющая правка: ни одна существующая колонка не тронута.

CREATE TYPE "AnalyticsSubscriptionStatus" AS ENUM ('REQUESTED', 'ACTIVE', 'REJECTED', 'EXPIRED');

CREATE TABLE "AnalyticsSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "status" "AnalyticsSubscriptionStatus" NOT NULL DEFAULT 'REQUESTED',
    "note" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decisionNote" TEXT,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "AnalyticsSubscription_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AnalyticsSubscription_userId_status_idx" ON "AnalyticsSubscription"("userId", "status");
CREATE INDEX "AnalyticsSubscription_status_requestedAt_idx" ON "AnalyticsSubscription"("status", "requestedAt");

-- Одна незакрытая подписка на учётку: вторая заявка при открытой — это путь
-- выпросить второй предел обращений.
CREATE UNIQUE INDEX "AnalyticsSubscription_open_per_user"
    ON "AnalyticsSubscription"("userId")
    WHERE "status" IN ('REQUESTED', 'ACTIVE');

ALTER TABLE "AnalyticsSubscription" ADD CONSTRAINT "AnalyticsSubscription_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AnalyticsSubscription" ADD CONSTRAINT "AnalyticsSubscription_decidedById_fkey"
    FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "AnalyticsUsage" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AnalyticsUsage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AnalyticsUsage_subscriptionId_day_key" ON "AnalyticsUsage"("subscriptionId", "day");

ALTER TABLE "AnalyticsUsage" ADD CONSTRAINT "AnalyticsUsage_subscriptionId_fkey"
    FOREIGN KEY ("subscriptionId") REFERENCES "AnalyticsSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
