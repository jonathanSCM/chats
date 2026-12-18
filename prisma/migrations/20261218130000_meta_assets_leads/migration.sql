ALTER TABLE "opportunities" ADD COLUMN "leadSubmittedEventSentAt" TIMESTAMP(3);
ALTER TABLE "opportunities" ADD COLUMN "saleChannel" TEXT;
ALTER TABLE "opportunities" ADD COLUMN "saleValue" DECIMAL(12,2);
ALTER TABLE "opportunities" ADD COLUMN "saleCurrency" TEXT;
ALTER TABLE "opportunities" ADD COLUMN "saleConfirmedAt" TIMESTAMP(3);
ALTER TABLE "opportunities" ADD COLUMN "saleOccurredAt" TIMESTAMP(3);
ALTER TABLE "ad_spend_snapshots" ADD COLUMN "actionMetrics" JSONB;

CREATE TABLE "meta_ad_assets" (
  "organizationId" TEXT NOT NULL,
  "adAccountId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "effectiveStatus" TEXT,
  "campaignId" TEXT,
  "adsetId" TEXT,
  "syncedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "meta_ad_assets_pkey" PRIMARY KEY ("organizationId", "adAccountId", "kind", "externalId"),
  CONSTRAINT "meta_ad_assets_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
