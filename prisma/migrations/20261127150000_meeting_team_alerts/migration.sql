-- Reuniones conjuntas: último aviso enviado al equipo (para no repetirlo).
ALTER TABLE "meeting_teams" ADD COLUMN "alertSignature" TEXT, ADD COLUMN "alertSentAt" TIMESTAMP(3);
