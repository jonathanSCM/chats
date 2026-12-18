import { prisma } from "@/server/db/client";
import { Prisma } from "@/generated/prisma/client";
import {
  deleteUserCopy,
  isGoogleCalendarOAuthEnabled,
  saveUserCopy,
  userCopyCalendarId,
  userHasEvent,
} from "@/server/services/google-calendar-user";
import { PROSHOP_EVENT_COLOR_ID } from "@/lib/google-event-style";
import { buildCopy, copyEventId, copyWindowStart, type CopyEvent } from "@/lib/member-copies";

/**
 * Cada miembro con Google conectado ve en SU calendario todas las reuniones de las organizaciones donde es miembro, sin
 * invitaciones. Quien organiza la cita o ya es invitado no recibe copia (ya la tiene); el resto, una copia que no le
 * bloquea el horario. Corre en segundo plano (job `member_copies_sync`, que el cron encola cuando hay algo pendiente),
 * así guardar una reunión no espera a Google y las reuniones que ya existían también se copian.
 */

const MAX_GOOGLE_CALLS_PER_RUN = 60;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A quien Google le falla (conexión caída) no se le reintenta cada minuto: se espera cada vez más, hasta una hora. */
const backoff = new Map<string, { failures: number; until: number }>();

function noteFailure(userId: string): void {
  const failures = (backoff.get(userId)?.failures ?? 0) + 1;
  backoff.set(userId, { failures, until: Date.now() + Math.min(60 * 60_000, 2 ** failures * 60_000) });
}

export function resetCopiesBackoff(): void {
  backoff.clear();
}

const waiting = (userId: string) => (backoff.get(userId)?.until ?? 0) > Date.now();

function eventBody(event: CopyEvent, meetingId: string) {
  return {
    summary: event.summary,
    description: event.description,
    start: event.start,
    end: event.end,
    status: "confirmed",
    colorId: PROSHOP_EVENT_COLOR_ID,
    transparency: event.transparency,
    reminders: { useDefault: false, overrides: [] },
    extendedProperties: { private: { proshopCopy: "1", proshopMeetingId: meetingId } },
  };
}

export async function syncMemberCopies(organizationId: string): Promise<{ saved: number; removed: number }> {
  const startedAt = new Date();
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { suspended: true, timezone: true } });
  if (!org || org.suspended) return { saved: 0, removed: 0 };

  const memberships = await prisma.organizationMembership.findMany({
    where: { organizationId, user: { role: { not: "SYSTEM" } } },
    select: { userId: true, user: { select: { googleCalendarAccount: { select: { userId: true } } } } },
  });
  const memberIds = new Set(memberships.map((m) => m.userId));
  const connected = memberships.filter((m) => m.user.googleCalendarAccount).map((m) => m.userId);

  let calls = 0;
  let saved = 0;
  let removed = 0;
  let failed: unknown = null;

  // 1) Quitar lo que sobra: la reunión se borró o se canceló, o la persona dejó la organización.
  const copies = await prisma.meetingMemberCopy.findMany({ where: { organizationId } });
  const alive = new Set(
    (
      await prisma.meeting.findMany({
        where: { id: { in: [...new Set(copies.map((c) => c.meetingId))] }, status: { not: "CANCELED" } },
        select: { id: true },
      })
    ).map((m) => m.id),
  );
  for (const copy of copies) {
    if (alive.has(copy.meetingId) && memberIds.has(copy.userId)) continue;
    if (copy.eventId && copy.calendarId) {
      if (calls >= MAX_GOOGLE_CALLS_PER_RUN || waiting(copy.userId)) continue;
      calls++;
      try {
        await deleteUserCopy(copy.userId, copy.calendarId, copy.eventId);
        removed++;
      } catch (error) {
        console.warn(`[member-copies] No se pudo quitar una copia a ${copy.userId}:`, messageOf(error));
        noteFailure(copy.userId);
        failed ??= error;
        continue;
      }
    }
    await prisma.meetingMemberCopy.delete({ where: { id: copy.id } });
  }
  if (connected.length === 0) return { saved, removed };

  // 2) Crear o actualizar lo que falta.
  const byKey = new Map(copies.map((c) => [`${c.meetingId}:${c.userId}`, c]));
  let cursor: string | undefined;
  do {
    const meetings = await prisma.meeting.findMany({
      where: { organizationId, status: { not: "CANCELED" }, scheduledAt: { gte: copyWindowStart(startedAt) } },
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: 200,
      select: {
        id: true,
        title: true,
        scheduledAt: true,
        durationMinutes: true,
        meetingUrl: true,
        location: true,
        opportunityId: true,
        googleEventId: true,
        googleCalendarOwnerId: true,
        updatedAt: true,
        googleCalendarOwner: { select: { name: true } },
        opportunity: { select: { assignedToId: true, contact: { select: { fullName: true } } } },
      },
    });
    for (const meeting of meetings) {
      for (const userId of connected) {
        const copy = byKey.get(`${meeting.id}:${userId}`);
        if (copy && copy.syncedAt >= meeting.updatedAt) continue;
        if (waiting(userId) || calls >= MAX_GOOGLE_CALLS_PER_RUN) continue;

        const record = async (data: { calendarId: string | null; eventId: string | null; hash: string | null }) => {
          await prisma.meetingMemberCopy.upsert({
            where: { meetingId_userId: { meetingId: meeting.id, userId } },
            create: { organizationId, meetingId: meeting.id, userId, syncedAt: startedAt, ...data },
            update: { syncedAt: startedAt, ...data },
          });
        };

        try {
          let participates = meeting.googleCalendarOwnerId === userId;
          if (!participates && meeting.googleEventId) {
            calls++;
            participates = await userHasEvent(userId, meeting.googleEventId);
          }
          if (participates) {
            if (copy?.eventId && copy.calendarId) {
              calls++;
              await deleteUserCopy(userId, copy.calendarId, copy.eventId);
              removed++;
            }
            await record({ calendarId: null, eventId: null, hash: null });
            continue;
          }

          const event = buildCopy(
            {
              id: meeting.id,
              title: meeting.title,
              contactName: meeting.opportunity?.contact?.fullName ?? null,
              scheduledAt: meeting.scheduledAt,
              durationMinutes: meeting.durationMinutes,
              meetingUrl: meeting.meetingUrl,
              location: meeting.location,
              opportunityId: meeting.opportunityId,
              organizerName: meeting.googleCalendarOwner?.name ?? null,
            },
            { timeZone: org.timezone || "America/Lima", appUrl: process.env.NEXTAUTH_URL ?? null, busy: meeting.opportunity?.assignedToId === userId },
          );
          if (copy?.eventId && copy.hash === event.hash) {
            await record({ calendarId: copy.calendarId, eventId: copy.eventId, hash: copy.hash });
            continue;
          }

          const calendarId = copy?.calendarId ?? (await userCopyCalendarId(userId));
          if (!calendarId) continue;
          const eventId = copy?.eventId ?? copyEventId(meeting.id, userId);
          calls++;
          await saveUserCopy(userId, calendarId, eventId, eventBody(event, meeting.id));
          await record({ calendarId, eventId, hash: event.hash });
          saved++;
          backoff.delete(userId);
        } catch (error) {
          console.warn(`[member-copies] No se pudo copiar la reunión ${meeting.id} a ${userId}:`, messageOf(error));
          noteFailure(userId);
          failed ??= error;
        }
      }
    }
    cursor = meetings.length === 200 ? meetings[meetings.length - 1].id : undefined;
  } while (cursor && calls < MAX_GOOGLE_CALLS_PER_RUN);

  if (failed && saved === 0 && removed === 0) throw failed; // nada salió bien: que el job se reintente con espera
  return { saved, removed };
}

/** Qué organizaciones tienen copias pendientes (lo mira el cron cada minuto, con una sola consulta a la base). */
export async function findOrgsNeedingCopies(now: Date = new Date()): Promise<string[]> {
  if (!isGoogleCalendarOAuthEnabled()) return [];
  const rows = await prisma.$queryRaw<{ organizationId: string }[]>(Prisma.sql`
    SELECT DISTINCT x."organizationId" FROM (
      SELECT m."organizationId"
        FROM "meetings" m
        JOIN "organizations" o ON o."id" = m."organizationId" AND NOT o."suspended"
        JOIN "organization_memberships" om ON om."organizationId" = m."organizationId"
        JOIN "users" u ON u."id" = om."userId" AND u."role" <> 'SYSTEM'
        JOIN "google_calendar_accounts" g ON g."userId" = om."userId"
        LEFT JOIN "meeting_member_copies" c ON c."meetingId" = m."id" AND c."userId" = om."userId"
       WHERE m."scheduledAt" >= ${copyWindowStart(now)} AND m."status" <> 'CANCELED'
         AND (c."id" IS NULL OR c."syncedAt" < m."updatedAt")
      UNION
      SELECT c."organizationId"
        FROM "meeting_member_copies" c
        LEFT JOIN "meetings" m ON m."id" = c."meetingId"
        LEFT JOIN "organization_memberships" om ON om."organizationId" = c."organizationId" AND om."userId" = c."userId"
       WHERE m."id" IS NULL OR m."status" = 'CANCELED' OR om."id" IS NULL
    ) x`);
  return rows.map((r) => r.organizationId);
}
