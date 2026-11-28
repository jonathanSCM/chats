import { prisma } from "@/server/db/client";
import { rateLimit } from "@/lib/rate-limit";
import { landingPayloadSchema } from "@/lib/landing-payload";
import { ingestLandingLead } from "@/server/services/landing-leads";

/**
 * Entrada pública de las landings (ver docs/LANDING-integracion-crm.md). Sin sesión: se autoriza con la clave del
 * sitio más el dominio de origen, con límite de envíos. Solo permite escribir leads; no devuelve datos.
 */
export const dynamic = "force-dynamic";

const MAX_BODY = 10_000;

function cors(origin: string | null): Record<string, string> {
  return {
    ...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
    "Cache-Control": "no-store",
  };
}

export function OPTIONS(request: Request) {
  return new Response(null, { status: 204, headers: cors(request.headers.get("origin")) });
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const reply = (status: number, error?: string, extra: Record<string, string> = {}) =>
    Response.json(error ? { error } : { ok: true }, { status, headers: { ...cors(origin), ...extra } });

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
  const byIp = rateLimit(`landing:ip:${ip}`, { limit: 30, windowMs: 60_000 });
  if (!byIp.allowed) return reply(429, "Demasiados envíos.", { "Retry-After": String(byIp.retryAfterSec) });

  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY * 4) return reply(400, "Cuerpo demasiado grande.");
  const raw = await request.text();
  if (raw.length > MAX_BODY) return reply(400, "Cuerpo demasiado grande.");

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return reply(400, "JSON inválido.");
  }
  const parsed = landingPayloadSchema.safeParse(json);
  if (!parsed.success) return reply(400, "Datos inválidos.");

  const site = await prisma.landingSite.findUnique({
    where: { siteKey: parsed.data.siteKey },
    select: {
      id: true,
      organizationId: true,
      active: true,
      allowedOrigins: true,
      organization: { select: { landingsEnabled: true } },
    },
  });
  if (!site?.active || !site.organization.landingsEnabled || !origin || !site.allowedOrigins.includes(origin.toLowerCase())) {
    return reply(403, "Clave o dominio no autorizado.");
  }

  const bySite = rateLimit(`landing:site:${site.id}`, { limit: 300, windowMs: 60_000 });
  if (!bySite.allowed) return reply(429, "Demasiados envíos.", { "Retry-After": String(bySite.retryAfterSec) });

  // Un robot llenó el campo trampa: se responde igual para no darle pistas, sin guardar.
  if (parsed.data.website) return reply(202);

  await ingestLandingLead(site, parsed.data);
  return reply(202);
}
