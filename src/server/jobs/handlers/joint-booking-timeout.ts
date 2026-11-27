import { z } from "zod";
import { finishPendingBooking } from "@/server/services/ai/qualification-bot";

export const jointBookingTimeoutPayload = z.object({ conversationId: z.string(), slot: z.string() });

/** El lead eligió un horario y no contestó la pregunta del correo: se agenda sin él. */
export async function handleJointBookingTimeout(rawPayload: unknown): Promise<void> {
  const { conversationId, slot } = jointBookingTimeoutPayload.parse(rawPayload);
  await finishPendingBooking(conversationId, new Date(slot));
}
