/**
 * Origen de un lead que llegó por una landing: lectura del código `Ref` y cómo se le muestra al equipo. Sin base de
 * datos, para poder usarlo también en el navegador.
 */

export interface OriginFields {
  gclid?: string | null;
  gbraid?: string | null;
  wbraid?: string | null;
  fbclid?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmTerm?: string | null;
  campaignId?: string | null;
}

/** Línea `Ref: a1b2c3d4` que la landing agrega al mensaje de WhatsApp. */
export function extractLandingRef(text: string | null | undefined): string | null {
  const match = /\bref\s*:\s*([a-z0-9]{8})(?![a-z0-9])/i.exec(text ?? "");
  return match ? match[1]!.toLowerCase() : null;
}

export function isGoogleAds(v: OriginFields): boolean {
  if (v.gclid || v.gbraid || v.wbraid) return true;
  return /google/i.test(v.utmSource ?? "") && /^(cpc|ppc|paid)/i.test(v.utmMedium ?? "");
}

export function originPlatform(v: OriginFields): string {
  if (isGoogleAds(v)) return "Google Ads";
  const source = v.utmSource?.trim() ?? "";
  if (v.fbclid || /^(facebook|instagram|meta|fb|ig)$/i.test(source)) return "Facebook / Instagram";
  return source || "Landing";
}

export function originCampaign(v: OriginFields): string | null {
  return v.utmCampaign || (v.campaignId ? `Campaña ${v.campaignId}` : null);
}

/** "Google Ads · campaña · palabra clave" (lo que haya). */
export function originSummary(v: OriginFields): string {
  return [originPlatform(v), originCampaign(v), v.utmTerm ? `«${v.utmTerm}»` : null].filter(Boolean).join(" · ");
}

/**
 * La visita que explica el origen de un cliente: la primera que vino de un anuncio y, si ninguna, la primera.
 * `visits` en cualquier orden.
 */
export function primaryVisit<T extends OriginFields & { createdAt: Date | string }>(visits: T[]): T | null {
  const sorted = [...visits].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  return sorted.find(isGoogleAds) ?? sorted[0] ?? null;
}
