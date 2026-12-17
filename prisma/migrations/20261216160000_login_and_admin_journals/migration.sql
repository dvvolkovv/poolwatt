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
    "username" TEXT,
    "login" TEXT,
    "loginLength" INTEGER,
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

-- Внешнего ключа LoginEvent → User нет нарочно (ревью 7b, Б6): удаление учётки
-- не обезличивает её входы, а "username" хранит снимок ника на момент входа.
-- Миграция до 2026-12-16 нигде не применялась (условие владельца для 7b),
-- поэтому правится она сама, а не следующая.

-- Решения владельца 2026-12-17 по разделу В ревью 7b (а, б). Миграция так и не
-- применялась нигде, поэтому и это — в ней самой.
--
-- а) Строка журнала админки без учётки — только от скрипта: у человека есть
--    "actorId", у скрипта — подпись «script:<имя>@<пользователь ОС>»
--    (`actorLabel` в src/lib/audit/admin-log.ts). Строк в таблице на 16.12 нет,
--    а прежде "actorId" был обязателен — старые строки условию удовлетворяют.
ALTER TABLE "AdminAuditLog" ADD CONSTRAINT "AdminAuditLog_actor_or_script"
  CHECK ("actorId" IS NOT NULL OR "actorLabel" LIKE 'script:%');

-- б) Журналы только дописываются — и в самой базе, а не только в коде (сторож
--    src/lib/audit/append-only.test.ts смотрит лишь исходники). AuditLog и
--    AdminAuditLog не правятся и не удаляются вовсе; LoginEvent не правится, а
--    удаляется только строка старше 180 дней — это уборка `purgeLoginEvents`
--    (LOGIN_EVENT_KEEP_DAYS в src/lib/audit/login-events.ts, условие то же).
--    TRUNCATE мимо строчных триггеров — поэтому отдельный триггер на оператор.
--
--    Исключение одно — репетиционная база poolwatt_test (TEST_DATABASES в
--    src/lib/testing/test-env-guard.ts): тесты убирают в ней за собой свои
--    строки журналов. Имя базы приложение подменить не может: на сервере оно
--    приходит из DATABASE_URL боевого сайта, а там — poolwatt.
CREATE FUNCTION "journal_append_only"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_database() = 'poolwatt_test' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  -- Вложенный IF: OLD читается только у строчного DELETE.
  IF TG_LEVEL = 'ROW' AND TG_OP = 'DELETE' AND TG_TABLE_NAME = 'LoginEvent' THEN
    IF OLD."at" < (now() AT TIME ZONE 'UTC') - make_interval(days => 180) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'журнал "%": % запрещён — журналы только дописываются (ред. 7b, решение владельца 2026-12-17)',
    TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "AuditLog_append_only" BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION "journal_append_only"();
CREATE TRIGGER "AuditLog_no_truncate" BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION "journal_append_only"();

CREATE TRIGGER "AdminAuditLog_append_only" BEFORE UPDATE OR DELETE ON "AdminAuditLog"
  FOR EACH ROW EXECUTE FUNCTION "journal_append_only"();
CREATE TRIGGER "AdminAuditLog_no_truncate" BEFORE TRUNCATE ON "AdminAuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION "journal_append_only"();

CREATE TRIGGER "LoginEvent_append_only" BEFORE UPDATE OR DELETE ON "LoginEvent"
  FOR EACH ROW EXECUTE FUNCTION "journal_append_only"();
CREATE TRIGGER "LoginEvent_no_truncate" BEFORE TRUNCATE ON "LoginEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION "journal_append_only"();
