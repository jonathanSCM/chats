-- Interruptor por organizacion de Landings y Google Ads (lo maneja el superadmin).
ALTER TABLE "organizations" ADD COLUMN "landingsEnabled" BOOLEAN NOT NULL DEFAULT false;

-- Las organizaciones que ya crearon una landing siguen funcionando.
UPDATE "organizations" SET "landingsEnabled" = true
 WHERE "id" IN (SELECT "organizationId" FROM "landing_sites");
