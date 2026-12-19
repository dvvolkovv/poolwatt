-- Этап 1 единого ТЗ — роуминг через хаб (Hubject). Восемь таблиц каталога,
-- сеансов, итоговых записей и журнала сообщений. Пока гейт `hubRoamingOpen`
-- закрыт, строк в них нет вовсе: чужих станций в системе не существует.
--
-- Идемпотентность, которую требует ТЗ, держат уникальные индексы
-- `RoamingSession(hubId, sessionId)` и `RoamingCdr(hubId, cdrId)` — не проверка
-- перед вставкой: между «найти» и «вставить» есть окно, а второе списание по
-- одному сеансу — это деньги водителя.
--
-- У `HubMessage` уборки нет ни одной: ТЗ требует хранения не менее 10 лет, и
-- `retainUntil` записывает нижнюю границу явно.

-- CreateEnum
CREATE TYPE "RoamingSessionStatus" AS ENUM ('STARTING', 'CHARGING', 'STOPPING', 'COMPLETED', 'SETTLED', 'PAYMENT_DUE', 'FAILED');


-- CreateTable
CREATE TABLE "RoamingParty" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "countryCode" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "website" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "statusAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoamingParty_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoamingLocation" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "partyRowId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "name" TEXT,
    "address" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "postalCode" TEXT,
    "countryCode" TEXT NOT NULL,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "timeZone" TEXT NOT NULL,
    "openingHours" JSONB,
    "photos" TEXT[],
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoamingLocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoamingEvse" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "locationRowId" TEXT NOT NULL,
    "evseId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "statusAt" TIMESTAMP(3),
    "maxPowerKw" DECIMAL(8,2),
    "floorLevel" TEXT,
    "capabilities" TEXT[],
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "RoamingEvse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoamingConnector" (
    "id" TEXT NOT NULL,
    "evseRowId" TEXT NOT NULL,
    "connectorId" TEXT NOT NULL,
    "standard" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "powerType" TEXT NOT NULL,
    "maxPowerKw" DECIMAL(8,2),
    "maxVoltage" INTEGER,
    "maxAmperage" INTEGER,
    "tariffIds" TEXT[],
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "RoamingConnector_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoamingTariff" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "partyRowId" TEXT NOT NULL,
    "tariffId" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL,
    "elements" JSONB NOT NULL,
    "validFrom" TIMESTAMP(3),
    "validTo" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoamingTariff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoamingSession" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "partyRowId" TEXT,
    "evseRowId" TEXT,
    "evseId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "RoamingSessionStatus" NOT NULL DEFAULT 'STARTING',
    "quote" JSONB NOT NULL DEFAULT '{}',
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "holdAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "energyKwh" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "runningCost" DECIMAL(18,2),
    "authorizationRef" TEXT,
    "startedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "closeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoamingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoamingCdr" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "cdrId" TEXT NOT NULL,
    "sessionRowId" TEXT,
    "sessionId" TEXT,
    "evseId" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "totalEnergyKwh" DECIMAL(18,3) NOT NULL,
    "totalTimeSec" INTEGER NOT NULL,
    "totalParkingSec" INTEGER NOT NULL DEFAULT 0,
    "cpoTotal" DECIMAL(18,2) NOT NULL,
    "vatAmount" DECIMAL(18,2),
    "periods" JSONB NOT NULL,
    "breakdown" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoamingCdr_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HubMessage" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "correlationId" TEXT,
    "partyKey" TEXT,
    "httpStatus" INTEGER,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "payload" JSONB NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "bodyHash" TEXT,
    "bodyBytes" INTEGER,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retainUntil" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HubMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RoamingParty_hubId_status_idx" ON "RoamingParty"("hubId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RoamingParty_hubId_countryCode_partyId_role_key" ON "RoamingParty"("hubId", "countryCode", "partyId", "role");

-- CreateIndex
CREATE INDEX "RoamingLocation_countryCode_city_idx" ON "RoamingLocation"("countryCode", "city");

-- CreateIndex
CREATE INDEX "RoamingLocation_hubId_lastSeenAt_idx" ON "RoamingLocation"("hubId", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "RoamingLocation_hubId_locationId_key" ON "RoamingLocation"("hubId", "locationId");

-- CreateIndex
CREATE INDEX "RoamingEvse_locationRowId_idx" ON "RoamingEvse"("locationRowId");

-- CreateIndex
CREATE INDEX "RoamingEvse_hubId_status_idx" ON "RoamingEvse"("hubId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RoamingEvse_hubId_evseId_key" ON "RoamingEvse"("hubId", "evseId");

-- CreateIndex
CREATE UNIQUE INDEX "RoamingConnector_evseRowId_connectorId_key" ON "RoamingConnector"("evseRowId", "connectorId");

-- CreateIndex
CREATE UNIQUE INDEX "RoamingTariff_hubId_tariffId_key" ON "RoamingTariff"("hubId", "tariffId");

-- CreateIndex
CREATE INDEX "RoamingSession_userId_status_idx" ON "RoamingSession"("userId", "status");

-- CreateIndex
CREATE INDEX "RoamingSession_status_createdAt_idx" ON "RoamingSession"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RoamingSession_hubId_sessionId_key" ON "RoamingSession"("hubId", "sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "RoamingCdr_sessionRowId_key" ON "RoamingCdr"("sessionRowId");

-- CreateIndex
CREATE INDEX "RoamingCdr_hubId_receivedAt_idx" ON "RoamingCdr"("hubId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RoamingCdr_hubId_cdrId_key" ON "RoamingCdr"("hubId", "cdrId");

-- CreateIndex
CREATE INDEX "HubMessage_hubId_receivedAt_idx" ON "HubMessage"("hubId", "receivedAt");

-- CreateIndex
CREATE INDEX "HubMessage_correlationId_idx" ON "HubMessage"("correlationId");

-- CreateIndex
CREATE INDEX "HubMessage_module_receivedAt_idx" ON "HubMessage"("module", "receivedAt");

-- AddForeignKey
ALTER TABLE "RoamingLocation" ADD CONSTRAINT "RoamingLocation_partyRowId_fkey" FOREIGN KEY ("partyRowId") REFERENCES "RoamingParty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoamingEvse" ADD CONSTRAINT "RoamingEvse_locationRowId_fkey" FOREIGN KEY ("locationRowId") REFERENCES "RoamingLocation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoamingConnector" ADD CONSTRAINT "RoamingConnector_evseRowId_fkey" FOREIGN KEY ("evseRowId") REFERENCES "RoamingEvse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoamingTariff" ADD CONSTRAINT "RoamingTariff_partyRowId_fkey" FOREIGN KEY ("partyRowId") REFERENCES "RoamingParty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoamingSession" ADD CONSTRAINT "RoamingSession_partyRowId_fkey" FOREIGN KEY ("partyRowId") REFERENCES "RoamingParty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoamingSession" ADD CONSTRAINT "RoamingSession_evseRowId_fkey" FOREIGN KEY ("evseRowId") REFERENCES "RoamingEvse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoamingSession" ADD CONSTRAINT "RoamingSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoamingCdr" ADD CONSTRAINT "RoamingCdr_sessionRowId_fkey" FOREIGN KEY ("sessionRowId") REFERENCES "RoamingSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

