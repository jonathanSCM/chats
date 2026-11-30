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

/**
 * Importe de una venta en la moneda de la cuenta publicitaria. Las ventas en dólares se convierten con el tipo de
 * cambio que fijó el dueño; sin él (o en otra moneda) no se pueden comparar con el gasto.
 */
export function toAccountCurrency(
  value: number,
  currency: string,
  accountCurrency: string | null,
  usdRate: number | null,
): { value: number; sameCurrency: boolean } {
  if (!accountCurrency || currency === accountCurrency) return { value, sameCurrency: true };
  if (currency === "USD" && usdRate) return { value: value * usdRate, sameCurrency: true };
  return { value, sameCurrency: false };
}

/** El gasto y los leads se cuentan sobre el mismo periodo. */
export const REPORT_DAYS = 90;

/** Fecha YYYY-MM-DD en la zona horaria de la cuenta publicitaria. */
export function dateInZone(date: Date, timeZone: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone ?? "UTC" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * Desde cuándo comparar: los últimos 90 días, pero nunca antes de la primera visita recibida (el gasto anterior a la
 * integración no tiene leads con los que compararse y dispararía el costo por lead).
 */
export function reportStart(firstVisit: Date | null, now: Date): string {
  const limit = new Date(now.getTime() - (REPORT_DAYS - 1) * 86_400_000);
  const start = firstVisit && firstVisit > limit ? firstVisit : limit;
  return start.toISOString().slice(0, 10);
}

export interface GoogleAdsLead {
  contactId: string;
  /** La visita que se le atribuye: la primera que vino de un anuncio. */
  visit: LandingVisitRow;
  opportunities: ReportOpportunity[];
}

/**
 * Clientes que llegaron por Google Ads dentro del periodo (llenaron el formulario o escribieron). Una venta o una
 * pérdida cerrada antes de esa visita no se le atribuye al anuncio.
 */
export function googleAdsLeads(
  visits: LandingVisitRow[],
  opportunities: ReportOpportunity[],
  since: string,
  until: string | null = null,
  timeZone: string | null = null,
): GoogleAdsLead[] {
  const byContact = new Map<string, LandingVisitRow[]>();
  for (const v of visits) {
    if (!v.contactId || (!v.formAt && !v.conversationId)) continue;
    byContact.set(v.contactId, [...(byContact.get(v.contactId) ?? []), v]);
  }
  const leads: GoogleAdsLead[] = [];
  for (const [contactId, list] of byContact) {
    const visit = primaryVisit(list)!;
    const day = dateInZone(visit.createdAt, timeZone);
    if (!isGoogleAds(visit) || day < since || (until && day > until)) continue;
    const own = opportunities.filter((o) => o.contactId === contactId && !(o.closedAt && o.closedAt < visit.createdAt));
    leads.push({ contactId, visit, opportunities: own });
  }
  return leads;
}

export interface LeadResult {
  leads: number;
  quoted: number;
  won: number;
  wonValue: number;
}

/** Suma un lead a la fila de su campaña o palabra clave. */
export function addLead(row: LeadResult, lead: GoogleAdsLead): void {
  const own = lead.opportunities;
  row.leads += 1;
  // Una venta pasó por cotización aunque no se haya marcado la propuesta.
  if (own.some((o) => o.quoted || o.won)) row.quoted += 1;
  if (own.some((o) => o.won)) row.won += 1;
  row.wonValue += own.reduce((sum, o) => sum + (o.won ? o.value : 0), 0);
}

export const perUnit = (cost: number, units: number): number | null => (units > 0 && cost > 0 ? cost / units : null);

/** Gasto de Google Ads por campaña frente a los leads, cotizaciones y ventas que trajo. */
export function buildGoogleAdsReport(
  spend: CampaignSpend[],
  visits: LandingVisitRow[],
  opportunities: ReportOpportunity[],
  since: string,
  currency: string | null,
  until: string | null = null,
  timeZone: string | null = null,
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
    const day = s.date.toISOString().slice(0, 10);
    if (day < since || (until && day > until)) continue;
    const r = row(s.campaignId, s.campaignName);
    r.campaign = s.campaignName;
    r.cost += s.cost;
    r.clicks += s.clicks;
    r.impressions += s.impressions;
  }

  let withoutCampaign = 0;
  for (const lead of googleAdsLeads(visits, opportunities, since, until, timeZone)) {
    const { campaignId, utmCampaign } = lead.visit;
    if (!campaignId) {
      withoutCampaign += 1;
      continue;
    }
    addLead(row(campaignId, utmCampaign ?? campaignId), lead);
  }

  for (const r of rows.values()) {
    r.costPerLead = perUnit(r.cost, r.leads);
    r.costPerSale = perUnit(r.cost, r.won);
  }
  return { currency, since, rows: [...rows.values()].sort((a, b) => b.cost - a.cost || b.leads - a.leads), withoutCampaign };
}
