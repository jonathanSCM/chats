import { z } from "zod";
import { prisma } from "@/server/db/client";
import { getCalendarForSync } from "@/server/services/google-calendar-user";
import { loadConversation, sendAndSave } from "@/server/services/ai/qualification-bot";
import { scheduleMeetingBotJoin } from "@/server/services/meeting-bot";

const payloadSchema = z.object({ meetingId: z.string(), conversationId: z.string().optional() });

export async function handleMeetingConference(raw: unknown): Promise<void> {
  const { meetingId, conversationId } = payloadSchema.parse(raw);
  const meeting = await prisma.meeting.findUnique({ where: { id: meetingId } });
  if (!meeting || meeting.meetingUrl || !meeting.googleEventId || !meeting.googleCalendarOwnerId ||
    !["SCHEDULED", "CONFIRMED"].includes(meeting.status)) return;

  const client = await getCalendarForSync(meeting.googleCalendarOwnerId);
  if (!client) throw new Error("El calendario del organizador no está conectado.");
  const { data } = await client.calendar.events.get({
    calendarId: meeting.googleCalendarId ?? "primary",
    eventId: meeting.googleEventId,
  });
  const url = data.hangoutLink ?? data.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;
  if (!url) throw new Error("Google todavía no devolvió el enlace de Meet.");

  const updated = await prisma.meeting.updateMany({
    where: { id: meetingId, googleEventId: meeting.googleEventId, meetingUrl: null, status: { in: ["SCHEDULED", "CONFIRMED"] } },
    data: { meetingUrl: url },
  });
  if (!updated.count) return;
  if (meeting.botEnabled) await scheduleMeetingBotJoin(meeting.id, meeting.scheduledAt);
  if (!conversationId) return;

  // Si la conversación ya no está abierta, el equipo puede compartir el enlace desde el CRM.
  try {
    const conversation = await loadConversation(conversationId);
    const lastInbound = await prisma.message.findFirst({
      where: { conversationId, role: "CUSTOMER", isHistorical: false },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (conversation && conversation.organizationId === meeting.organizationId && conversation.aiQualificationEnabled &&
      !conversation.botPaused && (!conversation.aiTestPhone || conversation.aiTestPhone === conversation.customerPhone) &&
      lastInbound && Date.now() - lastInbound.createdAt.getTime() < 24 * 60 * 60 * 1000) {
      await sendAndSave(conversation, `Enlace de la reunión: ${url}`);
      return;
    }
  } catch (error) {
    console.warn("[meeting-conference] No se pudo compartir el enlace:", error);
  }
  await prisma.message.create({
    data: { conversationId, role: "SYSTEM", content: `El enlace de Meet está disponible en la reunión. Compártelo con el cliente: ${url}` },
  });
}

export async function markMeetingConferenceFailed(raw: unknown): Promise<void> {
  const { meetingId, conversationId } = payloadSchema.parse(raw);
  const meeting = await prisma.meeting.findUnique({ where: { id: meetingId } });
  if (!meeting || meeting.meetingUrl || !["SCHEDULED", "CONFIRMED"].includes(meeting.status)) return;
  if (conversationId) {
    await prisma.message.create({
      data: { conversationId, role: "SYSTEM", content: "Google no devolvió el enlace de Meet tras varios intentos. Revisa el evento y comparte el enlace con el cliente." },
    });
  }
  console.warn(`[meeting-conference] No se recuperó el enlace de la reunión ${meetingId}.`);
}
