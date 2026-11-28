import { z } from "zod";

/**
 * Cuerpo que envía una landing (ver docs/LANDING-integracion-crm.md). Los textos largos se recortan en vez de
 * rechazar el envío: un lead no se pierde por un campo pasado de largo.
 */

const text = (max: number) =>
  z
    .unknown()
    .optional()
    .transform((v) => {
      if (typeof v !== "string") return null;
      const clean = v.replace(/\u0000/g, "").trim().slice(0, max);
      // "{keyword}" sin reemplazar: la URL del anuncio se abrió a mano o el parámetro no aplica.
      return clean && !/^\{[a-z_]+\}$/i.test(clean) ? clean : null;
    });

export const landingPayloadSchema = z.object({
  siteKey: z.string().min(1).max(80),
  type: z.enum(["form", "whatsapp_click"]),
  ref: z
    .string()
    .regex(/^[a-z0-9]{8}$/i)
    .transform((v) => v.toLowerCase()),
  landing: text(100),
  attribution: z
    .object({
      gclid: text(500),
      gbraid: text(500),
      wbraid: text(500),
      fbclid: text(500),
      utm_source: text(200),
      utm_medium: text(200),
      utm_campaign: text(200),
      utm_content: text(200),
      utm_term: text(200),
      gads_campaignid: text(40),
      gads_adgroupid: text(40),
      gads_matchtype: text(20),
      landing_url: text(2000),
      referrer: text(2000),
    })
    .partial()
    .optional(),
  lead: z
    .object({ name: text(120), company: text(120), activity: text(200), phone: text(30), email: text(160), need: text(1000) })
    .partial()
    .optional(),
  consent: z.object({ dataProcessing: z.boolean().optional(), ads: z.enum(["granted", "denied"]).optional() }).optional(),
  website: z.unknown().optional(), // campo trampa: una persona no lo ve ni lo llena
});

export type LandingPayload = z.infer<typeof landingPayloadSchema>;

/** Teléfono en solo dígitos (formato de WhatsApp), o null si no parece un número. */
export function phoneDigits(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/** "landing.proshop.lat" o una URL completa → origen ("https://landing.proshop.lat"). null si no es válido. */
export function normalizeOrigin(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !local) return null;
    if (!local && !url.hostname.includes(".")) return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}
