import { z } from "zod";
import { sendLeadReminder } from "@/server/services/ai/lead-reminder";

export const leadReminderPayload = z.object({ conversationId: z.string() });

/** El lead dejó de contestarle al bot: se le recuerda antes de que se cierre la ventana de 24 horas de WhatsApp. */
export async function handleLeadReminder(rawPayload: unknown): Promise<void> {
  await sendLeadReminder(leadReminderPayload.parse(rawPayload).conversationId);
}
