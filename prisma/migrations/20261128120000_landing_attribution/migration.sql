-- Leads que llegan desde páginas externas (landings) con su origen publicitario.
CREATE TABLE "landing_sites" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "siteKey" TEXT NOT NULL,
  "allowedOrigins" TEXT[],
  "active" BOOLEAN NOT NULL DEFAULT true,
  "lastReceivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "landing_sites_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "landing_sites_siteKey_key" ON "landing_sites"("siteKey");
CREATE INDEX "landing_sites_organizationId_idx" ON "landing_sites"("organizationId");

ALTER TABLE "landing_sites" ADD CONSTRAINT "landing_sites_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "landing_visits" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "landing" TEXT,
  "formAt" TIMESTAMP(3),
  "clickAt" TIMESTAMP(3),
  "gclid" TEXT,
  "gbraid" TEXT,
  "wbraid" TEXT,
  "fbclid" TEXT,
  "utmSource" TEXT,
  "utmMedium" TEXT,
  "utmCampaign" TEXT,
  "utmContent" TEXT,
  "utmTerm" TEXT,
  "campaignId" TEXT,
  "adgroupId" TEXT,
  "matchType" TEXT,
  "landingUrl" TEXT,
  "referrer" TEXT,
  "name" TEXT,
  "company" TEXT,
  "activity" TEXT,
  "phone" TEXT,
  "email" TEXT,
  "need" TEXT,
  "dataConsent" BOOLEAN NOT NULL DEFAULT false,
  "adsConsent" TEXT,
  "contactId" TEXT,
  "createdContact" BOOLEAN NOT NULL DEFAULT false,
  "conversationId" TEXT,
  "matchedAt" TIMESTAMP(3),
  "matchedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "landing_visits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "landing_visits_organizationId_ref_key" ON "landing_visits"("organizationId", "ref");
CREATE INDEX "landing_visits_organizationId_phone_idx" ON "landing_visits"("organizationId", "phone");
CREATE INDEX "landing_visits_organizationId_createdAt_idx" ON "landing_visits"("organizationId", "createdAt");
CREATE INDEX "landing_visits_contactId_idx" ON "landing_visits"("contactId");
CREATE INDEX "landing_visits_conversationId_idx" ON "landing_visits"("conversationId");

ALTER TABLE "landing_visits" ADD CONSTRAINT "landing_visits_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "landing_visits" ADD CONSTRAINT "landing_visits_siteId_fkey"
  FOREIGN KEY ("siteId") REFERENCES "landing_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "landing_visits" ADD CONSTRAINT "landing_visits_contactId_fkey"
  FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "landing_visits" ADD CONSTRAINT "landing_visits_conversationId_fkey"
  FOREIGN KEY ("conversationId") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
