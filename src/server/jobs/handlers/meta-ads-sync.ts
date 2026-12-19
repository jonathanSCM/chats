import { z } from "zod";
import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/server/db/client";
import { syncAdAccountSpend, extendAccessToken, getAdAccountInfo } from "@/server/services/meta-ads";
import { getPlatformSettings } from "@/server/services/platform-settings";
import { isMarketingEnabled } from "@/lib/features";
import { normalizeMetaAdAccountId } from "@/lib/meta-ad-account";
import { reconcileMetaAttribution } from "@/server/services/meta-attribution";
import { syncMetaAdAssets } from "@/server/services/meta-ad-assets";
import { associateLegacySpend } from "@/server/services/meta-legacy-history";

export const metaAdsSyncPayload = z.object({
  organizationId: z.string(),
  // Ventana de Meta para reprocesar histórico (last_90d, last_year...); sin esto se elige sola.
  datePreset: z.enum(["last_7d", "last_30d", "last_90d", "last_year"]).optional(),
});

const EXTEND_WHEN_LESS_THAN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Encolado desde syncMetaAdsIfDue() (api/cron/tick) para cada organización
 * que conectó Meta Ads. Usa el token que esa organización autorizó con
 * "Conectar con Facebook" (solo ads_read), no el de WhatsApp.
 */
export async function handleMetaAdsSync(rawPayload: unknown): Promise<void> {
  await runMetaAdsSync(rawPayload);
}

export type MetaAdsSyncResult =
  | { status: "ok"; rows: number }
  | { status: "skipped" } // apagado, desconectada o pendiente de reconexión
  | { status: "revoked" }; // Meta invalidó el token: hay que reconectar

/** Misma lógica del job, pero devolviendo el resultado (la usa también "Sincronizar ahora"). */
export async function runMetaAdsSync(rawPayload: unknown): Promise<MetaAdsSyncResult> {
  const { organizationId, datePreset } = metaAdsSyncPayload.parse(rawPayload);
  if (!isMarketingEnabled()) return { status: "skipped" }; // apagado: el job pendiente se descarta sin llamar a Meta

  const org = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { metaAdAccountId: true, metaAdsAccessToken: true, metaAdsTokenExpiresAt: true },
  });
  if (!org?.metaAdAccountId || !org.metaAdsAccessToken) return { status: "skipped" }; // desconectada o pendiente de reconexión

  let accessToken = decrypt(org.metaAdsAccessToken);

  // Best-effort: si falla la extensión, se intenta el sync igual con el token actual.
  if (org.metaAdsTokenExpiresAt && org.metaAdsTokenExpiresAt.getTime() - Date.now() < EXTEND_WHEN_LESS_THAN_MS) {
    try {
      const settings = await getPlatformSettings();
      if (settings.whatsappAppId && settings.whatsappAppSecret) {
        const extended = await extendAccessToken({
          accessToken,
          appId: settings.whatsappAppId,
          appSecret: settings.whatsappAppSecret,
        });
        accessToken = extended.accessToken;
        await prisma.organization.update({
          where: { id: organizationId },
          data: {
            metaAdsAccessToken: encrypt(extended.accessToken),
            metaAdsTokenExpiresAt: extended.expiresIn ? new Date(Date.now() + extended.expiresIn * 1000) : null,
          },
        });
      }
    } catch (error) {
      console.warn(`[meta-ads-sync] No se pudo extender el token de ${organizationId}:`, error);
    }
  }

  const info = await getAdAccountInfo(org.metaAdAccountId, accessToken);
  if (info?.currency) {
    await prisma.organization.updateMany({ where: { id: organizationId, metaAdAccountId: org.metaAdAccountId }, data: { metaAdCurrency: info.currency } });
  }

  let rows: number;
  try {
    rows = await syncAdAccountSpend(organizationId, org.metaAdAccountId, accessToken, datePreset, info?.timezone);
  } catch (error) {
    // 190 = token vencido/revocado: reintentar no sirve, hay que reconectar.
    // Se borra el token (la pantalla pasa a "Reconectar") y no se reintenta.
    if (error instanceof Error && error.message.includes('"code":190')) {
      await prisma.organization.update({
        where: { id: organizationId },
        data: { metaAdsAccessToken: null, metaAdsTokenExpiresAt: null },
      });
      return { status: "revoked" };
    }
    throw error;
  }

  const accountId = normalizeMetaAdAccountId(org.metaAdAccountId);
  if (accountId) {
    await syncMetaAdAssets(organizationId, accountId, accessToken);
    await associateLegacySpend(organizationId, accountId);
    await reconcileMetaAttribution(organizationId, accountId);
  }
  await prisma.organization.updateMany({
    where: { id: organizationId, metaAdAccountId: org.metaAdAccountId },
    data: { metaAdsLastSyncedAt: new Date() },
  });
  return { status: "ok", rows };
}
