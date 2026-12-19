import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db/client";
import type { AdReferralInfo } from "@/server/services/whatsapp";
import type { AdInfo } from "@/server/services/meta-ads";
import { resolveAdInfo } from "@/server/services/meta-ads";
import { decrypt } from "@/lib/crypto";
import { normalizeMetaAdAccountId } from "@/lib/meta-ad-account";
import { enqueue } from "@/server/jobs/queue";

async function queueLeadSubmitted(organizationId: string, opportunityId: string): Promise<void> {
  const org = await prisma.organization.findUnique({ where: { id: organizationId },
    select: { metaAdAccountId: true, metaConversionDestinationRequired: true, metaConversionDatasetId: true, metaConversionWabaId: true } });
  const account = normalizeMetaAdAccountId(org?.metaAdAccountId);
  if (!account || !org?.metaConversionDestinationRequired || !org.metaConversionDatasetId || !org.metaConversionWabaId) return;
  const touch = await prisma.metaAttributionTouch.findFirst({ where: { organizationId, opportunityId,
    adAccountId: { in: [account, `act_${account}`] }, ctwaClid: { not: null } }, select: { id: true } });
  if (!touch) return;
  await enqueue({ type: "meta_conversion_event", payload: { opportunityId, eventName: "LeadSubmitted" },
    uniqueKey: `meta-lead-submitted-${opportunityId}` });
}

/** Resolve an ad with the organization's marketing connection. A missing connection
 * leaves the original referral available for later reconciliation. */
export async function enrichMetaReferral(organizationId: string, referral: AdReferralInfo): Promise<AdReferralInfo & Partial<AdInfo>> {
  if (!referral.sourceId || referral.sourceType !== "ad") return referral;
  try {
    const org = await prisma.organization.findUnique({
      where: { id: organizationId },
      select: { metaAdsAccessToken: true },
    });
    if (!org?.metaAdsAccessToken) return referral;
    const info = await resolveAdInfo(referral.sourceId, decrypt(org.metaAdsAccessToken));
    return { ...referral, ...(info ?? {}) };
  } catch {
    return referral;
  }
}

/**
 * Registra un touch de atribución (Anuncio → WhatsApp → conversación →
 * contacto) en MetaAttributionTouch -- tabla append-only, a diferencia de
 * Conversation.adReferralData (que solo guarda el touch más reciente
 * dentro de su ventana de 24h y sigue usándose tal cual para el badge
 * "Anuncio" del inbox). Se llama en paralelo a esos campos, nunca en
 * reemplazo. `opportunityId` arranca null -- se completa después, cuando
 * (si) esta conversación deriva en una oportunidad real (ver
 * linkAttributionToOpportunity).
 */
export async function recordAttributionTouch(params: {
  organizationId: string;
  contactId: string;
  conversationId: string;
  adReferral: AdReferralInfo & Partial<AdInfo>;
}): Promise<void> {
  const { organizationId, contactId, conversationId, adReferral } = params;
  if (adReferral.ctwaClid) {
    const existing = await prisma.metaAttributionTouch.findFirst({
      where: { organizationId, conversationId, ctwaClid: adReferral.ctwaClid }, select: { id: true },
    });
    if (existing) return;
  }
  const linked = await prisma.metaAttributionTouch.findFirst({
    where: { organizationId, conversationId, opportunityId: { not: null } },
    orderBy: { capturedAt: "desc" }, select: { opportunityId: true },
  });
  await prisma.metaAttributionTouch.create({
    data: {
      organizationId,
      contactId,
      conversationId,
      opportunityId: linked?.opportunityId ?? null,
      ctwaClid: adReferral.ctwaClid ?? null,
      sourceId: adReferral.sourceId ?? null,
      sourceType: adReferral.sourceType ?? null,
      sourceUrl: adReferral.sourceUrl ?? null,
      referralJson: adReferral as unknown as Prisma.InputJsonValue,
      adAccountId: adReferral.adAccountId ?? null,
      campaignId: adReferral.campaignId ?? null,
      campaignName: adReferral.campaignName ?? null,
      adsetId: adReferral.adsetId ?? null,
      adsetName: adReferral.adsetName ?? null,
      adId: adReferral.sourceType === "ad" ? adReferral.sourceId : null,
      adName: adReferral.adName ?? null,
    },
  });
}

/** Reconcile referrals whose ad could not be resolved when the message arrived. */
export async function reconcileMetaAttribution(organizationId: string, accountId: string): Promise<void> {
  const touches = await prisma.metaAttributionTouch.findMany({
    where: { organizationId, adAccountId: null, sourceType: "ad", sourceId: { not: null } },
    select: { id: true, sourceId: true, opportunityId: true },
  });
  const ids = [...new Set(touches.flatMap((t) => t.sourceId ? [t.sourceId] : []))];
  if (!ids.length) return;
  const ads = await prisma.metaAdAsset.findMany({
    where: { organizationId, adAccountId: accountId, kind: "ad", externalId: { in: ids } },
    select: { externalId: true, name: true, adsetId: true, campaignId: true },
  });
  const byId = new Map(ads.map((ad) => [ad.externalId, ad]));
  for (const touch of touches) {
    const ad = touch.sourceId ? byId.get(touch.sourceId) : undefined;
    if (!ad) continue;
    const updated = await prisma.metaAttributionTouch.updateMany({
      where: { id: touch.id, organizationId, adAccountId: null },
      data: { adAccountId: accountId, adId: ad.externalId, adName: ad.name,
        ...(ad.adsetId ? { adsetId: ad.adsetId } : {}),
        ...(ad.campaignId ? { campaignId: ad.campaignId } : {}) },
    });
    if (updated.count && touch.opportunityId) await queueLeadSubmitted(organizationId, touch.opportunityId);
  }
}

/**
 * Cuando una conversación deriva en una oportunidad real, liga el touch de
 * atribución de ESA conversación puntual a la oportunidad nueva -- es lo
 * que permite reportar la venta a Meta (reportOpportunityWon) con la
 * atribución ya resuelta desde la oportunidad en vez de tener que
 * rebuscarla por teléfono. No hace nada si la conversación no tiene ningún
 * touch (lead orgánico, no vino de un anuncio).
 */
export async function linkAttributionToOpportunity(
  conversationId: string,
  opportunityId: string,
): Promise<void> {
  await prisma.metaAttributionTouch.updateMany({
    where: { conversationId, opportunityId: null },
    data: { opportunityId },
  });
  const touch = await prisma.metaAttributionTouch.findFirst({ where: { conversationId, opportunityId }, select: { organizationId: true } });
  if (touch) await queueLeadSubmitted(touch.organizationId, opportunityId);
}
