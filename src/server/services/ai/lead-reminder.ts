import { prisma } from "@/server/db/client";
import { enqueueOrReschedule } from "@/server/jobs/queue";
import { REMINDER_TEXT, reminderKind, reminderTime } from "@/lib/lead-reminder";
import { loadConversation, sendAndSave, sendDayList } from "./qualification-bot";

export const LEAD_REMINDER_JOB = "bot_lead_reminder";

/** Con cada mensaje del cliente se corre el aviso hacia adelante: hay uno solo por conversación. */
export async function scheduleLeadReminder(conversationId: string, timeZone: string): Promise<void> {
  await enqueueOrReschedule({
    type: LEAD_REMINDER_JOB,
    uniqueKey: `${LEAD_REMINDER_JOB}:${conversationId}`,
    payload: { conversationId },
    runAfter: reminderTime(new Date(), timeZone),
    // Sin reintentos: si el envío quedó a medias, es mejor no avisar que avisar dos veces.
    maxAttempts: 1,
  });
}

/** Le escribe al lead que dejó de contestar, solo si el bot sigue a cargo y espera una respuesta. */
export async function sendLeadReminder(conversationId: string, now = new Date()): Promise<void> {
  const conversation = await loadConversation(conversationId);
  if (!conversation || conversation.botPaused || !conversation.aiQualificationEnabled) return;
  if (conversation.aiTestPhone && conversation.aiTestPhone !== conversation.customerPhone) return;
  // Ya eligió horario y falta su correo: eso lo cierra joint_booking_timeout.
  if (conversation.pendingSlotAt) return;

  const [state, recent, meeting] = await Promise.all([
    prisma.conversation.findUnique({ where: { id: conversationId }, select: { blocked: true, status: true } }),
    prisma.message.findMany({
      where: { conversationId, role: { in: ["CUSTOMER", "BOT", "STAFF"] } },
      select: { role: true, content: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 40,
    }),
    conversation.contact
      ? prisma.meeting.findFirst({
          where: { opportunity: { contactId: conversation.contact.id }, status: { not: "CANCELED" }, scheduledAt: { gte: now } },
          select: { id: true },
        })
      : null,
  ]);
  if (!state || state.blocked || state.status === "CLOSED" || meeting) return;

  const kind = reminderKind(recent.reverse(), now, conversation.timezone);
  if (!kind) return;
  // Los horarios de ayer pueden estar ocupados: se manda la lista de nuevo, con los que siguen libres.
  if (kind === "schedule") await sendDayList(conversationId, 0, REMINDER_TEXT.schedule);
  else await sendAndSave(conversation, REMINDER_TEXT[kind]);
}
