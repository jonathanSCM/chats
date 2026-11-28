import { z } from "zod";
import { syncGoogleAds } from "@/server/services/google-ads-connection";

const payload = z.object({ organizationId: z.string() });

/**
 * Encolado desde api/cron/tick para cada organización con una cuenta de Google Ads elegida. Un fallo queda anotado en
 * la conexión (se ve en Organización > Integraciones) y se reintenta en la siguiente tanda, sin reintentos seguidos.
 */
export async function handleGoogleAdsSync(rawPayload: unknown): Promise<void> {
  const { organizationId } = payload.parse(rawPayload);
  await syncGoogleAds(organizationId);
}
