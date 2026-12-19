import { prisma } from "@/server/db/client";
import { normalizeMetaAdAccountId } from "@/lib/meta-ad-account";

/**
 * Solo asocia filas antiguas cuando el inventario de Meta confirma que el
 * anuncio pertenece a esta cuenta. Las filas ya asociadas se conservan.
 */
export async function associateLegacySpend(organizationId: string, account: string): Promise<void> {
  const accountId = normalizeMetaAdAccountId(account);
  if (!accountId) throw new Error("Cuenta publicitaria inválida.");
  const ads = await prisma.metaAdAsset.findMany({
    where: { organizationId, adAccountId: accountId, kind: "ad" },
    select: { externalId: true },
  });
  for (let i = 0; i < ads.length; i += 500) {
    await prisma.adSpendSnapshot.updateMany({
      where: { organizationId, adAccountId: null, adId: { in: ads.slice(i, i + 500).map((ad) => ad.externalId) } },
      data: { adAccountId: accountId },
    });
  }
}
