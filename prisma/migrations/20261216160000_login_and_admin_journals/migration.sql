-- ред. 7 — журнал входов и действий администраторов.
--
-- Только новые таблицы, поля и индексы. Строки AuditLog не трогаются: новое
-- поле "ip" у них остаётся NULL. Два оператора над AdminAuditLog расширяют, а
-- не сужают: "actorId" перестаёт быть обязательным (у скрипта нет учётки), а
-- "action" из перечня становится текстом без потерь ("action"::text). Таблица
-- AdminAuditLog на 2026-12-16 пуста (аудит ред. 5), но и с строками ни один из
-- операторов ничего бы не переписал. Тип "AdminAction" остаётся в базе.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "lastLoginAt" TIMESTAMP(3),
ADD COLUMN "lastLoginIp" TEXT;

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN "ip" TEXT;

-- AlterTable
ALTER TABLE "AdminAuditLog" ALTER COLUMN "actorId" DROP NOT NULL,
ALTER COLUMN "action" SET DATA TYPE TEXT USING "action"::text,
ADD COLUMN "actorLabel" TEXT NOT NULL DEFAULT '',
ADD COLUMN "before" JSONB,
ADD COLUMN "after" JSONB,
ADD COLUMN "ip" TEXT;
-- Умолчание нужно только на случай строк, уже лежащих в таблице: дальше каждую
-- строку подписывает `recordAdminAction`.
ALTER TABLE "AdminAuditLog" ALTER COLUMN "actorLabel" DROP DEFAULT;

-- CreateTable
CREATE TABLE "LoginEvent" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT,
    "login" TEXT,
    "loginLength" INTEGER,
    "loginPrefix" TEXT,
    "method" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,

    CONSTRAINT "LoginEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LoginEvent_at_idx" ON "LoginEvent"("at");

-- CreateIndex
CREATE INDEX "LoginEvent_userId_at_idx" ON "LoginEvent"("userId", "at");

-- CreateIndex
CREATE INDEX "LoginEvent_ip_at_idx" ON "LoginEvent"("ip", "at");

-- CreateIndex
CREATE INDEX "LoginEvent_outcome_at_idx" ON "LoginEvent"("outcome", "at");

-- CreateIndex
CREATE INDEX "AdminAuditLog_createdAt_idx" ON "AdminAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_action_at_idx" ON "AuditLog"("action", "at");

-- AddForeignKey
ALTER TABLE "LoginEvent" ADD CONSTRAINT "LoginEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
