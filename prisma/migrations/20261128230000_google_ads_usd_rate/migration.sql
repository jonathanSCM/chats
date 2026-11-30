-- Tipo de cambio para comparar las ventas (US$) con el gasto de Google Ads.
ALTER TABLE "google_ads_connections" ADD COLUMN "usdRate" DECIMAL(18,6);
