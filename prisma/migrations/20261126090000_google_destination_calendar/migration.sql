-- Calendario de destino elegido por cada usuario, y en qué calendario quedó cada reunión (null = el principal, como antes).
ALTER TABLE "google_calendar_accounts" ADD COLUMN "destinationCalendarId" TEXT, ADD COLUMN "destinationCalendarName" TEXT;
ALTER TABLE "meetings" ADD COLUMN "googleCalendarId" TEXT;
