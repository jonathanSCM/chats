import { prisma } from "@/server/db/client";
import { queueMemberCopiesNow } from "@/server/services/member-copies-trigger";
import { audit } from "@/server/services/audit";
import { cancelMeetingBotJoin } from "@/server/services/meeting-bot";
import { cancelCalendarEvent, rescheduleCalendarEvent } from "@/server/services/meeting-calendar";
import { recordMeetingEvent } from "@/server/services/meeting-timeline";
import { sendPushToUser } from "@/server/services/push";

/** Quién actúa: la sesión de la pantalla o una conexión MCP. Las mismas reglas valen para los dos. */
export type Actor = {
  organizationId: string;
  userId: string;
  isAdmin: boolean;
  /** Si la acción viene del MCP, queda anotado en la auditoría con el nombre del cliente. */
  via?: { channel: "mcp"; client: string };
};

/** El vendedor solo toca su propia cartera; el admin toca todo lo que no está asignado a otro. */
export function canActOnOpportunity(opportunity: { assignedToId: string | null }, actor: Actor): boolean {
  return actor.isAdmin || opportunity.assignedToId === actor.userId;
}

/** Devuelve la reunión si la persona puede tocarla; si no, el motivo en texto. */
async function loadMeetingFor(actor: Actor, meetingId: string) {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    include: { opportunity: { select: { assignedToId: true } } },
  });
  if (!meeting || meeting.organizationId !== actor.organizationId) return "Reunión no encontrada";
  if (meeting.opportunity && !canActOnOpportunity(meeting.opportunity, actor)) {
    return "Este cliente está asignado a otro vendedor.";
  }
  return meeting;
}

function auditExtra(actor: Actor) {
  return actor.via ? { via: actor.via.channel, client: actor.via.client } : {};
}

/** Cancela una reunión: quita la invitación de Google y apaga el asistente. */
export async function cancelMeetingFor(actor: Actor, meetingId: string): Promise<{ error: string | null }> {
  const meeting = await loadMeetingFor(actor, meetingId);
  if (typeof meeting === "string") return { error: meeting };

  const synced = await cancelCalendarEvent(meeting);
  if (synced.error) return { error: synced.error };

  await cancelMeetingBotJoin(meetingId);
  await prisma.meeting.update({ where: { id: meetingId }, data: { status: "CANCELED" } });
  queueMemberCopiesNow(meeting.organizationId);
  if (meeting.status !== "CANCELED") {
    await recordMeetingEvent({ opportunityId: meeting.opportunityId }, { kind: "canceled", scheduledAt: meeting.scheduledAt });
  }
  await audit({
    entityType: "Meeting",
    entityId: meetingId,
    action: "cancel",
    userId: actor.userId,
    organizationId: actor.organizationId,
    before: { status: meeting.status, scheduledAt: meeting.scheduledAt.toISOString(), opportunityId: meeting.opportunityId },
    after: { status: "CANCELED", scheduledAt: meeting.scheduledAt.toISOString(), opportunityId: meeting.opportunityId, ...auditExtra(actor) },
  });
  // Aviso al vendedor asignado (si es otra persona que la que canceló). Si la notificación falla, la cancelación sigue.
  const assigned = meeting.opportunity?.assignedToId;
  if (assigned && assigned !== actor.userId) {
    await sendPushToUser(assigned, {
      title: "Reunión cancelada",
      body: `«${meeting.title ?? "Reunión"}» del ${meeting.scheduledAt.toLocaleDateString("es")} fue cancelada${actor.via ? " desde el asistente IA" : ""}.`,
    }).catch((e) => console.error("[meeting-actions] No se pudo avisar la cancelación:", e instanceof Error ? e.message : e));
  }
  return { error: null };
}

/** Mueve una reunión a otra fecha y actualiza el evento de Google (con aviso a los invitados). */
export async function rescheduleMeetingFor(
  actor: Actor,
  meetingId: string,
  change: { scheduledAt: Date },
): Promise<{ error: string | null }> {
  if (Number.isNaN(change.scheduledAt.getTime())) return { error: "Fecha inválida" };
  if (change.scheduledAt.getTime() <= Date.now()) return { error: "La nueva fecha ya pasó." };
  const meeting = await loadMeetingFor(actor, meetingId);
  if (typeof meeting === "string") return { error: meeting };
  if (meeting.status === "CANCELED") return { error: "La reunión está cancelada." };

  const synced = await rescheduleCalendarEvent(meeting, { scheduledAt: change.scheduledAt, durationMinutes: meeting.durationMinutes });
  if (synced.error) return { error: synced.error };

  await prisma.meeting.update({ where: { id: meetingId }, data: { scheduledAt: change.scheduledAt } });
  queueMemberCopiesNow(meeting.organizationId);
  await recordMeetingEvent({ opportunityId: meeting.opportunityId }, { kind: "rescheduled", scheduledAt: change.scheduledAt, before: meeting.scheduledAt });
  await audit({
    entityType: "Meeting",
    entityId: meetingId,
    action: "reschedule",
    userId: actor.userId,
    organizationId: actor.organizationId,
    before: { scheduledAt: meeting.scheduledAt.toISOString() },
    after: { scheduledAt: change.scheduledAt.toISOString(), ...auditExtra(actor) },
  });
  return { error: null };
}
