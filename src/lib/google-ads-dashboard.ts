import {
  addLead,
  buildGoogleAdsReport,
  googleAdsLeads,
  perUnit,
  type CampaignSpend,
  type GoogleAdsReportRow,
  type LeadResult,
} from "@/lib/google-ads-report";
import type { LandingVisitRow, ReportOpportunity } from "@/lib/landing-report";

export interface KeywordSpend {
  campaignId: string;
  keyword: string;
  matchType: string | null;
  cost: number;
  clicks: number;
  impressions: number;
}

export interface DashboardOpportunity extends ReportOpportunity {
  id: string;
  stageId: string;
  open: boolean;
  /** En la misma moneda que la cuenta publicitaria; si no, su valor no entra en ingresos ni retorno. */
  sameCurrency: boolean;
  assignedToId: string | null;
  service: string | null;
}

export interface FunnelStage {
  id: string;
  label: string;
  color: string;
}

export interface KeywordRow extends LeadResult {
  key: string;
  keyword: string;
  campaign: string;
  cost: number;
  clicks: number;
  impressions: number;
  costPerLead: number | null;
}

export interface DashboardFilters {
  campaignId?: string | null;
  vendorId?: string | null;
  service?: string | null;
  city?: string | null;
}

export interface DashboardInput {
  spend: CampaignSpend[];
  keywords: KeywordSpend[];
  visits: LandingVisitRow[];
  opportunities: DashboardOpportunity[];
  cityByContact: Map<string, string | null>;
  /** Etapas del embudo en orden (las abiertas y la de ganado). */
  stages: FunnelStage[];
  /** Etapas por las que pasó cada oportunidad, además de la actual. */
  reached: Map<string, Set<string>>;
  since: string;
  until: string;
  currency: string | null;
  timeZone: string | null;
  filters: DashboardFilters;
}

/** «+software "a medida"» y «software a medida» son la misma palabra clave. */
export function normalizeKeyword(keyword: string): string {
  return keyword.toLowerCase().replace(/["+[\]]/g, "").replace(/\s+/g, " ").trim();
}

export function buildGoogleAdsDashboard(input: DashboardInput) {
  const { filters, since, until, currency, timeZone } = input;
  const inCampaign = (id: string | null | undefined) => !filters.campaignId || id === filters.campaignId;
  // Ingresos solo en la moneda de la cuenta publicitaria (no hay tipo de cambio).
  const opportunities = input.opportunities.map((o) => ({ ...o, value: o.sameCurrency ? o.value : 0 }));

  const peopleFiltered = Boolean(filters.vendorId || filters.service || filters.city);
  const matches = (o: DashboardOpportunity) =>
    (!filters.vendorId || o.assignedToId === filters.vendorId) && (!filters.service || o.service === filters.service);
  const filtered = opportunities.filter(matches);
  const allowed = (contactId: string) => {
    if (filters.city && input.cityByContact.get(contactId) !== filters.city) return false;
    return !(filters.vendorId || filters.service) || filtered.some((o) => o.contactId === contactId);
  };
  // El filtro de campaña se aplica a la visita atribuida, no antes: cambiaría cuál es la primera.
  const leads = googleAdsLeads(input.visits, filtered, since, until, timeZone).filter(
    (l) => allowed(l.contactId) && inCampaign(l.visit.campaignId),
  );
  const leadIds = new Set(leads.map((l) => l.contactId));

  const spend = input.spend.filter((s) => inCampaign(s.campaignId));
  const report = buildGoogleAdsReport(
    spend,
    input.visits.filter((v) => v.contactId && leadIds.has(v.contactId)),
    filtered,
    since,
    currency,
    until,
    timeZone,
  );
  const campaigns: GoogleAdsReportRow[] = report.rows;
  const campaignName = new Map(campaigns.map((c) => [c.campaignId, c.campaign]));

  // ── Palabras clave ──
  const keywords = new Map<string, KeywordRow>();
  const keywordRow = (campaignId: string, keyword: string) => {
    const key = JSON.stringify([campaignId, normalizeKeyword(keyword)]);
    let row = keywords.get(key);
    if (!row) {
      row = { key, keyword, campaign: campaignName.get(campaignId) ?? "—", cost: 0, clicks: 0, impressions: 0, leads: 0, quoted: 0, won: 0, wonValue: 0, costPerLead: null };
      keywords.set(key, row);
    }
    return row;
  };
  for (const k of input.keywords) {
    if (!inCampaign(k.campaignId)) continue;
    const row = keywordRow(k.campaignId, k.keyword);
    row.cost += k.cost;
    row.clicks += k.clicks;
    row.impressions += k.impressions;
  }
  for (const lead of leads) {
    const term = lead.visit.utmTerm;
    if (!term || !normalizeKeyword(term)) continue;
    addLead(keywordRow(lead.visit.campaignId ?? "", term), lead);
  }
  for (const row of keywords.values()) row.costPerLead = perUnit(row.cost, row.leads);

  // ── Totales ──
  const total = (pick: (c: GoogleAdsReportRow) => number) => campaigns.reduce((sum, c) => sum + pick(c), 0);
  const cost = total((c) => c.cost);
  const clicks = total((c) => c.clicks);
  const impressions = total((c) => c.impressions);
  // Incluye los leads sin identificador de campaña: son leads de Google Ads aunque no salgan en la tabla.
  const totals: LeadResult = { leads: 0, quoted: 0, won: 0, wonValue: 0 };
  for (const lead of leads) addLead(totals, lead);
  const leadOpportunities = leads.flatMap((l) => l.opportunities as DashboardOpportunity[]);

  const metrics = {
    cost,
    clicks,
    impressions,
    ...totals,
    ctr: impressions > 0 ? clicks / impressions : null,
    costPerClick: perUnit(cost, clicks),
    costPerLead: perUnit(cost, totals.leads),
    costPerQuote: perUnit(cost, totals.quoted),
    costPerSale: perUnit(cost, totals.won),
    roas: cost > 0 ? totals.wonValue / cost : null,
    openValue: leadOpportunities.filter((o) => o.open).reduce((sum, o) => sum + o.value, 0),
  };

  // ── Embudo ──: un lead cuenta en una etapa si alguna de sus oportunidades llegó a ella o a una posterior.
  const highest = leads.map((lead) =>
    (lead.opportunities as DashboardOpportunity[]).reduce((max, o) => {
      const seen = new Set([o.stageId, ...(input.reached.get(o.id) ?? [])]);
      return input.stages.reduce((m, s, i) => (seen.has(s.id) ? Math.max(m, i) : m), max);
    }, -1),
  );
  const steps = [
    { id: "impressions", label: "Impresiones", color: null as string | null, count: impressions },
    { id: "clicks", label: "Clics", color: null, count: clicks },
    { id: "leads", label: "Leads", color: null, count: totals.leads },
    ...input.stages.map((s, i) => ({ id: s.id, label: s.label, color: s.color as string | null, count: highest.filter((h) => h >= i).length })),
  ];
  const funnel = steps.map((step, i) => ({
    ...step,
    conversionFromPrev: i > 0 && steps[i - 1].count > 0 ? step.count / steps[i - 1].count : null,
  }));

  return {
    currency,
    since,
    until,
    metrics,
    funnel,
    campaigns,
    keywords: [...keywords.values()].sort((a, b) => b.cost - a.cost || b.leads - a.leads).slice(0, 200),
    withoutCampaign: leads.filter((l) => !l.visit.campaignId).length,
    // Solo avisa de las que tienen un importe que se está dejando fuera.
    otherCurrency: input.opportunities.filter((o) => !o.sameCurrency && o.value > 0 && leadOpportunities.some((l) => l.id === o.id)).length,
    peopleFiltered,
  };
}

export type GoogleAdsDashboard = ReturnType<typeof buildGoogleAdsDashboard>;
