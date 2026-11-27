import { prisma } from "@/server/db/client";
import { cancelMeetEvent, updateMeetEvent } from "@/server/services/google-calendar";
import { cancelUserMeetEvent, hasGoogleCalendarConnected, updateUserMeetEvent } from "@/server/services/google-calendar-user";

/**
 * Llevar a Google los cambios hechos en el CRM, hablando con el calendario donde de verdad quedó el evento: el de una
 * persona (con su conexión) o el compartido de la organización.
 */
export interface MeetingEventRef {
  organizationId: string;
  googleEventId: string | null;
  googleCalendarOwnerId: string | null;
  googleCalendarId: string | null;
}

const NOT_CONNECTED = "La cuenta de Google donde está la cita no está conectada. Hay que volver a conectarla para cambiarla desde el CRM.";

async function orgCalendarId(organizationId: string): Promise<string | null> {
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { googleCalendarId: true } });
  return org?.googleCalendarId ?? null;
}

export async function rescheduleCalendarEvent(
  meeting: MeetingEventRef,
  change: { scheduledAt: Date; durationMinutes: number; summary?: string },
): Promise<{ error: string | null }> {
  const { googleEventId: eventId, googleCalendarOwnerId: userId } = meeting;
  if (!eventId) return { error: null };
  try {
    if (userId) {
      if (!(await hasGoogleCalendarConnected(userId))) return { error: NOT_CONNECTED };
      await updateUserMeetEvent({ userId, eventId, calendarId: meeting.googleCalendarId, ...change });
    } else {
      const calendarId = await orgCalendarId(meeting.organizationId);
      if (calendarId) await updateMeetEvent({ calendarId, eventId, ...change });
    }
    return { error: null };
  } catch (error) {
    console.error("[meeting-calendar] No se pudo actualizar el evento:", error);
    return { error: "No se pudo actualizar el evento en Google Calendar. La reunión no se cambió." };
  }
}

export async function cancelCalendarEvent(meeting: MeetingEventRef): Promise<{ error: string | null }> {
  const { googleEventId: eventId, googleCalendarOwnerId: userId } = meeting;
  if (!eventId) return { error: null };
  try {
    if (userId) {
      if (!(await hasGoogleCalendarConnected(userId))) return { error: NOT_CONNECTED };
      await cancelUserMeetEvent({ userId, eventId, calendarId: meeting.googleCalendarId });
    } else {
      const calendarId = await orgCalendarId(meeting.organizationId);
      if (calendarId) await cancelMeetEvent({ calendarId, eventId });
    }
    return { error: null };
  } catch (error) {
    console.error("[meeting-calendar] No se pudo cancelar el evento:", error);
    return { error: "No se pudo cancelar el evento en Google Calendar. La reunión sigue agendada." };
  }
}
