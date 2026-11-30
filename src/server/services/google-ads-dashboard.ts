import { prisma } from "@/server/db/client";

/** La cuenta cuyo panel se puede mostrar: función habilitada y cuenta publicitaria elegida; si no, null. */
export async function getGoogleAdsDashboardAccount(organizationId: string) {
  const connection = await prisma.googleAdsConnection.findUnique({
    where: { organizationId },
    select: {
      customerId: true,
      customerName: true,
      currency: true,
      usdRate: true,
      autoRate: true,
      autoRateAt: true,
      timeZone: true,
      lastSyncedAt: true,
      lastError: true,
      organization: { select: { landingsEnabled: true } },
    },
  });
  if (!connection?.customerId || !connection.organization.landingsEnabled) return null;
  return { ...connection, customerId: connection.customerId };
}
