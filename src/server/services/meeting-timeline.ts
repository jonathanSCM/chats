import { prisma } from "@/server/db/client";
import { zoneLabel } from "@/lib/timezone";
import { formatSlotLabel } from "@/server/services/availability";
import { TIMELINE_PREFIX } from "@/lib/meeting-timeline-prefix";

/**
 * Deja la cita en la línea de tiempo del lead: un aviso interno en su chat (el cliente no lo recibe). Nunca lanza: es un
 * registro, no puede romper el cambio que lo originó.
 */
export type MeetingTimelineEvent =
  | { kind: "booked"; scheduledAt: Date }
  | { kind: "rescheduled"; scheduledAt: Date; before: Date }
  | { kind: "canceled"; scheduledAt: Date };

export async function recordMeetingEvent(
  target: { opportunityId: string | null; conversationId?: string },
  event: MeetingTimelineEvent,
  timeZone?: string,
): Promise<void> {
  try {
    let conversationId = target.conversationId;
    let zone = timeZone;
    if (!conversationId || !zone) {
      if (!target.opportunityId) return;
      const opportunity = await prisma.opportunity.findUnique({
        where: { id: target.opportunityId },
        select: {
          organization: { select: { timezone: true } },
          contact: { select: { conversations: { orderBy: { lastMessageAt: "desc" }, take: 1, select: { id: true } } } },
        },
      });
      conversationId ??= opportunity?.contact.conversations[0]?.id;
      zone ??= opportunity?.organization.timezone;
    }
    if (!conversationId || !zone) return;
    const when = (date: Date) => `${formatSlotLabel(date, zone)} (hora de ${zoneLabel(zone, date)})`;
    const text =
      event.kind === "booked"
        ? `Cita agendada para el ${when(event.scheduledAt)}`
        : event.kind === "rescheduled"
          ? `Cita reprogramada: del ${when(event.before)} al ${when(event.scheduledAt)}`
          : `Cita del ${when(event.scheduledAt)} cancelada`;
    await prisma.message.create({ data: { conversationId, role: "SYSTEM", content: `${TIMELINE_PREFIX} ${text}` } });
  } catch (error) {
    console.error("[meeting-timeline] No se pudo registrar la cita en el chat:", error);
  }
}
