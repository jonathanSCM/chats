import { z } from "zod";
import { syncMemberCopies } from "@/server/services/member-copies";

export const memberCopiesSyncPayload = z.object({ organizationId: z.string() });

/** Pone en el calendario de cada miembro las reuniones de su organización (ver services/member-copies.ts). */
export async function handleMemberCopiesSync(rawPayload: unknown): Promise<void> {
  const { organizationId } = memberCopiesSyncPayload.parse(rawPayload);
  await syncMemberCopies(organizationId);
}
