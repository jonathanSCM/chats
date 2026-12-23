import { prisma } from "@/server/db/client";
import { enqueue, runJobsSoon } from "@/server/jobs";

/**
 * Al crear, reprogramar o cancelar una reunión, copia el cambio en los calendarios del equipo de inmediato, sin esperar
 * al próximo tick del cron. Cada llamada usa su propia clave, así no se descarta por duplicado.
 */
export function queueMemberCopiesNow(organizationId: string): void {
  void enqueue({ type: "member_copies_sync", payload: { organizationId }, uniqueKey: `member-copies-now-${organizationId}-${Date.now()}-${Math.random().toString(36).slice(2)}` })
    .then(() => runJobsSoon())
    .catch((error) => console.error("[member-copies] No se pudo encolar la copia inmediata:", error));
}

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
