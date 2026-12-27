import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/server/db/client";
import { iso } from "@/server/integrations/http";
import { orgNow } from "./context";

/** Anuncio de Meta que trajo a un cliente. Lista blanca: el identificador del clic y el resto del aviso crudo no se publican. */
export type Anuncio = {
  anuncioId: string | null;
  anuncio: string | null;
  conjuntoId: string | null;
  conjunto: string | null;
  campaniaId: string | null;
  campania: string | null;
  tipo: string | null;
  titulo: string | null;
  texto: string | null;
  url: string | null;
  fecha: string | null;
};

/** Lo que hace falta de cada conversación para saber de qué anuncio vino. */
export const conversationAdSelect = {
  adReferral: true,
  adReferralAt: true,
  adReferralData: true,
  metaAttributionTouches: {
    orderBy: { capturedAt: "asc" },
    select: {
      sourceId: true, sourceType: true, sourceUrl: true, referralJson: true, capturedAt: true,
      campaignId: true, campaignName: true, adsetId: true, adsetName: true, adId: true, adName: true,
    },
  },
} satisfies Prisma.ConversationSelect;

type ConversationAds = Prisma.ConversationGetPayload<{ select: typeof conversationAdSelect }>;

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);

/** Aviso tal como lo mandó Meta: es JSON libre, así que solo se leen claves conocidas y de tipo texto. */
function fromReferral(json: unknown, at: Date | null): Anuncio {
  const r = json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  return {
    // En una publicación (sourceType "post") el identificador no es de un anuncio.
    anuncioId: r.sourceType === "post" ? null : text(r.sourceId),
    anuncio: text(r.adName),
    conjuntoId: text(r.adsetId),
    conjunto: text(r.adsetName),
    campaniaId: text(r.campaignId),
    campania: text(r.campaignName),
    tipo: text(r.sourceType),
    titulo: text(r.headline),
    texto: text(r.body),
    url: text(r.sourceUrl),
    fecha: iso(at),
  };
}

const hasDetail = (ad: Anuncio) => Boolean(ad.anuncioId || ad.url || ad.titulo || ad.anuncio);
const keyOf = (ad: Anuncio) => ad.anuncioId ?? ad.url ?? ad.titulo ?? ad.anuncio;

/**
 * Anuncios distintos que trajeron al cliente, del más antiguo al más nuevo. Cada anuncio sale una
 * sola vez aunque haya vuelto a tocarlo, para poder sumar sin contar dos veces. Junta el historial de
 * atribución con el dato guardado en el chat, que es lo único que tienen los chats más viejos.
 */
export function anunciosDe(conversations: ConversationAds[]): Anuncio[] {
  const found: Anuncio[] = [];
  for (const c of conversations) {
    if (c.adReferral) found.push(fromReferral(c.adReferralData, c.adReferralAt));
    for (const t of c.metaAttributionTouches) {
      const raw = fromReferral(t.referralJson, t.capturedAt);
      const sourceType = t.sourceType ?? raw.tipo;
      found.push({
        ...raw,
        anuncioId: t.adId ?? (sourceType === "post" ? null : t.sourceId) ?? raw.anuncioId,
        anuncio: t.adName ?? raw.anuncio,
        conjuntoId: t.adsetId ?? raw.conjuntoId,
        conjunto: t.adsetName ?? raw.conjunto,
        campaniaId: t.campaignId ?? raw.campaniaId,
        campania: t.campaignName ?? raw.campania,
        tipo: sourceType,
        url: t.sourceUrl ?? raw.url,
      });
    }
  }

  const unique = new Map<string, Anuncio>();
  for (const ad of found.filter(hasDetail).sort((a, b) => (a.fecha ?? "").localeCompare(b.fecha ?? ""))) {
    const key = keyOf(ad)!;
    const seen = unique.get(key);
    if (!seen) {
      unique.set(key, ad);
      continue;
    }
    // El mismo anuncio, visto otra vez: completa lo que faltaba y conserva la primera fecha.
    for (const field of Object.keys(ad) as (keyof Anuncio)[]) seen[field] ??= ad[field];
  }
  return [...unique.values()];
}

/** Completa los nombres que Meta no devolvió al llegar el mensaje con el catálogo de anuncios ya sincronizado. */
async function completarNombres(ads: Anuncio[]): Promise<void> {
  const pending = ads.filter((ad) => ad.anuncioId && (!ad.anuncio || !ad.conjunto || !ad.campania));
  if (!pending.length) return;
  const organizationId = orgNow();
  const select = { kind: true, externalId: true, name: true, campaignId: true, adsetId: true } as const;

  const rows = await prisma.metaAdAsset.findMany({
    where: { organizationId, kind: "ad", externalId: { in: [...new Set(pending.map((ad) => ad.anuncioId!))] } }, select,
  });
  const adById = new Map(rows.map((row) => [row.externalId, row]));
  for (const ad of pending) {
    const row = adById.get(ad.anuncioId!);
    ad.anuncio ??= row?.name ?? null;
    ad.conjuntoId ??= row?.adsetId ?? null;
    ad.campaniaId ??= row?.campaignId ?? null;
  }

  const parentIds = [...new Set(pending.flatMap((ad) => [ad.conjuntoId, ad.campaniaId]).filter((id) => id !== null))];
  if (!parentIds.length) return;
  const parents = await prisma.metaAdAsset.findMany({
    where: { organizationId, kind: { in: ["adset", "campaign"] }, externalId: { in: parentIds } }, select,
  });
  const nameOf = new Map(parents.map((row) => [`${row.kind}:${row.externalId}`, row.name]));
  for (const ad of pending) {
    ad.conjunto ??= nameOf.get(`adset:${ad.conjuntoId}`) ?? null;
    ad.campania ??= nameOf.get(`campaign:${ad.campaniaId}`) ?? null;
  }
}

/** Origen publicitario de cada grupo de conversaciones (un chat, o todos los de un cliente), en el mismo orden. */
export async function origenPublicitario(groups: ConversationAds[][]): Promise<{ vinoDeAnuncio: boolean; anuncios: Anuncio[] }[]> {
  const origins = groups.map((conversations) => {
    const anuncios = anunciosDe(conversations);
    return { vinoDeAnuncio: anuncios.length > 0 || conversations.some((c) => c.adReferral), anuncios };
  });
  await completarNombres(origins.flatMap((origin) => origin.anuncios));
  return origins;
}
