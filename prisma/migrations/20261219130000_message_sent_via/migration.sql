-- Marca de origen de los mensajes enviados por un asistente. Solo agrega una columna nullable.
ALTER TABLE "messages" ADD COLUMN "sentVia" TEXT;
