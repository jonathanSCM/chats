-- Copia de cada reunión en el Google Calendar propio de cada miembro de la organización.
CREATE TABLE "meeting_member_copies" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "meetingId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "calendarId" TEXT,
    "eventId" TEXT,
    "hash" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meeting_member_copies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "meeting_member_copies_meetingId_userId_key" ON "meeting_member_copies"("meetingId", "userId");
CREATE INDEX "meeting_member_copies_organizationId_idx" ON "meeting_member_copies"("organizationId");
CREATE INDEX "meeting_member_copies_userId_idx" ON "meeting_member_copies"("userId");

ALTER TABLE "meeting_member_copies" ADD CONSTRAINT "meeting_member_copies_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
