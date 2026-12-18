-- Existing snapshots retain their history. Account ownership is filled on the next sync.
ALTER TABLE "ad_spend_snapshots" ADD COLUMN "adAccountId" TEXT;
ALTER TABLE "ad_spend_snapshots" ADD COLUMN "messagingConversations" INTEGER;
ALTER TABLE "organizations" ADD COLUMN "metaConversionDatasetId" TEXT;
ALTER TABLE "organizations" ADD COLUMN "metaConversionWabaId" TEXT;
ALTER TABLE "organizations" ADD COLUMN "metaConversionDestinationRequired" BOOLEAN NOT NULL DEFAULT false;
