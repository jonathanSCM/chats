-- Interruptor global del asistente de reuniones (Vexa). Por defecto apagado. Solo agrega una columna con valor por defecto.
ALTER TABLE "platform_settings" ADD COLUMN "meetingBotEnabled" BOOLEAN NOT NULL DEFAULT false;
