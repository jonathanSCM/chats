"use server";

import { z } from "zod";
import { prisma } from "@/server/db/client";
import { requireSession } from "@/server/auth/guards";
import { decrypt } from "@/lib/crypto";
import {
  sendTextMessage,
  sendMediaMessage,
  sendTemplateMessage,
  sendLocationMessage,
  sendReactionMessage,
  sendInteractiveListMessage,
  googleMapsUrl,
  uploadMedia,
  type OutboundMediaType,
  type InteractiveListRow,
} from "@/server/services/whatsapp";
import { saveMediaFile } from "@/lib/media-storage";
import { isWhatsAppAudioType, transcodeToOpus } from "@/lib/audio-transcode";
import { convertWebpToPng } from "@/lib/image-convert";
import { maybeActivateFreeEntryPoint } from "@/server/services/conversation";
import { getAvailableDays } from "@/server/services/availability";
import { sendDayList } from "@/server/services/ai/qualification-bot";
import { startChat } from "@/server/services/open-chat";
import { enqueue } from "@/server/jobs";
import { firstUrl } from "@/lib/urls";

const messageSchema = z.object({ content: z.string().min(1).max(4000) });

const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  name: z.string().max(200).optional(),
  address: z.string().max(300).optional(),
});

async function getOwnedConversation(conversationId: string) {
  const session = await requireSession();
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { bot: { include: { whatsappConnection: true } } },
  });
  if (!conversation || conversation.bot.organizationId !== session.user.organizationId) {
    return null;
  }

  const isAdmin = session.user.role === "OWNER" || session.user.role === "SUPERADMIN";
  if (!isAdmin) {
    const hasBotAccess = await prisma.botMember.findUnique({
      where: { botId_userId: { botId: conversation.botId, userId: session.user.id } },
    });
    if (!hasBotAccess) return null;
  }

  return conversation;
}

export async function sendInboxMessageAction(
  conversationId: string,
  content: string,
  replyToId?: string,
): Promise<{ error: string | null }> {
  const parsed = messageSchema.safeParse({ content });
  if (!parsed.success) {
    return { error: "Mensaje inválido" };
  }

  const conversation = await getOwnedConversation(conversationId);
  if (!conversation) return { error: "Conversación no encontrada" };
  if (conversation.blocked) {
    return { error: "Esta conversación está bloqueada. Desbloquéala para poder responder." };
  }

  const connection = conversation.bot.whatsappConnection;
  if (!connection?.verified) {
    return { error: "WhatsApp no está conectado." };
  }

  // Solo se cita en WhatsApp si el mensaje elegido es de esta misma
  // conversación y ya tiene externalId -- si no, se manda sin cita en vez
  // de fallar.
  let validReplyToId: string | null = null;
  let replyToExternalId: string | undefined;
  if (replyToId) {
    const target = await prisma.message.findUnique({
      where: { id: replyToId },
      select: { conversationId: true, externalId: true },
    });
    if (target?.conversationId === conversationId) {
      validReplyToId = replyToId;
      replyToExternalId = target.externalId ?? undefined;
    }
  }

  let messageId: string | null;
  try {
    ({ messageId } = await sendTextMessage({
      phoneNumberId: connection.phoneNumberId,
      accessToken: decrypt(connection.accessToken),
      to: conversation.customerPhone,
      body: parsed.data.content,
      replyToExternalId,
    }));
  } catch (error) {
    console.error(error);
    return { error: "No se pudo enviar el mensaje por WhatsApp." };
  }

  const session = await requireSession();

  const [created] = await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId,
        role: "STAFF",
        content: parsed.data.content,
        sentById: session.user.id,
        externalId: messageId,
        replyToId: validReplyToId,
      },
    }),
    prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date(), botPaused: true },
    }),
    // Auto-asignación: si nadie la tenía, el primero que responde se queda con ella.
    prisma.conversation.updateMany({
      where: { id: conversationId, assignedToId: null },
      data: { assignedToId: session.user.id, assignedAt: new Date(), autoAssigned: false },
    }),
  ]);
  await maybeActivateFreeEntryPoint(conversationId);

  if (firstUrl(parsed.data.content)) {
    await enqueue({
      type: "fetch_link_preview",
      uniqueKey: `fetch_link_preview:${created.id}`,
      payload: { messageId: created.id },
    });
  }

  return { error: null };
}

const reactionSchema = z.object({ emoji: z.string().max(8) });

/** Emoji vacío saca la reacción que hubiera puesto un vendedor antes. */
export async function sendInboxReactionAction(
  conversationId: string,
  messageId: string,
  emoji: string,
): Promise<{ error: string | null }> {
  const parsed = reactionSchema.safeParse({ emoji });
  if (!parsed.success) return { error: "Emoji inválido" };

  const conversation = await getOwnedConversation(conversationId);
  if (!conversation) return { error: "Conversación no encontrada" };

  const connection = conversation.bot.whatsappConnection;
  if (!connection?.verified) return { error: "WhatsApp no está conectado." };

  const target = await prisma.message.findUnique({
    where: { id: messageId },
    select: { conversationId: true, externalId: true },
  });
  if (target?.conversationId !== conversationId || !target.externalId) {
    return { error: "Mensaje no encontrado" };
  }

  try {
    await sendReactionMessage({
      phoneNumberId: connection.phoneNumberId,
      accessToken: decrypt(connection.accessToken),
      to: conversation.customerPhone,
      messageExternalId: target.externalId,
      emoji: parsed.data.emoji,
    });
  } catch (error) {
    console.error(error);
    return { error: "No se pudo mandar la reacción." };
  }

  await prisma.message.update({
    where: { id: messageId },
    data: { staffReaction: parsed.data.emoji || null },
  });

  return { error: null };
}

export async function sendInboxLocationAction(
  conversationId: string,
  location: { latitude: number; longitude: number; name?: string; address?: string },
): Promise<{ error: string | null }> {
  const parsed = locationSchema.safeParse(location);
  if (!parsed.success) {
    return { error: "Ubicación inválida" };
  }

  const conversation = await getOwnedConversation(conversationId);
  if (!conversation) return { error: "Conversación no encontrada" };
  if (conversation.blocked) {
    return { error: "Esta conversación está bloqueada. Desbloquéala para poder responder." };
  }

  const connection = conversation.bot.whatsappConnection;
  if (!connection?.verified) {
    return { error: "WhatsApp no está conectado." };
  }

  const { latitude, longitude, name, address } = parsed.data;

  let messageId: string | null;
  try {
    ({ messageId } = await sendLocationMessage({
      phoneNumberId: connection.phoneNumberId,
      accessToken: decrypt(connection.accessToken),
      to: conversation.customerPhone,
      latitude,
      longitude,
      name,
      address,
    }));
  } catch (error) {
    console.error(error);
    return { error: "No se pudo enviar la ubicación por WhatsApp." };
  }

  const session = await requireSession();
  const content = [name, address].filter(Boolean).join(", ") || "Ubicación compartida";

  await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId,
        role: "STAFF",
        content,
        mediaType: "LOCATION",
        mediaUrl: googleMapsUrl(latitude, longitude),
        sentById: session.user.id,
        externalId: messageId,
      },
    }),
    prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date(), botPaused: true },
    }),
    prisma.conversation.updateMany({
      where: { id: conversationId, assignedToId: null },
      data: { assignedToId: session.user.id, assignedAt: new Date(), autoAssigned: false },
    }),
  ]);
  await maybeActivateFreeEntryPoint(conversationId);

  return { error: null };
}

const MEDIA_TYPE_MAP = {
  image: "IMAGE",
  video: "VIDEO",
  audio: "AUDIO",
  document: "DOCUMENT",
} as const;

function outboundTypeForMime(mimeType: string): OutboundMediaType {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "audio";
  return "document";
}

// Límites de tamaño de Meta por tipo de media (WhatsApp Cloud API).
const MAX_SIZE_BY_TYPE: Record<OutboundMediaType, number> = {
  image: 5 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  document: 100 * 1024 * 1024,
};

export async function sendInboxAttachmentAction(
  conversationId: string,
  formData: FormData,
): Promise<{ error: string | null }> {
  const conversation = await getOwnedConversation(conversationId);
  if (!conversation) return { error: "Conversación no encontrada" };
  if (conversation.blocked) {
    return { error: "Esta conversación está bloqueada. Desbloquéala para poder responder." };
  }

  const connection = conversation.bot.whatsappConnection;
  if (!connection?.verified) {
    return { error: "WhatsApp no está conectado." };
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return { error: "Archivo inválido" };
  }

  const caption = (formData.get("caption") as string | null) ?? "";
  let buffer = Buffer.from(await file.arrayBuffer());
  let mimeType = file.type || "application/octet-stream";
  let fileName = file.name;
  const outboundType = outboundTypeForMime(mimeType);

  const maxSize = MAX_SIZE_BY_TYPE[outboundType];
  if (file.size > maxSize) {
    return { error: `El archivo supera el límite de ${Math.round(maxSize / 1024 / 1024)}MB de WhatsApp para este tipo.` };
  }

  // Chrome graba las notas de voz en audio/webm, que WhatsApp rechaza.
  // Se convierte a ogg/opus antes de subirla.
  if (outboundType === "audio" && !isWhatsAppAudioType(mimeType)) {
    try {
      buffer = await transcodeToOpus(buffer);
      mimeType = "audio/ogg";
      fileName = fileName.replace(/\.[^.]+$/, "") + ".ogg";
    } catch (error) {
      console.error("[inbox] No se pudo convertir el audio:", error);
      return { error: "No se pudo procesar el audio. Intenta de nuevo." };
    }
  }

  // WhatsApp rechaza WebP como imagen normal (solo lo acepta para
  // stickers, por otro flujo) — se convierte a PNG antes de subirla.
  if (outboundType === "image" && mimeType.split(";")[0].trim().toLowerCase() === "image/webp") {
    try {
      buffer = await convertWebpToPng(buffer);
      mimeType = "image/png";
      fileName = fileName.replace(/\.[^.]+$/, "") + ".png";
    } catch (error) {
      console.error("[inbox] No se pudo convertir la imagen WebP:", error);
      return { error: "No se pudo procesar esta imagen. Intenta con otro formato (JPG o PNG)." };
    }
  }

  const accessToken = decrypt(connection.accessToken);

  let mediaId: string;
  let messageId: string | null;
  try {
    mediaId = await uploadMedia({
      phoneNumberId: connection.phoneNumberId,
      accessToken,
      file: buffer,
      mimeType,
      fileName,
    });

    ({ messageId } = await sendMediaMessage({
      phoneNumberId: connection.phoneNumberId,
      accessToken,
      to: conversation.customerPhone,
      type: outboundType,
      mediaId,
      caption: caption || undefined,
      fileName,
    }));
  } catch (error) {
    console.error(error);
    return { error: "No se pudo enviar el archivo por WhatsApp." };
  }

  const localUrl = await saveMediaFile(buffer, mimeType);
  const session = await requireSession();

  await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId,
        role: "STAFF",
        content: caption,
        mediaUrl: localUrl,
        mediaType: MEDIA_TYPE_MAP[outboundType],
        // Lo saliente ya se subió aquí mismo: no pasa por la cola.
        mediaStatus: "READY",
        mimeType,
        fileName,
        sentById: session.user.id,
        externalId: messageId,
      },
    }),
    prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date(), botPaused: true },
    }),
    prisma.conversation.updateMany({
      where: { id: conversationId, assignedToId: null },
      data: { assignedToId: session.user.id, assignedAt: new Date(), autoAssigned: false },
    }),
  ]);
  await maybeActivateFreeEntryPoint(conversationId);

  return { error: null };
}

const templateSchema = z.object({
  templateName: z.string().min(1),
  languageCode: z.string().min(1),
  bodyParams: z.array(z.string().max(1000)).max(10),
  // El texto ya armado (placeholders {{1}}, {{2}}... reemplazados), para
  // guardarlo tal cual en el historial — así se lee igual que cualquier
  // otro mensaje, sin tener que volver a pedirle la plantilla a Meta.
  renderedContent: z.string().min(1).max(4000),
});

/** Primer mensaje a un cliente que todavía no tiene chat ("Ir al chat" desde Seguimiento). */
export async function startChatAction(input: {
  contactId: string;
  botId: string;
  template: z.infer<typeof templateSchema>;
}): Promise<{ error: string | null }> {
  const parsed = z.object({ contactId: z.string().min(1), botId: z.string().min(1), template: templateSchema }).safeParse(input);
  if (!parsed.success) return { error: "Datos de la plantilla inválidos" };
  const { user } = await requireSession();
  if (!user.organizationId) return { error: "No perteneces a ninguna organización" };
  const isAdmin = user.role === "OWNER" || user.role === "SUPERADMIN";
  const { error } = await startChat({ organizationId: user.organizationId, userId: user.id, isAdmin }, parsed.data);
  return { error };
}

/**
 * Manda una plantilla aprobada por Meta — el único tipo de mensaje que se
 * puede iniciar fuera de la ventana de 24h desde el último mensaje del
 * cliente (ver services/whatsapp.ts).
 */
export async function sendTemplateMessageAction(
  conversationId: string,
  input: { templateName: string; languageCode: string; bodyParams: string[]; renderedContent: string },
): Promise<{ error: string | null }> {
  const parsed = templateSchema.safeParse(input);
  if (!parsed.success) return { error: "Datos de la plantilla inválidos" };

  const conversation = await getOwnedConversation(conversationId);
  if (!conversation) return { error: "Conversación no encontrada" };
  if (conversation.blocked) {
    return { error: "Esta conversación está bloqueada. Desbloquéala para poder responder." };
  }

  const connection = conversation.bot.whatsappConnection;
  if (!connection?.verified) {
    return { error: "WhatsApp no está conectado." };
  }

  let messageId: string | null;
  try {
    ({ messageId } = await sendTemplateMessage({
      phoneNumberId: connection.phoneNumberId,
      accessToken: decrypt(connection.accessToken),
      to: conversation.customerPhone,
      templateName: parsed.data.templateName,
      languageCode: parsed.data.languageCode,
      bodyParams: parsed.data.bodyParams,
    }));
  } catch (error) {
    console.error(error);
    return { error: "No se pudo enviar la plantilla por WhatsApp." };
  }

  const session = await requireSession();

  await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId,
        role: "STAFF",
        content: parsed.data.renderedContent,
        sentById: session.user.id,
        externalId: messageId,
      },
    }),
    prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date(), botPaused: true },
    }),
    prisma.conversation.updateMany({
      where: { id: conversationId, assignedToId: null },
      data: { assignedToId: session.user.id, assignedAt: new Date(), autoAssigned: false },
    }),
  ]);
  await maybeActivateFreeEntryPoint(conversationId);

  return { error: null };
}

/**
 * Botón de prueba, escondido en el panel -- primer paso del flujo de
 * agendar: manda los días con hueco real (getAvailableDays) como lista
 * nativa de WhatsApp. Cuando el cliente elige un día, handleIncomingMessage
 * / handleTestBookingReply (conversation.ts) detecta la respuesta por el
 * id ("testday:...") y manda una segunda lista con los horarios de ESE
 * día -- todavía no crea una reunión real al final, solo confirma en el
 * chat, a propósito, mientras se prueba el flujo antes de engancharlo al
 * bot de calificación de verdad (ver plan "Listas de WhatsApp para agendar").
 */
export async function sendTestAvailabilityListAction(conversationId: string): Promise<{ error: string | null }> {
  const conversation = await getOwnedConversation(conversationId);
  if (!conversation) return { error: "Conversación no encontrada" };

  const connection = conversation.bot.whatsappConnection;
  if (!connection?.verified) {
    return { error: "WhatsApp no está conectado." };
  }

  // Primer paso del flujo de dos listas (día -> hora, ver
  // handleTestBookingReply en conversation.ts): se ofrecen días con hueco,
  // no horarios sueltos -- así no se repite el mismo día ocho veces.
  const days = await getAvailableDays(conversation.bot.organizationId, 8);
  if (days.length === 0) {
    return { error: "No hay días libres para ofrecer (revisá el horario habilitado en Organización)." };
  }

  const rows: InteractiveListRow[] = days.map((day) => ({
    id: `testday:${day.dateKey}`,
    title: day.label.slice(0, 24),
  }));

  let messageId: string | null;
  try {
    ({ messageId } = await sendInteractiveListMessage({
      phoneNumberId: connection.phoneNumberId,
      accessToken: decrypt(connection.accessToken),
      to: conversation.customerPhone,
      bodyText: "🧪 Prueba: ¿qué día te viene mejor para la reunión?",
      buttonText: "Ver días",
      sectionTitle: "Días disponibles",
      rows,
    }));
  } catch (error) {
    console.error(error);
    return { error: "No se pudo enviar la lista por WhatsApp." };
  }

  const session = await requireSession();
  await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId,
        role: "STAFF",
        content: `🧪 [Prueba] Lista de días enviada: ${days.map((d) => d.label).join(" · ")}`,
        sentById: session.user.id,
        externalId: messageId,
      },
    }),
    prisma.conversation.update({
      where: { id: conversationId },
      data: { lastMessageAt: new Date() },
    }),
  ]);

  return { error: null };
}

/**
 * Igual que sendDayList() del bot (server/services/ai/qualification-bot.ts),
 * pero disparado a mano por un vendedor en vez de por la IA -- manda la
 * lista real (prefijo `day:`, sin "prueba" en ningún lado). El resto del
 * flujo (elegir día -> elegir hora -> agendar) ya está manejado por
 * handleIncomingMessage() en conversation.ts, que rutea por prefijo sin
 * importar quién mandó la lista original.
 */
export async function sendScheduleOfferAction(conversationId: string): Promise<{ error: string | null }> {
  const conversation = await getOwnedConversation(conversationId);
  if (!conversation) return { error: "Conversación no encontrada" };

  const connection = conversation.bot.whatsappConnection;
  if (!connection?.verified) {
    return { error: "WhatsApp no está conectado." };
  }

  await sendDayList(conversationId);
  return { error: null };
}
