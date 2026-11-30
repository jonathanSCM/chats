import { originCampaign, originPlatform, primaryVisit, type OriginFields } from "@/lib/landing-origin";

/** Lo que se muestra del origen de un cliente (chat y Seguimiento). */
export interface LandingOrigin {
  platform: string;
  campaign: string | null;
  keyword: string | null;
  at: string;
  landingUrl: string | null;
  activity: string | null;
  need: string | null;
  /** Llenó el formulario (además o en vez de escribir). */
  form: boolean;
  visits: number;
}

export type LandingVisitRow = OriginFields & {
  createdAt: Date;
  formAt: Date | null;
  conversationId: string | null;
  contactId: string | null;
  landingUrl?: string | null;
  activity?: string | null;
  need?: string | null;
};

/** Campos de LandingVisit que necesitan estas funciones. */
export const LANDING_VISIT_SELECT = {
  contactId: true,
  conversationId: true,
  createdAt: true,
  formAt: true,
  gclid: true,
  gbraid: true,
  wbraid: true,
  fbclid: true,
  utmSource: true,
  utmMedium: true,
  utmCampaign: true,
  utmTerm: true,
  campaignId: true,
  landingUrl: true,
  activity: true,
  need: true,
} as const;

export function landingOrigin(visits: LandingVisitRow[]): LandingOrigin | null {
  const visit = primaryVisit(visits);
  if (!visit) return null;
  // Lo que escribió en el formulario puede venir en otra visita distinta de la que trajo el anuncio.
  const form = visits.find((v) => v.formAt);
  return {
    platform: originPlatform(visit),
    campaign: originCampaign(visit),
    keyword: visit.utmTerm ?? null,
    at: visit.createdAt.toISOString(),
    landingUrl: visit.landingUrl ?? null,
    activity: form?.activity ?? null,
    need: form?.need ?? null,
    form: Boolean(form),
    visits: visits.length,
  };
}

export interface LandingReportRow {
  platform: string;
  campaign: string;
  keyword: string;
  leads: number;
  quoted: number;
  won: number;
  wonValue: number;
}

export interface ReportOpportunity {
  contactId: string;
  quoted: boolean;
  won: boolean;
  value: number;
  /** Cuándo se ganó o perdió. */
  closedAt?: Date | null;
}

/**
 * Leads, cotizaciones y ventas por campaña y palabra clave. Un lead es un contacto (no una visita) y cuenta en la
 * primera visita que vino de un anuncio. Pulsar el botón de WhatsApp sin escribir no cuenta.
 */
export function buildLandingReport(visits: LandingVisitRow[], opportunities: ReportOpportunity[]): LandingReportRow[] {
  const byContact = new Map<string, LandingVisitRow[]>();
  for (const v of visits) {
    if (!v.contactId || (!v.formAt && !v.conversationId)) continue;
    byContact.set(v.contactId, [...(byContact.get(v.contactId) ?? []), v]);
  }
  const rows = new Map<string, LandingReportRow>();
  for (const [contactId, list] of byContact) {
    const visit = primaryVisit(list)!;
    const platform = originPlatform(visit);
    const campaign = originCampaign(visit) ?? "Sin campaña";
    const keyword = visit.utmTerm ?? "";
    const key = JSON.stringify([platform, campaign, keyword]);
    const row = rows.get(key) ?? { platform, campaign, keyword, leads: 0, quoted: 0, won: 0, wonValue: 0 };
    // Lo cerrado antes de esa visita no lo trajo el anuncio.
    const own = opportunities.filter((o) => o.contactId === contactId && !(o.closedAt && o.closedAt < visit.createdAt));
    row.leads += 1;
    // Una venta pasó por cotización aunque no se haya marcado la propuesta.
    if (own.some((o) => o.quoted || o.won)) row.quoted += 1;
    if (own.some((o) => o.won)) row.won += 1;
    row.wonValue += own.reduce((sum, o) => sum + (o.won ? o.value : 0), 0);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.leads - a.leads || b.won - a.won);
}
