-- CreateTable
CREATE TABLE "google_ads_connections" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "refreshToken" TEXT,
    "accounts" JSONB,
    "customerId" TEXT,
    "customerName" TEXT,
    "loginCustomerId" TEXT,
    "currency" TEXT,
    "timeZone" TEXT,
    "connectedById" TEXT,
    "needsReconnect" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "google_ads_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "google_ads_campaign_days" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "campaignName" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "cost" DECIMAL(18,6) NOT NULL,
    "clicks" INTEGER NOT NULL,
    "impressions" INTEGER NOT NULL,
    "conversions" DOUBLE PRECISION NOT NULL,

CONSTRAINT "google_ads_campaign_days_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "google_ads_connections_organizationId_key" ON "google_ads_connections"("organizationId");

-- CreateIndex
CREATE INDEX "google_ads_campaign_days_organizationId_customerId_date_idx" ON "google_ads_campaign_days"("organizationId", "customerId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "google_ads_campaign_days_organizationId_customerId_campaign_key" ON "google_ads_campaign_days"("organizationId", "customerId", "campaignId", "date");

-- AddForeignKey
ALTER TABLE "google_ads_connections" ADD CONSTRAINT "google_ads_connections_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_ads_campaign_days" ADD CONSTRAINT "google_ads_campaign_days_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
