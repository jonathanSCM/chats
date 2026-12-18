import { prisma } from "@/server/db/client";
import { GRAPH_API_VERSION } from "@/server/services/whatsapp";
import { normalizeMetaAdAccountId } from "@/lib/meta-ad-account";

type AssetKind = "campaign" | "adset" | "ad";
interface AssetRow {
  id: string;
  name?: string;
  effective_status?: string;
  campaign_id?: string;
  adset_id?: string;
}

/** Refresh the latest inventory, including objects with no activity in Insights. */
export async function syncMetaAdAssets(organizationId: string, account: string, accessToken: string): Promise<void> {
  const accountId = normalizeMetaAdAccountId(account);
  if (!accountId) throw new Error("Cuenta publicitaria inválida.");
  const startedAt = new Date();
  const edges: Array<{ kind: AssetKind; edge: string; fields: string }> = [
    { kind: "campaign", edge: "campaigns", fields: "id,name,effective_status" },
    { kind: "adset", edge: "adsets", fields: "id,name,effective_status,campaign_id" },
    { kind: "ad", edge: "ads", fields: "id,name,effective_status,campaign_id,adset_id" },
  ];
  for (const { kind, edge, fields } of edges) {
    let next: string | null = `https://graph.facebook.com/${GRAPH_API_VERSION}/act_${accountId}/${edge}?fields=${encodeURIComponent(fields)}&limit=500`;
    const visited = new Set<string>();
    while (next) {
      if (visited.has(next)) throw new Error("Meta repitió una página del inventario.");
      visited.add(next);
      const response = await fetch(next, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!response.ok) throw new Error(`No se pudo sincronizar ${edge} (${response.status}).`);
      const page = await response.json() as { data?: AssetRow[]; paging?: { next?: string } };
      const rows = (page.data ?? []).filter((row) => row.id);
      for (let offset = 0; offset < rows.length; offset += 100) {
        await prisma.$transaction(rows.slice(offset, offset + 100).map((row) => {
          const data = { name: row.name ?? row.id, effectiveStatus: row.effective_status ?? null,
            campaignId: row.campaign_id ?? null, adsetId: row.adset_id ?? null, syncedAt: startedAt };
          return prisma.metaAdAsset.upsert({
            where: { organizationId_adAccountId_kind_externalId: { organizationId, adAccountId: accountId, kind, externalId: row.id } },
            create: { organizationId, adAccountId: accountId, kind, externalId: row.id, ...data }, update: data,
          });
        }));
      }
      next = page.paging?.next ?? null;
    }
    // Retain records that disappeared from the current inventory.
    await prisma.metaAdAsset.updateMany({
      where: { organizationId, adAccountId: accountId, kind, syncedAt: { lt: startedAt } },
      data: { effectiveStatus: null },
    });
  }
}
