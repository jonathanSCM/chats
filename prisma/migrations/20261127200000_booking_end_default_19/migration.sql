-- Horario de citas por defecto para organizaciones nuevas: lunes a viernes de 9:00 a 19:00.
ALTER TABLE "organizations" ALTER COLUMN "bookingEndHour" SET DEFAULT 19;
