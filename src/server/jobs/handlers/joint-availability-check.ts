import { z } from "zod";
import { checkJointTeam } from "@/server/services/joint-alerts";

export const jointAvailabilityCheckPayload = z.object({ botId: z.string() });

/** Revisa que el equipo de reunión de un número pueda recibir citas; si no, o quedan pocas, les avisa. */
export async function handleJointAvailabilityCheck(rawPayload: unknown): Promise<void> {
  const { botId } = jointAvailabilityCheckPayload.parse(rawPayload);
  await checkJointTeam(botId);
}
