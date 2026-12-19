-- Configuración manual de Meta por organización (token de sistema, portafolio y página). Solo agrega columnas.
ALTER TABLE "organizations" ADD COLUMN "metaManualSetupEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "organizations" ADD COLUMN "metaBusinessId" TEXT;
ALTER TABLE "organizations" ADD COLUMN "metaPageId" TEXT;
