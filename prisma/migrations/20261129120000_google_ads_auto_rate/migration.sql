-- Tipo de cambio del dia para comparar las ventas con el gasto de Google Ads.
ALTER TABLE "google_ads_connections" ADD COLUMN "autoRate" DECIMAL(18,6),
ADD COLUMN "autoRateSource" TEXT,
ADD COLUMN "autoRateAt" TIMESTAMP(3);
