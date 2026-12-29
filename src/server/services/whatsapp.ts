import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { firstUrl } from "@/lib/urls";
import { recipientField, senderIdentifier } from "@/lib/whatsapp-recipient";

// Meta jubila versiones ~2 años después de su salida (v19/v20 ya
// expiraron a mediados de 2026) — hay que subir esto de vez en cuando.
export const GRAPH_API_VERSION = "v23.0";

// ─── Verificación de firma (Meta firma el body crudo con el App Secret) ────

// `appSecret` lo resuelve el caller (getPlatformSettings(), con fallback a
// WHATSAPP_APP_SECRET) — esta función no toca process.env directamente para
// poder configurarse desde /admin/settings sin redesplegar.
export function isValidWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  appSecret: string | null,
): boolean {
  if (!appSecret) {
    // En producción esto es un error de configuración, no un modo válido:
    // sin secret, cualquiera podría mandar webhooks falsos haciéndose pasar
    // por Meta. Solo se permite en desarrollo, para probar sin credenciales.
    if (process.env.NODE_ENV === "production") {
      console.error(
        "[whatsapp] WHATSAPP_APP_SECRET no está configurada en producción — rechazando el webhook.",
      );
      return false;
    }
    return true;
  }

  if (!signatureHeader) return false;

  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  const provided = signatureHeader.replace("sha256=", "");

  const expectedBuf = Buffer.from(expected, "hex");
  const providedBuf = Buffer.from(provided, "hex");
  if (expectedBuf.length !== providedBuf.length) return false;

  return timingSafeEqual(expectedBuf, providedBuf);
}

// ─── Parseo del payload entrante ────────────────────────────────

const mediaObjectSchema = z.object({
  id: z.string(),
  mime_type: z.string().optional(),
  filename: z.string().optional(),
  caption: z.string().optional(),
  // Solo lo manda Meta en el objeto "audio": true si es una nota de voz
  // (PTT), ausente/false si es un archivo de audio subido.
  voice: z.boolean().optional(),
});

const inboundSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          field: z.string().optional(),
          value: z.object({
            metadata: z.object({
              phone_number_id: z.string(),
            }),
            // Meta manda el nombre del perfil de WhatsApp junto con cada
            // mensaje entrante — es la fuente más confiable del nombre del
            // cliente (el webhook de contactos de coexistence casi nunca llega).
            contacts: z
              .array(
                z.object({
                  // Con nombre de usuario de WhatsApp puede faltar el teléfono (wa_id) y llegar
                  // solo el BSUID (user_id).
                  wa_id: z.string().optional(),
                  user_id: z.string().optional(),
                  profile: z.object({ name: z.string().optional(), username: z.string().optional() }).optional(),
                }),
              )
              .optional(),
            messages: z
              .array(
                z.object({
                  from: z.string().optional(),
                  from_user_id: z.string().optional(),
                  id: z.string(),
                  timestamp: z.string(),
                  type: z.string(),
                  // Presente cuando este mensaje responde citando a otro --
                  // "id" es el externalId (wa message id) del citado.
                  context: z.object({ id: z.string() }).optional(),
                  text: z.object({ body: z.string() }).optional(),
                  image: mediaObjectSchema.optional(),
                  video: mediaObjectSchema.optional(),
                  audio: mediaObjectSchema.optional(),
                  document: mediaObjectSchema.optional(),
                  // Presente solo cuando type === "reaction" -- no crea un
                  // mensaje nuevo, actualiza uno ya existente (ver
                  // parseIncomingReactions más abajo).
                  reaction: z
                    .object({
                      message_id: z.string(),
                      emoji: z.string().optional(),
                    })
                    .optional(),
                  location: z
                    .object({
                      latitude: z.number(),
                      longitude: z.number(),
                      name: z.string().optional(),
                      address: z.string().optional(),
                    })
                    .optional(),
                  // Presente solo si el mensaje vino de un anuncio "Click to
                  // WhatsApp" o del botón de WhatsApp de una página de
                  // Facebook (requiere atribución activada en el WABA).
                  // headline/body/media son del anuncio real -- antes se
                  // descartaban y solo quedaba el booleano "vino de un
                  // anuncio", sin poder ver de cuál.
                  referral: z
                    .object({
                      source_type: z.string().optional(),
                      source_id: z.string().optional(),
                      headline: z.string().optional(),
                      body: z.string().optional(),
                      media_type: z.string().optional(),
                      image_url: z.string().optional(),
                      video_url: z.string().optional(),
                      thumbnail_url: z.string().optional(),
                      ctwa_clid: z.string().optional(),
                      source_url: z.string().optional(),
                    })
                    .optional(),
                  // Presente solo cuando el cliente toca una opción de una
                  // lista o un botón que nosotros mandamos -- el "id" es
                  // justo el que le pusimos a esa fila al enviarla, así que
                  // vuelve sin ambigüedad (a diferencia de interpretar texto
                  // libre con IA).
                  interactive: z
                    .object({
                      type: z.string(),
                      list_reply: z.object({ id: z.string(), title: z.string() }).optional(),
                      button_reply: z.object({ id: z.string(), title: z.string() }).optional(),
                    })
                    .optional(),
                }),
              )
              .optional(),
            statuses: z
              .array(
                z.object({
                  id: z.string(),
                  status: z.string(), // "sent" | "delivered" | "read" | "failed"
                  timestamp: z.string(),
                  errors: z
                    .array(
                      z.object({
                        code: z.number().optional(),
                        title: z.string().optional(),
                        error_data: z.object({ details: z.string().optional() }).optional(),
                      }),
                    )
                    .optional(),
                }),
              )
              .optional(),
          }),
        }),
      ),
    }),
  ),
});

export type InboundMediaType = "image" | "video" | "audio" | "document";

/**
 * El anuncio real del que vino el lead — null si no vino de ninguno.
 * adName/campaignName/adsetName no vienen en el webhook (Meta ahí solo
 * manda `sourceId`) -- se completan aparte, resolviendo contra la
 * Marketing API, ver services/meta-ads.ts.
 */
export interface AdReferralInfo {
  sourceId: string | null;
  sourceType: string | null;
  headline: string | null;
  body: string | null;
  mediaUrl: string | null;
  ctwaClid: string | null;
  sourceUrl: string | null;
  adName?: string | null;
  campaignName?: string | null;
  adsetName?: string | null;
}

export interface ParsedInboundMessage {
  phoneNumberId: string;
  from: string;
  customerName: string | null;
  messageId: string;
  text: string | null;
  media: {
    type: InboundMediaType;
    mediaId: string;
    mimeType?: string;
    fileName?: string;
    isVoiceNote?: boolean;
  } | null;
  // Ubicación compartida por el cliente — no tiene archivo que descargar (a
  // diferencia de `media`), es solo coordenadas + nombre/dirección opcional.
  location: {
    latitude: number;
    longitude: number;
    name: string | null;
    address: string | null;
  } | null;
  // true si el mensaje trajo un objeto "referral" — vino de un anuncio
  // Click-to-WhatsApp o del botón de WhatsApp de una página de Facebook.
  fromAd: boolean;
  /** Detalle del anuncio (mismo dato que `fromAd`, pero con lo que se pueda mostrar). */
  adReferral: AdReferralInfo | null;
  // externalId (wa message id) del mensaje que este cita, si responde a uno
  // puntual -- null si no es una respuesta.
  replyToExternalId: string | null;
  /** Si el cliente tocó una opción de una lista o un botón que mandamos -- null si este mensaje no es eso. */
  interactiveReply: { id: string; title: string } | null;
}

// Google Maps abre bien un link "?q=lat,lng" sin necesitar ninguna API key.
export function googleMapsUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}

const MEDIA_TYPES: InboundMediaType[] = ["image", "video", "audio", "document"];

// Meta manda varios tipos de evento por el mismo webhook, distinguidos por
// `field` dentro de cada change: "messages" (normal), "smb_message_echoes"
// (coexistence: alguien respondió desde la app del celular), "history"
// (coexistence: import inicial de conversaciones viejas) y
// "smb_app_state_sync" (coexistence: contactos del negocio). Cada
// parseXxx() de abajo filtra por su propio `field` e ignora el resto.
function isFieldMatch(field: unknown, expected: string): boolean {
  // Si el evento no trae `field` (algunos payloads de prueba lo omiten),
  // se asume "messages" por compatibilidad — es el caso histórico/normal.
  if (field === undefined) return expected === "messages";
  return field === expected;
}

export function parseInboundPayload(payload: unknown): ParsedInboundMessage[] {
  const parsed = inboundSchema.safeParse(payload);
  if (!parsed.success) return [];

  const results: ParsedInboundMessage[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (!isFieldMatch(change.field, "messages")) continue;
      const { phone_number_id } = change.value.metadata;

      const namesByWaId = new Map<string, string>();
      for (const contact of change.value.contacts ?? []) {
        const label = contact.profile?.name || contact.profile?.username;
        if (!label) continue;
        if (contact.wa_id) namesByWaId.set(contact.wa_id, label);
        if (contact.user_id) namesByWaId.set(contact.user_id, label);
      }

      for (const rawMessage of change.value.messages ?? []) {
        const from = senderIdentifier(rawMessage);
        if (!from) continue;
        const message = { ...rawMessage, from };
        const customerName = namesByWaId.get(from) ?? (rawMessage.from_user_id ? namesByWaId.get(rawMessage.from_user_id) : undefined) ?? null;
        const fromAd = Boolean(message.referral);
        const adReferral: AdReferralInfo | null = message.referral
          ? {
              sourceId: message.referral.source_id ?? null,
              sourceType: message.referral.source_type ?? null,
              headline: message.referral.headline ?? null,
              body: message.referral.body ?? null,
              mediaUrl:
                message.referral.image_url ??
                message.referral.video_url ??
                message.referral.thumbnail_url ??
                null,
              ctwaClid: message.referral.ctwa_clid ?? null,
              sourceUrl: message.referral.source_url ?? null,
            }
          : null;

        const replyToExternalId = message.context?.id ?? null;

        if (message.type === "text" && message.text?.body) {
          results.push({
            phoneNumberId: phone_number_id,
            from: message.from,
            customerName,
            messageId: message.id,
            text: message.text.body,
            media: null,
            location: null,
            fromAd,
            adReferral,
            replyToExternalId,
            interactiveReply: null,
          });
          continue;
        }

        if (message.type === "location" && message.location) {
          results.push({
            phoneNumberId: phone_number_id,
            from: message.from,
            customerName,
            messageId: message.id,
            text: null,
            media: null,
            location: {
              latitude: message.location.latitude,
              longitude: message.location.longitude,
              name: message.location.name ?? null,
              address: message.location.address ?? null,
            },
            fromAd,
            adReferral,
            replyToExternalId,
            interactiveReply: null,
          });
          continue;
        }

        if (message.type === "interactive" && message.interactive) {
          const reply = message.interactive.list_reply ?? message.interactive.button_reply;
          if (reply) {
            results.push({
              phoneNumberId: phone_number_id,
              from: message.from,
              customerName,
              messageId: message.id,
              // Se guarda igual como si el cliente hubiera escrito el título
              // -- así el mensaje se ve normal en la bandeja aunque haya
              // sido un toque, no texto tipeado.
              text: reply.title,
              media: null,
              location: null,
              fromAd,
              adReferral,
              replyToExternalId,
              interactiveReply: { id: reply.id, title: reply.title },
            });
          }
          continue;
        }

        const mediaType = MEDIA_TYPES.find((t) => t === message.type);
        if (mediaType) {
          const mediaObj = message[mediaType];
          if (mediaObj) {
            results.push({
              phoneNumberId: phone_number_id,
              from: message.from,
              customerName,
              messageId: message.id,
              text: mediaObj.caption ?? null,
              media: {
                type: mediaType,
                mediaId: mediaObj.id,
                mimeType: mediaObj.mime_type,
                fileName: mediaObj.filename,
                isVoiceNote: mediaType === "audio" ? Boolean(mediaObj.voice) : undefined,
              },
              location: null,
              fromAd,
              adReferral,
              replyToExternalId,
              interactiveReply: null,
            });
            continue;
          }
        }

        // Tipo que no manejamos como mensaje real (típicamente "unsupported"
        // -- Meta documenta que el primer mensaje tras tocar un anuncio
        // Click-to-WhatsApp en un número con Coexistence a veces llega así,
        // sin contenido legible, en vez del "text" normal). Log temporal
        // para confirmar en vivo qué está pasando en este número.
        if (message.type !== "text" && message.type !== "location") {
          console.log(
            `[webhook] Mensaje tipo "${message.type}" sin manejar de ${message.from}` +
              (fromAd ? " -- TRAÍA referral de anuncio" : " -- sin referral"),
          );
        }

        // Aunque no haya contenido que mostrar, si trajo el dato del
        // anuncio no hay que perderlo -- se manda igual, sin texto/media/
        // ubicación, para que handleIncomingMessage registre la atribución
        // en la Conversation sin crear un mensaje vacío en la bandeja.
        if (fromAd) {
          results.push({
            phoneNumberId: phone_number_id,
            from: message.from,
            customerName,
            messageId: message.id,
            text: null,
            media: null,
            location: null,
            fromAd,
            adReferral,
            replyToExternalId,
            interactiveReply: null,
          });
        }
      }
    }
  }
  return results;
}

// Traduce los códigos de error más comunes de la Cloud API a algo que el
// vendedor entienda sin ir a buscar la documentación.
function describeMessageError(code: number | undefined, fallback: string | undefined): string {
  switch (code) {
    case 131047:
      return "Pasaron más de 24h desde que el cliente escribió — hace falta una plantilla aprobada.";
    case 131026:
      return "El cliente no tiene WhatsApp activo o bloqueó el número.";
    case 131053:
      return "Formato de imagen no soportado (por ejemplo WebP fuera de stickers).";
    case 131031:
      return "La cuenta de WhatsApp está restringida por Meta.";
    case 470:
      return "Fuera de la ventana de 24h para mensajes normales.";
    default:
      return fallback || "No se pudo entregar el mensaje.";
  }
}

export interface ParsedStatusUpdate {
  messageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  errorDetail: string | null;
}

// Confirmaciones de entrega/lectura de los mensajes que mandamos nosotros
// (los "check azul") — vienen en el mismo campo "messages" del webhook,
// mezcladas con los mensajes entrantes, distinguidas por venir en `statuses`
// en vez de `messages`.
export function parseStatusUpdates(payload: unknown): ParsedStatusUpdate[] {
  const parsed = inboundSchema.safeParse(payload);
  if (!parsed.success) return [];

  const results: ParsedStatusUpdate[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (!isFieldMatch(change.field, "messages")) continue;
      for (const status of change.value.statuses ?? []) {
        if (["sent", "delivered", "read", "failed"].includes(status.status)) {
          const err = status.errors?.[0];
          results.push({
            messageId: status.id,
            status: status.status as ParsedStatusUpdate["status"],
            errorDetail: err ? describeMessageError(err.code, err.error_data?.details ?? err.title) : null,
          });
        }
      }
    }
  }
  return results;
}

export interface ParsedReaction {
  // externalId (wa message id) del mensaje al que reaccionaron.
  targetExternalId: string;
  // Emoji vacío = el cliente sacó la reacción que había puesto antes.
  emoji: string;
}

// Reacciones con emoji del cliente sobre un mensaje ya existente -- llegan
// como `type: "reaction"` dentro del mismo campo "messages" del webhook,
// mezcladas con los mensajes de texto/media normales. A diferencia de esos,
// una reacción nunca crea un Message nuevo: actualiza uno que ya existe (ver
// handleIncomingReaction en conversation.ts).
export function parseIncomingReactions(payload: unknown): ParsedReaction[] {
  const parsed = inboundSchema.safeParse(payload);
  if (!parsed.success) return [];

  const results: ParsedReaction[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (!isFieldMatch(change.field, "messages")) continue;
      for (const message of change.value.messages ?? []) {
        if (message.type === "reaction" && message.reaction) {
          results.push({
            targetExternalId: message.reaction.message_id,
            emoji: message.reaction.emoji ?? "",
          });
        }
      }
    }
  }
  return results;
}

// ─── Coexistence: cambios de estado de la cuenta (account_update) ──────

// Se dispara cuando: se completa un registro de Coexistence
// (PARTNER_ADDED), el cliente cambia de dispositivo o vuelve a registrar
// su WhatsApp Business App (ACCOUNT_OFFBOARDED, restaura sola en minutos:
// ver doc de Meta "reconnect-offboarded-coexistence-clients"), termina de
// reconectarse (ACCOUNT_RECONNECTED), o desconecta la plataforma a mano
// desde el celular (PARTNER_REMOVED, con disconnection_info).
const accountUpdateSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      id: z.string(), // WABA_ID
      changes: z.array(
        z.object({
          field: z.string().optional(),
          value: z.object({
            phone_number: z.string().optional(),
            event: z.string(),
            disconnection_info: z
              .object({
                reason: z.string().optional(),
                initiated_by: z.string().optional(),
              })
              .optional(),
          }),
        }),
      ),
    }),
  ),
});

export interface ParsedAccountUpdate {
  wabaId: string;
  phoneNumber: string | null;
  event: string;
  disconnectionReason: string | null;
  disconnectionInitiatedBy: string | null;
}

export function parseAccountUpdate(payload: unknown): ParsedAccountUpdate[] {
  const parsed = accountUpdateSchema.safeParse(payload);
  if (!parsed.success) return [];

  const results: ParsedAccountUpdate[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (!isFieldMatch(change.field, "account_update")) continue;
      results.push({
        wabaId: entry.id,
        phoneNumber: change.value.phone_number ?? null,
        event: change.value.event,
        disconnectionReason: change.value.disconnection_info?.reason ?? null,
        disconnectionInitiatedBy: change.value.disconnection_info?.initiated_by ?? null,
      });
    }
  }
  return results;
}

// ─── Coexistence: ecos de mensajes mandados desde la app del celular ────

const echoSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          field: z.string().optional(),
          value: z.object({
            metadata: z.object({ phone_number_id: z.string() }),
            message_echoes: z
              .array(
                z.object({
                  from: z.string().optional(),
                  to: z.string().optional(),
                  // Cliente con nombre de usuario: puede venir solo el BSUID.
                  to_user_id: z.string().optional(),
                  id: z.string(),
                  timestamp: z.string(),
                  type: z.string(),
                  text: z.object({ body: z.string() }).optional(),
                  image: mediaObjectSchema.optional(),
                  video: mediaObjectSchema.optional(),
                  audio: mediaObjectSchema.optional(),
                  document: mediaObjectSchema.optional(),
                }),
              )
              .optional(),
          }),
        }),
      ),
    }),
  ),
});

export interface ParsedEcho {
  phoneNumberId: string;
  to: string; // número del cliente
  messageId: string;
  /** Segundos Unix en que el mensaje se mandó desde el celular (según Meta). */
  timestamp: string;
  text: string | null;
  media: {
    type: InboundMediaType;
    mediaId: string;
    mimeType?: string;
    fileName?: string;
  } | null;
}

export function parseMessageEchoes(payload: unknown): ParsedEcho[] {
  const parsed = echoSchema.safeParse(payload);
  if (!parsed.success) return [];

  const results: ParsedEcho[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (!isFieldMatch(change.field, "smb_message_echoes")) continue;
      const { phone_number_id } = change.value.metadata;
      for (const rawEcho of change.value.message_echoes ?? []) {
        const to = rawEcho.to?.trim() || rawEcho.to_user_id?.trim();
        if (!to) {
          console.warn(`[webhook] eco ${rawEcho.id} descartado: no trae destinatario (to / to_user_id)`);
          continue;
        }
        const echo = { ...rawEcho, to };
        if (echo.type === "text" && echo.text?.body) {
          results.push({
            phoneNumberId: phone_number_id,
            to: echo.to,
            messageId: echo.id,
            timestamp: echo.timestamp,
            text: echo.text.body,
            media: null,
          });
          continue;
        }
        const mediaType = MEDIA_TYPES.find((t) => t === echo.type);
        if (mediaType) {
          const mediaObj = echo[mediaType];
          if (mediaObj) {
            results.push({
              phoneNumberId: phone_number_id,
              to: echo.to,
              messageId: echo.id,
              timestamp: echo.timestamp,
              text: mediaObj.caption ?? null,
              media: {
                type: mediaType,
                mediaId: mediaObj.id,
                mimeType: mediaObj.mime_type,
                fileName: mediaObj.filename,
              },
            });
            continue;
          }
        }
        // Sin esto un eco de un tipo que no guardamos (sticker, ubicación, contacto, plantilla...) se
        // perdía sin dejar rastro y el chat parecía desactualizado.
        console.warn(`[webhook] eco ${echo.id} descartado: tipo "${echo.type}" no soportado`);
      }
    }
  }
  return results;
}

// ─── Coexistence: import de historial previo a conectar ────────────────

const historySchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          field: z.string().optional(),
          value: z.object({
            metadata: z.object({
              phone_number_id: z.string(),
              display_phone_number: z.string().optional(),
            }),
            history: z
              .array(
                z.object({
                  metadata: z
                    .object({
                      phase: z.string().optional(),
                      chunk_order: z.union([z.string(), z.number()]).optional(),
                      progress: z.union([z.string(), z.number()]).optional(),
                    })
                    .optional(),
                  threads: z
                    .array(
                      z.object({
                        id: z.string(), // número del cliente
                        messages: z.array(
                          z.object({
                            from: z.string(),
                            to: z.string().optional(),
                            id: z.string(),
                            timestamp: z.string(),
                            type: z.string(),
                            text: z.object({ body: z.string() }).optional(),
                          }),
                        ),
                      }),
                    )
                    .optional(),
                  // Si el negocio no compartió su historial desde la app de
                  // WhatsApp Business, este chunk no trae "threads" -- trae
                  // esto en su lugar (código 2593109 documentado por Meta).
                  errors: z
                    .array(
                      z.object({
                        code: z.number().optional(),
                        title: z.string().optional(),
                      }),
                    )
                    .optional(),
                }),
              )
              .optional(),
          }),
        }),
      ),
    }),
  ),
});

export interface ParsedHistoryMessage {
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  customerPhone: string;
  messageId: string;
  timestamp: string;
  text: string | null;
  fromBusiness: boolean; // true = lo mandó el negocio (STAFF histórico), false = lo mandó el cliente
}

export interface ParsedHistoryBatch {
  messages: ParsedHistoryMessage[];
  isComplete: boolean; // metadata.phase === "complete" (Meta manda el historial en chunks)
  /**
   * phone_number_id del chunk "complete" — se guarda aparte de `messages`
   * porque ese último chunk (el que de verdad marca el fin de la
   * importación) puede llegar sin ningún thread/mensaje adentro, solo como
   * aviso de "ya terminé". Si `isComplete` dependiera de que `messages` no
   * esté vacío, ese caso dejaría el estado pegado en "Importando..." para
   * siempre.
   */
  completedPhoneNumberId: string | null;
  /**
   * phone_number_id de un chunk que llegó como error en vez de contenido —
   * el más común es 2593109 ("History sync is turned off by the business
   * from the WhatsApp Business App"), pero se marca igual ante cualquier
   * error acá: sea cual sea el motivo, no va a llegar historial para esta
   * conexión y hay que avisarlo en vez de dejarlo pegado en "Importando...".
   */
  declinedPhoneNumberId: string | null;
}

export function parseHistoryPayload(payload: unknown): ParsedHistoryBatch {
  const parsed = historySchema.safeParse(payload);
  if (!parsed.success) {
    return { messages: [], isComplete: false, completedPhoneNumberId: null, declinedPhoneNumberId: null };
  }

  const messages: ParsedHistoryMessage[] = [];
  let isComplete = false;
  let completedPhoneNumberId: string | null = null;
  let declinedPhoneNumberId: string | null = null;

  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (!isFieldMatch(change.field, "history")) continue;
      const { phone_number_id, display_phone_number } = change.value.metadata;

      for (const chunk of change.value.history ?? []) {
        if (chunk.errors && chunk.errors.length > 0) {
          declinedPhoneNumberId = phone_number_id;
          continue;
        }

        if (chunk.metadata?.phase === "complete") {
          isComplete = true;
          completedPhoneNumberId = phone_number_id;
        }

        for (const thread of chunk.threads ?? []) {
          for (const message of thread.messages) {
            if (message.type !== "text" || !message.text?.body) continue;
            messages.push({
              phoneNumberId: phone_number_id,
              displayPhoneNumber: display_phone_number ?? null,
              customerPhone: thread.id,
              messageId: message.id,
              timestamp: message.timestamp,
              text: message.text.body,
              fromBusiness: display_phone_number ? message.from === display_phone_number : false,
            });
          }
        }
      }
    }
  }

  return { messages, isComplete, completedPhoneNumberId, declinedPhoneNumberId };
}

// ─── Coexistence: sincronización de contactos del negocio ───────────────

const contactSyncSchema = z.object({
  object: z.string(),
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          field: z.string().optional(),
          value: z.object({
            metadata: z.object({ phone_number_id: z.string() }),
            state_sync: z
              .array(
                z.object({
                  type: z.string(),
                  action: z.string().optional(),
                  contact: z
                    .object({
                      full_name: z.string().optional(),
                      first_name: z.string().optional(),
                      phone_number: z.string().optional(),
                    })
                    .optional(),
                }),
              )
              .optional(),
          }),
        }),
      ),
    }),
  ),
});

export interface ParsedContactSync {
  phoneNumberId: string;
  contactPhone: string;
  name: string | null;
}

export function parseContactSync(payload: unknown): ParsedContactSync[] {
  const parsed = contactSyncSchema.safeParse(payload);
  if (!parsed.success) return [];

  const results: ParsedContactSync[] = [];
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      if (!isFieldMatch(change.field, "smb_app_state_sync")) continue;
      const { phone_number_id } = change.value.metadata;
      for (const item of change.value.state_sync ?? []) {
        if (item.type !== "contact" || !item.contact?.phone_number) continue;
        results.push({
          phoneNumberId: phone_number_id,
          contactPhone: item.contact.phone_number,
          name: item.contact.full_name ?? item.contact.first_name ?? null,
        });
      }
    }
  }
  return results;
}

// ─── Envío de mensajes ──────────────────────────────────────────

interface SendMessageResponse {
  contacts?: { wa_id?: string }[];
  messages?: { id: string }[];
}

export interface InteractiveListRow {
  /** Va y viene tal cual -- cuando el cliente elige, Meta lo manda de vuelta en el webhook sin ambigüedad. */
  id: string;
  title: string; // límite de Meta: 24 caracteres
  description?: string; // límite de Meta: 72 caracteres
}

/**
 * Lista nativa de WhatsApp (botón que abre una hoja con opciones) -- a
 * diferencia de un mensaje de texto con "A) ... B) ..." donde el cliente
 * escribe y el bot tiene que interpretar qué quiso decir, acá el cliente
 * toca una opción y Meta manda de vuelta el `id` exacto, sin ambigüedad.
 * Tope de Meta: 10 filas en total entre todas las secciones.
 */
export async function sendInteractiveListMessage(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  bodyText: string;
  buttonText: string; // límite de Meta: 20 caracteres
  sectionTitle: string; // límite de Meta: 24 caracteres
  rows: InteractiveListRow[];
}): Promise<{ messageId: string | null }> {
  const { phoneNumberId, accessToken, to, bodyText, buttonText, sectionTitle, rows } = params;

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        ...recipientField(to),
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: bodyText },
          action: {
            button: buttonText,
            sections: [{ title: sectionTitle, rows }],
          },
        },
      }),
    },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`WhatsApp send failed (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as SendMessageResponse;
  return { messageId: data.messages?.[0]?.id ?? null };
}

export async function sendTextMessage(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  body: string;
  // externalId (wa message id) del mensaje que se está respondiendo, si
  // corresponde -- Meta lo muestra como una cita en el chat del cliente.
  replyToExternalId?: string;
}): Promise<{ messageId: string | null }> {
  const { phoneNumberId, accessToken, to, body, replyToExternalId } = params;

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        ...recipientField(to),
        type: "text",
        // preview_url: si el texto tiene un link, el cliente ve una
        // tarjetita con el preview en su propio WhatsApp -- gratis, Meta ya
        // lo genera solo del otro lado.
        text: { body, preview_url: firstUrl(body) !== null },
        ...(replyToExternalId ? { context: { message_id: replyToExternalId } } : {}),
      }),
    },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`WhatsApp send failed (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as SendMessageResponse;
  return { messageId: data.messages?.[0]?.id ?? null };
}

/**
 * Reaccionar con un emoji a un mensaje del cliente. Un emoji vacío ("") le
 * saca la reacción que hubiera puesto antes -- así lo define la propia API
 * de Meta, no es una convención nuestra.
 */
export async function sendReactionMessage(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  messageExternalId: string;
  emoji: string;
}): Promise<{ messageId: string | null }> {
  const { phoneNumberId, accessToken, to, messageExternalId, emoji } = params;

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        ...recipientField(to),
        type: "reaction",
        reaction: { message_id: messageExternalId, emoji },
      }),
    },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`WhatsApp send failed (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as SendMessageResponse;
  return { messageId: data.messages?.[0]?.id ?? null };
}

export async function sendLocationMessage(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}): Promise<{ messageId: string | null }> {
  const { phoneNumberId, accessToken, to, latitude, longitude, name, address } = params;

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        ...recipientField(to),
        type: "location",
        location: { latitude, longitude, name, address },
      }),
    },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`WhatsApp send failed (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as SendMessageResponse;
  return { messageId: data.messages?.[0]?.id ?? null };
}

// ─── Media: descarga de lo entrante, subida/envío de lo saliente ──

// Sin timeout, un fetch colgado (red del servidor, CDN de Meta lento, etc.)
// se queda esperando para siempre — el mensaje nunca se guarda ni se loguea
// el error, y Meta reintenta el mismo webhook una y otra vez sin que avancemos.
const MEDIA_FETCH_TIMEOUT_MS = 15_000;

export async function getMediaUrl(params: {
  mediaId: string;
  accessToken: string;
}): Promise<{ url: string; mimeType: string }> {
  const { mediaId, accessToken } = params;
  const res = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${mediaId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(MEDIA_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`No se pudo resolver el media (${res.status})`);
  const data = (await res.json()) as { url: string; mime_type: string };
  return { url: data.url, mimeType: data.mime_type };
}

export async function downloadMedia(params: {
  url: string;
  accessToken: string;
}): Promise<Buffer> {
  const res = await fetch(params.url, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
    signal: AbortSignal.timeout(MEDIA_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`No se pudo descargar el media (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

export async function uploadMedia(params: {
  phoneNumberId: string;
  accessToken: string;
  file: Buffer;
  mimeType: string;
  fileName: string;
}): Promise<string> {
  const { phoneNumberId, accessToken, file, mimeType, fileName } = params;

  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("file", new Blob([new Uint8Array(file)], { type: mimeType }), fileName);

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/media`,
    { method: "POST", headers: { Authorization: `Bearer ${accessToken}` }, body: form },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo subir el media (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as { id: string };
  return data.id;
}

export type OutboundMediaType = "image" | "video" | "audio" | "document";

export async function sendMediaMessage(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  type: OutboundMediaType;
  mediaId: string;
  caption?: string;
  fileName?: string;
}): Promise<{ messageId: string | null }> {
  const { phoneNumberId, accessToken, to, type, mediaId, caption, fileName } = params;

  const mediaPayload: Record<string, unknown> = { id: mediaId };
  if (caption && (type === "image" || type === "video" || type === "document")) {
    mediaPayload.caption = caption;
  }
  if (fileName && type === "document") {
    mediaPayload.filename = fileName;
  }

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        ...recipientField(to),
        type,
        [type]: mediaPayload,
      }),
    },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`WhatsApp send media failed (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as SendMessageResponse;
  return { messageId: data.messages?.[0]?.id ?? null };
}

// ─── Verificación de conexión ───────────────────────────────────

export async function verifyPhoneNumber(params: {
  phoneNumberId: string;
  accessToken: string;
}): Promise<{ verifiedName: string; displayNumber: string }> {
  const { phoneNumberId, accessToken } = params;

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}?fields=verified_name,display_phone_number`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo verificar el número (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as { verified_name?: string; display_phone_number?: string };
  return {
    verifiedName: data.verified_name ?? "Sin nombre verificado",
    displayNumber: data.display_phone_number ?? "",
  };
}

/**
 * Lista los números de teléfono de una WABA -- hace falta cuando el evento
 * de finalización de Coexistence no trae `phone_number_id` (ver
 * embedded-signup-button.tsx), a diferencia del signup normal que sí lo
 * manda directo en el postMessage.
 */
export async function getWabaPhoneNumbers(params: {
  wabaId: string;
  accessToken: string;
}): Promise<{ id: string; displayPhoneNumber: string }[]> {
  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${params.wabaId}/phone_numbers?fields=id,display_phone_number`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudieron listar los números de la WABA (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as { data?: { id: string; display_phone_number?: string }[] };
  return (data.data ?? []).map((n) => ({ id: n.id, displayPhoneNumber: n.display_phone_number ?? "" }));
}

/**
 * Le pide a Meta que arranque la sincronización de contactos o de
 * historial de una conexión de Coexistence -- sin este llamado, Meta NUNCA
 * manda los webhooks `smb_app_state_sync`/`history`, sin importar que la
 * app esté bien suscrita a esos campos. Solo se puede pedir UNA VEZ por
 * conexión (si hace falta de nuevo, el cliente tiene que desconectar y
 * volver a completar el Embedded Signup) y dentro de las primeras 24h
 * después de conectar.
 */
export async function initiateSmbAppDataSync(params: {
  phoneNumberId: string;
  accessToken: string;
  syncType: "smb_app_state_sync" | "history";
}): Promise<void> {
  const res = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${params.phoneNumberId}/smb_app_data`, {
    method: "POST",
    headers: { Authorization: `Bearer ${params.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", sync_type: params.syncType }),
  });

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo iniciar la sincronización "${params.syncType}" (${res.status}): ${errorBody}`);
  }
}

// ─── Embedded Signup (Coexistence) ──────────────────────────────

// Intercambia el "code" que devuelve FB.login() (válido solo 30 segundos)
// por un access token utilizable contra la Graph API. Requiere que la app
// de Meta tenga configurado el Embedded Signup con Coexistence habilitado.
export async function exchangeEmbeddedSignupCode(params: {
  code: string;
  appId: string;
  appSecret: string;
  // Con tokens de usuario el código sale del SDK de JavaScript y Meta exige
  // redirect_uri vacío al canjearlo (error 36008 si no se manda).
  redirectUri?: string;
}): Promise<{ accessToken: string; expiresIn: number | null }> {
  const url = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/oauth/access_token`);
  url.searchParams.set("client_id", params.appId);
  url.searchParams.set("client_secret", params.appSecret);
  url.searchParams.set("code", params.code);
  if (params.redirectUri !== undefined) url.searchParams.set("redirect_uri", params.redirectUri);

  const res = await fetch(url.toString());
  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo intercambiar el código del Embedded Signup (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number };
  return { accessToken: data.access_token, expiresIn: data.expires_in ?? null };
}

// Suscribe esta app a los webhooks de la WABA — sin esto, Meta no manda
// ni mensajes ni los eventos de coexistence (history, echoes, contactos).
export async function subscribeAppToWaba(params: {
  wabaId: string;
  accessToken: string;
}): Promise<void> {
  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${params.wabaId}/subscribed_apps`,
    { method: "POST", headers: { Authorization: `Bearer ${params.accessToken}` } },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo suscribir la app a la WABA (${res.status}): ${errorBody}`);
  }
}

/**
 * Le pide a Meta que deje de mandarle a esta app los avisos (webhooks) de la cuenta de WhatsApp Business -- se usa al
 * desconectar un número desde el CRM. Para un número de Coexistence NO corta el enlace del celular con la plataforma
 * (eso solo se hace en la app de WhatsApp Business: Ajustes > Cuenta > Plataforma empresarial > Desconectar). Es un
 * intento: quien lo llama no debe fallar si Meta lo rechaza.
 */
export async function unsubscribeAppFromWaba(params: { wabaId: string; accessToken: string }): Promise<void> {
  const res = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${params.wabaId}/subscribed_apps`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${params.accessToken}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`No se pudo cancelar la suscripción de la app a la WABA (${res.status}): ${await res.text()}`);
  }
}

/** El motivo de un PARTNER_REMOVED en palabras de una persona (reason e initiated_by vienen de disconnection_info). */
export function describeDisconnection(reason: string | null, initiatedBy: string | null): string {
  const base =
    initiatedBy === "USER"
      ? "Se desconectó desde la app de WhatsApp Business del celular"
      : initiatedBy === "SYSTEM"
        ? "Meta desconectó el número"
        : "El número se desconectó de la plataforma";
  switch (reason) {
    case "PRIMARY_INACTIVITY":
      return `${base}: el celular principal estuvo inactivo demasiado tiempo (unos 14 días).`;
    case "COMPANION_INACTIVITY":
      return `${base}: un dispositivo vinculado estuvo inactivo demasiado tiempo (unos 30 días).`;
    case "BUSINESS_DOWNGRADE":
      return `${base}: la cuenta pasó a un plan de WhatsApp Business que no permite la API.`;
    default:
      return `${base}.`;
  }
}

// ─── Perfil de negocio (foto, descripción, dirección, etc.) ─────
//
// Es el perfil que ve el cliente al abrir el chat — distinto del catálogo
// interno de la app. Meta expone hasta 2 sitios web y una categoría fija
// (vertical) por WABA.

const BUSINESS_PROFILE_FIELDS =
  "about,address,description,email,profile_picture_url,websites,vertical";

export interface BusinessProfile {
  about: string;
  address: string;
  description: string;
  email: string;
  profilePictureUrl: string | null;
  websites: string[];
  vertical: string;
}

export async function getBusinessProfile(params: {
  phoneNumberId: string;
  accessToken: string;
}): Promise<BusinessProfile> {
  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${params.phoneNumberId}/whatsapp_business_profile?fields=${BUSINESS_PROFILE_FIELDS}`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo leer el perfil de negocio (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as { data?: Record<string, unknown>[] };
  const profile = data.data?.[0] ?? {};

  return {
    about: (profile.about as string) ?? "",
    address: (profile.address as string) ?? "",
    description: (profile.description as string) ?? "",
    email: (profile.email as string) ?? "",
    profilePictureUrl: (profile.profile_picture_url as string) ?? null,
    websites: (profile.websites as string[]) ?? [],
    vertical: (profile.vertical as string) ?? "UNDEFINED",
  };
}

export async function updateBusinessProfile(params: {
  phoneNumberId: string;
  accessToken: string;
  data: Partial<{
    about: string;
    address: string;
    description: string;
    email: string;
    websites: string[];
    vertical: string;
    profilePictureHandle: string;
  }>;
}): Promise<void> {
  const body: Record<string, unknown> = { messaging_product: "whatsapp" };
  if (params.data.about !== undefined) body.about = params.data.about;
  if (params.data.address !== undefined) body.address = params.data.address;
  if (params.data.description !== undefined) body.description = params.data.description;
  if (params.data.email !== undefined) body.email = params.data.email;
  if (params.data.websites !== undefined) body.websites = params.data.websites;
  if (params.data.vertical !== undefined) body.vertical = params.data.vertical;
  if (params.data.profilePictureHandle !== undefined) {
    body.profile_picture_handle = params.data.profilePictureHandle;
  }

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${params.phoneNumberId}/whatsapp_business_profile`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo actualizar el perfil de negocio (${res.status}): ${errorBody}`);
  }
}

// La foto de perfil no se sube por /media (eso es para adjuntos de
// mensajes): usa la Resumable Upload API de Meta, en dos pasos — abrir una
// sesión de subida contra la App (no el número) y mandar el archivo a esa
// sesión para obtener el handle que luego se manda en profile_picture_handle.
export async function uploadBusinessProfilePhoto(params: {
  appId: string;
  accessToken: string;
  file: Buffer;
  mimeType: string;
}): Promise<string> {
  const startUrl = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/${params.appId}/uploads`);
  startUrl.searchParams.set("file_length", String(params.file.length));
  startUrl.searchParams.set("file_type", params.mimeType);
  startUrl.searchParams.set("access_token", params.accessToken);

  const startRes = await fetch(startUrl.toString(), { method: "POST" });
  if (!startRes.ok) {
    const errorBody = await startRes.text();
    throw new Error(`No se pudo iniciar la subida de la foto (${startRes.status}): ${errorBody}`);
  }
  const { id: uploadSessionId } = (await startRes.json()) as { id: string };

  const uploadRes = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${uploadSessionId}`, {
    method: "POST",
    headers: {
      Authorization: `OAuth ${params.accessToken}`,
      file_offset: "0",
    },
    body: new Uint8Array(params.file),
  });
  if (!uploadRes.ok) {
    const errorBody = await uploadRes.text();
    throw new Error(`No se pudo subir la foto (${uploadRes.status}): ${errorBody}`);
  }
  const { h } = (await uploadRes.json()) as { h: string };
  return h;
}

// ─── Plantillas de mensaje (para responder fuera de la ventana de 24h) ────
//
// WhatsApp solo deja mandar texto libre dentro de las 24h desde el último
// mensaje del cliente (error 131047 "Re-engagement message" si no). Pasado
// ese plazo, la única forma de escribirle primero es con una plantilla ya
// aprobada por Meta — de ahí estas funciones: crear una plantilla nueva
// (queda "PENDING" hasta que Meta la revisa, normalmente en minutos u
// horas), listar las que ya están aprobadas, y mandarlas.

export interface MessageTemplateComponent {
  type: string; // HEADER | BODY | FOOTER | BUTTONS
  format?: string; // TEXT | IMAGE | VIDEO | DOCUMENT (solo en HEADER)
  text?: string;
  buttons?: { type: string; text: string }[];
}

export interface MessageTemplate {
  id: string;
  name: string;
  status: string; // APPROVED | PENDING | REJECTED | ...
  category: string;
  language: string;
  components: MessageTemplateComponent[];
  rejected_reason?: string; // NONE | ABUSIVE_CONTENT | INVALID_FORMAT | TAG_CONTENT_MISMATCH | ...
}

export type TemplateCategory = "MARKETING" | "UTILITY" | "AUTHENTICATION";

export async function createMessageTemplate(params: {
  wabaId: string;
  accessToken: string;
  name: string; // solo minúsculas, números y guion bajo — lo exige Meta
  category: TemplateCategory;
  languageCode: string; // código BCP-47, ej. "es", "es_MX", "en_US"
  bodyText: string; // puede llevar variables {{1}}, {{2}}...
  bodyExample?: string[]; // valores de ejemplo para cada {{n}} — obligatorio si hay variables, si no Meta rechaza automáticamente
}): Promise<{ id: string; status: string; category: string }> {
  const bodyComponent: Record<string, unknown> = { type: "BODY", text: params.bodyText };
  if (params.bodyExample && params.bodyExample.length > 0) {
    bodyComponent.example = { body_text: [params.bodyExample] };
  }

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${params.wabaId}/message_templates`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: params.name,
        category: params.category,
        language: params.languageCode,
        components: [bodyComponent],
      }),
    },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo crear la plantilla (${res.status}): ${errorBody}`);
  }

  return (await res.json()) as { id: string; status: string; category: string };
}

export async function deleteMessageTemplate(params: {
  wabaId: string;
  accessToken: string;
  name: string;
}): Promise<void> {
  const url = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/${params.wabaId}/message_templates`);
  url.searchParams.set("name", params.name);

  const res = await fetch(url.toString(), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo borrar la plantilla (${res.status}): ${errorBody}`);
  }
}

export async function listMessageTemplates(params: {
  wabaId: string;
  accessToken: string;
}): Promise<MessageTemplate[]> {
  const url = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/${params.wabaId}/message_templates`);
  url.searchParams.set("fields", "name,status,category,language,components,rejected_reason");
  url.searchParams.set("limit", "100");

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudieron leer las plantillas (${res.status}): ${errorBody}`);
  }
  const data = (await res.json()) as { data: MessageTemplate[] };
  return data.data;
}

export async function sendTemplateMessage(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  templateName: string;
  languageCode: string;
  // Solo variables {{1}}, {{2}}... del componente BODY — es lo único que
  // este panel deja rellenar; encabezado/botones se mandan tal cual están
  // en la plantilla aprobada.
  bodyParams: string[];
}): Promise<{ messageId: string | null; waId?: string }> {
  const { phoneNumberId, accessToken, to, templateName, languageCode, bodyParams } = params;

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        ...recipientField(to),
        type: "template",
        template: {
          name: templateName,
          language: { code: languageCode },
          components: bodyParams.length
            ? [
                {
                  type: "body",
                  parameters: bodyParams.map((text) => ({ type: "text", text })),
                },
              ]
            : undefined,
        },
      }),
    },
  );

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`No se pudo enviar la plantilla (${res.status}): ${errorBody}`);
  }

  const data = (await res.json()) as SendMessageResponse;
  return { messageId: data.messages?.[0]?.id ?? null, waId: data.contacts?.[0]?.wa_id };
}
