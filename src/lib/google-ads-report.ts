import { isGoogleAds, primaryVisit } from "@/lib/landing-origin";
import type { LandingVisitRow, ReportOpportunity } from "@/lib/landing-report";

export interface CampaignSpend {
  campaignId: string;
  campaignName: string;
  /** Día en la zona horaria de la cuenta publicitaria. */
  date: Date;
  cost: number;
  clicks: number;
  impressions: number;
}

export interface GoogleAdsReportRow {
  campaignId: string;
  campaign: string;
  cost: number;
  clicks: number;
  impressions: number;
  leads: number;
  quoted: number;
  won: number;
  wonValue: number;
  costPerLead: number | null;
  costPerSale: number | null;
}

export interface GoogleAdsReport {
  currency: string | null;
  /** Primer día que se cuenta (YYYY-MM-DD). */
  since: string;
  rows: GoogleAdsReportRow[];
  /** Leads de Google Ads sin identificador de campaña: no se pueden cruzar con el gasto. */
  withoutCampaign: number;
}

/** El gasto y los leads se cuentan sobre el mismo periodo. */
export const REPORT_DAYS = 90;

/**
 * Desde cuándo comparar: los últimos 90 días, pero nunca antes de la primera visita recibida (el gasto anterior a la
 * integración no tiene leads con los que compararse y dispararía el costo por lead).
 */
export function reportStart(firstVisit: Date | null, now: Date): string {
  const limit = new Date(now.getTime() - (REPORT_DAYS - 1) * 86_400_000);
  const start = firstVisit && firstVisit > limit ? firstVisit : limit;
  return start.toISOString().slice(0, 10);
}

/** Gasto de Google Ads por campaña frente a los leads, cotizaciones y ventas que trajo. */
export function buildGoogleAdsReport(
  spend: CampaignSpend[],
  visits: LandingVisitRow[],
  opportunities: ReportOpportunity[],
  since: string,
  currency: string | null,
): GoogleAdsReport {
  const rows = new Map<string, GoogleAdsReportRow>();
  const row = (campaignId: string, name: string) => {
    let found = rows.get(campaignId);
    if (!found) {
      found = { campaignId, campaign: name, cost: 0, clicks: 0, impressions: 0, leads: 0, quoted: 0, won: 0, wonValue: 0, costPerLead: null, costPerSale: null };
      rows.set(campaignId, found);
    }
    return found;
  };

  // Ordenado por fecha: si la campaña cambió de nombre, queda el más reciente.
  for (const s of [...spend].sort((a, b) => a.date.getTime() - b.date.getTime())) {
    if (s.date.toISOString().slice(0, 10) < since) continue;
    const r = row(s.campaignId, s.campaignName);
    r.campaign = s.campaignName;
    r.cost += s.cost;
    r.clicks += s.clicks;
    r.impressions += s.impressions;
  }

  const byContact = new Map<string, LandingVisitRow[]>();
  for (const v of visits) {
    if (!v.contactId || (!v.formAt && !v.conversationId)) continue;
    byContact.set(v.contactId, [...(byContact.get(v.contactId) ?? []), v]);
  }
  let withoutCampaign = 0;
  for (const [contactId, list] of byContact) {
    const visit = primaryVisit(list)!;
    if (!isGoogleAds(visit) || visit.createdAt.toISOString().slice(0, 10) < since) continue;
    if (!visit.campaignId) {
      withoutCampaign += 1;
      continue;
    }
    const r = row(visit.campaignId, visit.utmCampaign ?? visit.campaignId);
    const own = opportunities.filter((o) => o.contactId === contactId);
    r.leads += 1;
    if (own.some((o) => o.quoted || o.won)) r.quoted += 1;
    if (own.some((o) => o.won)) r.won += 1;
    r.wonValue += own.reduce((sum, o) => sum + (o.won ? o.value : 0), 0);
  }

  for (const r of rows.values()) {
    r.costPerLead = r.leads > 0 && r.cost > 0 ? r.cost / r.leads : null;
    r.costPerSale = r.won > 0 && r.cost > 0 ? r.cost / r.won : null;
  }
  return { currency, since, rows: [...rows.values()].sort((a, b) => b.cost - a.cost || b.leads - a.leads), withoutCampaign };
}
