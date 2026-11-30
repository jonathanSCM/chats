-- AlterTable
ALTER TABLE "google_ads_connections" ADD COLUMN     "keywordsSyncedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "google_ads_keyword_days" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "adGroupId" TEXT NOT NULL,
    "criterionId" TEXT NOT NULL,
    "keyword" TEXT NOT NULL,
    "matchType" TEXT,
    "date" DATE NOT NULL,
    "cost" DECIMAL(18,6) NOT NULL,
    "clicks" INTEGER NOT NULL,
    "impressions" INTEGER NOT NULL,
    "conversions" DOUBLE PRECISION NOT NULL,

CONSTRAINT "google_ads_keyword_days_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "google_ads_keyword_days_organizationId_customerId_date_idx" ON "google_ads_keyword_days"("organizationId", "customerId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "google_ads_keyword_days_organizationId_customerId_adGroupId_key" ON "google_ads_keyword_days"("organizationId", "customerId", "adGroupId", "criterionId", "date");

-- AddForeignKey
ALTER TABLE "google_ads_keyword_days" ADD CONSTRAINT "google_ads_keyword_days_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
