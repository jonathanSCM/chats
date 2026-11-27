-- Reuniones conjuntas: horario que el lead eligió mientras se le pide su correo.
ALTER TABLE "conversations" ADD COLUMN "pendingSlotAt" TIMESTAMP(3);
