-- Две отметки сроков сеанса (ТЗ: 24 и 48 часов без итоговой записи).
-- Обе необязательные: у сеанса, которому ещё ничего не говорили, их нет.
ALTER TABLE "RoamingSession" ADD COLUMN "delayNoticeAt" TIMESTAMP(3);
ALTER TABLE "RoamingSession" ADD COLUMN "hubEscalatedAt" TIMESTAMP(3);
