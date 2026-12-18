import { prisma } from "@/server/db/client";
import { enqueue, runJobsSoon } from "@/server/jobs";

/** Al conectar (o reconectar) Google se copian de inmediato las reuniones de cada organización donde es miembro. */
export async function enqueueMemberCopiesForUser(userId: string): Promise<void> {
  const memberships = await prisma.organizationMembership.findMany({ where: { userId }, select: { organizationId: true } });
  if (memberships.length === 0) return;
  const stamp = new Date().toISOString().slice(0, 19);
  for (const { organizationId } of memberships) {
    await enqueue({ type: "member_copies_sync", payload: { organizationId }, uniqueKey: `member-copies-user-${userId}-${organizationId}-${stamp}` });
  }
  runJobsSoon();
}
