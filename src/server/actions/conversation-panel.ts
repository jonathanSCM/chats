"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db/client";
import { requireSession } from "@/server/auth/guards";
import { audit } from "@/server/services/audit";
import { deleteMediaFile } from "@/lib/media-storage";
import { decrypt } from "@/lib/crypto";
import { resolveAdInsights, type AdInsights } from "@/server/services/meta-ads";
import type { ActionState } from "./types";

/**
 * Un vendedor solo opera sobre lo suyo o lo que no tiene dueño; el admin
 * sobre todo. Misma regla que la bandeja, en un solo lugar.
 */
async function requireConversationAccess(conversationId: string) {
  const session = await requireSession();
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { bot: { select: { organizationId: true } } },
  });

  if (!conversation || conversation.bot.organizationId !== session.user.organizationId) {
    return null;
  }

  const isAdmin = session.user.role === "OWNER" || session.user.role === "SUPERADMIN";
  const isMine = !conversation.assignedToId || conversation.assignedToId === session.user.id;
  if (!isAdmin && !isMine) return null;

  // Además de ser suya (o libre), la cuenta de WhatsApp a la que pertenece
  // debe estar entre las que el vendedor tiene asignadas (BotMember).
  if (!isAdmin) {
    const hasBotAccess = await prisma.botMember.findUnique({
      where: { botId_userId: { botId: conversation.botId, userId: session.user.id } },
    });
    if (!hasBotAccess) return null;
  }

  return { session, conversation, organizationId: conversation.bot.organizationId };
}

const noteSchema = z.object({ body: z.string().min(1, "La nota está vacía").max(5000) });

export async function addConversationNoteAction(
  conversationId: string,
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  const parsed = noteSchema.safeParse({ body: formData.get("body") });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  await prisma.conversationNote.create({
    data: {
      conversationId,
      userId: access.session.user.id,
      body: parsed.data.body,
    },
  });

  return { error: null, message: "Nota guardada." };
}

export async function deleteConversationNoteAction(noteId: string): Promise<ActionState> {
  const session = await requireSession();

  const note = await prisma.conversationNote.findUnique({
    where: { id: noteId },
    include: { conversation: { include: { bot: { select: { organizationId: true } } } } },
  });
  if (!note || note.conversation.bot.organizationId !== session.user.organizationId) {
    return { error: "Nota no encontrada" };
  }

  const isAdmin = session.user.role === "OWNER" || session.user.role === "SUPERADMIN";
  if (note.userId !== session.user.id && !isAdmin) {
    return { error: "Solo puedes borrar tus propias notas" };
  }

  await prisma.conversationNote.delete({ where: { id: noteId } });
  return { error: null };
}

const statusSchema = z.enum(["OPEN", "ON_HOLD", "CLOSED"]);

export async function setConversationStatusAction(
  conversationId: string,
  status: "OPEN" | "ON_HOLD" | "CLOSED",
): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  const parsed = statusSchema.safeParse(status);
  if (!parsed.success) return { error: "Estado inválido" };

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { status: parsed.data },
  });

  await audit({
    entityType: "Conversation",
    entityId: conversationId,
    action: "status_change",
    userId: access.session.user.id,
    organizationId: access.organizationId,
    before: { status: access.conversation.status },
    after: { status: parsed.data },
  });

  return { error: null };
}

const FREE_ENTRY_POINT_MS = 72 * 60 * 60 * 1000;

/**
 * Marca a mano una conversación como venida de un anuncio y activa de una
 * las 72h de gracia — para chats que llegaron por un anuncio real pero que
 * el sistema no pudo detectar solo (conversaciones de antes de que se
 * armara esta detección, o el mensaje puntual no trajo el "referral" de
 * Meta). A diferencia de la detección automática, acá no hace falta
 * esperar una respuesta: marcar ya activa la ventana desde ahora.
 */
export async function markConversationFromAdAction(conversationId: string): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  const now = new Date();
  await prisma.conversation.update({
    where: { id: conversationId },
    data: {
      adReferral: true,
      adReferralAt: now,
      freeEntryPointUntil: new Date(now.getTime() + FREE_ENTRY_POINT_MS),
    },
  });

  return { error: null, message: "Marcado como venido de un anuncio — 72h de gracia activas." };
}

/**
 * Rendimiento real del anuncio que originó esta conversación (inversión,
 * impresiones, alcance, clics, CTR, CPC, CPM vía Marketing API Insights) --
 * a pedido, no se trae solo al abrir el chat, porque cuenta contra el
 * límite de llamadas de Meta y no hace falta en la mayoría de los casos.
 */
export async function getAdInsightsAction(
  conversationId: string,
): Promise<ActionState & { insights?: AdInsights }> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: {
      adReferralData: true,
      bot: {
        select: {
          whatsappConnection: { select: { accessToken: true } },
          // El token de Meta Ads (el de la conexión de anuncios, con ads_read) es el que lee el rendimiento;
          // el de WhatsApp no tiene ese permiso.
          organization: { select: { metaAdsAccessToken: true } },
        },
      },
    },
  });
  const sourceId = (conversation?.adReferralData as { sourceId?: string | null } | null)?.sourceId;
  const adsToken = conversation?.bot.organization.metaAdsAccessToken;
  const whatsappToken = conversation?.bot.whatsappConnection?.accessToken;
  const accessToken = adsToken ?? whatsappToken;
  if (!sourceId || !accessToken) {
    return { error: "Esta conversación no tiene un anuncio de Meta asociado." };
  }

  const insights = await resolveAdInsights(sourceId, decrypt(accessToken));
  if (!insights) {
    return {
      error:
        "No se pudo traer el rendimiento desde Meta — puede que el token no tenga ads_read, o que el anuncio todavía no tenga actividad registrada.",
    };
  }

  return { error: null, insights };
}

/**
 * Bloquear impide seguir mandándole mensajes desde el panel (cliente
 * abusivo, spam, etc.) sin borrar nada del historial.
 */
export async function setConversationBlockedAction(
  conversationId: string,
  blocked: boolean,
): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { blocked },
  });

  await audit({
    entityType: "Conversation",
    entityId: conversationId,
    action: blocked ? "block" : "unblock",
    userId: access.session.user.id,
    organizationId: access.organizationId,
    before: { blocked: access.conversation.blocked },
    after: { blocked },
  });

  return { error: null };
}

/**
 * Silenciar solo apaga sonido/notificación push de esta conversación — a
 * diferencia de bloquear, los mensajes se siguen recibiendo y mostrando
 * normal (ver notifyNewMessage en services/push.ts y el polling del inbox).
 */
export async function setConversationMutedAction(
  conversationId: string,
  muted: boolean,
): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { muted },
  });

  return { error: null };
}

/**
 * Pausa el bot en esta conversación puntual sin mandar ningún mensaje —
 * para tomar control en silencio antes de escribir (a diferencia de mandar
 * un mensaje manual, que también pausa el bot pero de paso).
 */
export async function pauseBotAction(conversationId: string): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { botPaused: true },
  });

  return { error: null, message: "Tomaste control del chat." };
}

/**
 * Único lugar de todo el repo que vuelve a poner botPaused en false: el
 * bot solo se pausa solo (mensaje manual, escalamiento, o a propósito con
 * pauseBotAction), nunca se reactiva solo — hace falta que alguien del
 * equipo lo decida a propósito.
 */
export async function resumeBotAction(conversationId: string): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { botPaused: false },
  });

  return { error: null, message: "Bot reactivado — vuelve a contestar solo." };
}

const tagsSchema = z.array(z.string().min(1).max(40)).max(10);

export async function setConversationTagsAction(
  conversationId: string,
  tags: string[],
): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  // Se normalizan a mayúsculas y sin repetidos: el equipo ya escribe
  // "AGENTES IA" o "SISTEMAS", y así no aparecen tres variantes de lo mismo.
  const normalized = [...new Set(tags.map((t) => t.trim().toUpperCase()).filter(Boolean))];

  const parsed = tagsSchema.safeParse(normalized);
  if (!parsed.success) return { error: "Máximo 10 etiquetas de 40 caracteres" };

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { tags: parsed.data },
  });

  return { error: null };
}

/**
 * Pasa la conversación a otro vendedor. Hasta ahora solo existía la
 * auto-asignación al primero que respondía, sin forma de corregirla.
 */
export async function transferConversationAction(
  conversationId: string,
  userId: string | null,
): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  // Un vendedor puede tomar una conversación libre o soltar la suya, pero no
  // pasársela a otro compañero — eso es cosa del dueño de la organización.
  const isAdmin = access.session.user.role === "OWNER" || access.session.user.role === "SUPERADMIN";
  if (!isAdmin && userId !== null && userId !== access.session.user.id) {
    return { error: "Solo el dueño de la organización puede reasignar conversaciones a otra persona" };
  }

  if (userId) {
    const target = await prisma.user.findUnique({ where: { id: userId } });
    if (!target || target.organizationId !== access.organizationId) {
      return { error: "Ese usuario no está en tu equipo" };
    }
  }

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { assignedToId: userId, assignedAt: new Date(), autoAssigned: false, slaAlertedAt: null, slaReassignedAt: null },
  });

  await audit({
    entityType: "Conversation",
    entityId: conversationId,
    action: userId ? "transfer" : "unassign",
    userId: access.session.user.id,
    organizationId: access.organizationId,
    before: { assignedToId: access.conversation.assignedToId },
    after: { assignedToId: userId },
  });

  return { error: null };
}

/**
 * Borra el chat entero (mensajes, notas y marcas de leído caen en cascada
 * por la FK). Es irreversible, así que la UI debe pedir doble confirmación
 * antes de llamar esto.
 */
export async function deleteConversationAction(conversationId: string): Promise<ActionState> {
  const access = await requireConversationAccess(conversationId);
  if (!access) return { error: "Conversación no encontrada" };

  const mediaUrls = (
    await prisma.message.findMany({
      where: { conversationId, mediaUrl: { not: null } },
      select: { mediaUrl: true },
    })
  ).map((m) => m.mediaUrl!);

  await prisma.conversation.delete({ where: { id: conversationId } });

  await audit({
    entityType: "Conversation",
    entityId: conversationId,
    action: "delete",
    userId: access.session.user.id,
    organizationId: access.organizationId,
    before: {
      customerPhone: access.conversation.customerPhone,
      customerName: access.conversation.customerName,
      status: access.conversation.status,
    },
  });

  await Promise.allSettled(mediaUrls.map((url) => deleteMediaFile(url)));

  return { error: null };
}

/** Borra un mensaje suelto (y su archivo adjunto, si tenía). */
export async function deleteMessageAction(messageId: string): Promise<ActionState> {
  const session = await requireSession();

  const message = await prisma.message.findUnique({
    where: { id: messageId },
    include: { conversation: { include: { bot: { select: { organizationId: true } } } } },
  });
  if (!message || message.conversation.bot.organizationId !== session.user.organizationId) {
    return { error: "Mensaje no encontrado" };
  }

  const isAdmin = session.user.role === "OWNER" || session.user.role === "SUPERADMIN";
  const isMine = !message.conversation.assignedToId || message.conversation.assignedToId === session.user.id;
  if (!isAdmin && !isMine) return { error: "No puedes borrar mensajes de este chat" };

  await prisma.message.delete({ where: { id: messageId } });

  await audit({
    entityType: "Message",
    entityId: messageId,
    action: "delete",
    userId: session.user.id,
    organizationId: session.user.organizationId,
    before: { role: message.role, content: message.content.slice(0, 200) },
  });

  if (message.mediaUrl) await deleteMediaFile(message.mediaUrl);

  return { error: null };
}

const contactSchema = z.object({
  fullName: z.string().max(120).optional(),
  email: z.string().email("Correo inválido").optional().or(z.literal("")),
  city: z.string().max(80).optional(),
  company: z.string().max(120).optional(),
  jobTitle: z.string().max(80).optional(),
  country: z.string().max(80).optional(),
  source: z.string().max(80).optional(),
  // RUC (Perú), NIT (Bolivia, Colombia)…: el formato cambia según el país, así que solo se cuida lo básico.
  taxId: z
    .string()
    .trim()
    .max(30, "El RUC / NIT es demasiado largo")
    .regex(/^[\p{L}\p{N} .\-\/]*$/u, "El RUC / NIT solo puede tener letras, números, puntos, guiones y barras")
    .optional(),
});

export async function updateContactAction(
  contactId: string,
  _prevState: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSession();

  const contact = await prisma.contact.findUnique({ where: { id: contactId } });
  if (!contact || contact.organizationId !== session.user.organizationId) {
    return { error: "Contacto no encontrado" };
  }

  const parsed = contactSchema.safeParse({
    fullName: formData.get("fullName") || undefined,
    email: formData.get("email") || undefined,
    city: formData.get("city") || undefined,
    company: formData.get("company") || undefined,
    jobTitle: formData.get("jobTitle") || undefined,
    country: formData.get("country") || undefined,
    source: formData.get("source") || undefined,
    taxId: formData.get("taxId") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // El teléfono une al contacto con su chat: solo se corrige si todavía no tiene conversación (lead cargado a mano).
  let phone: string | undefined;
  if (formData.has("phone")) {
    const digits = String(formData.get("phone")).replace(/\D/g, "");
    if (digits !== contact.phone.replace(/\D/g, "")) {
      if (digits.length < 7 || digits.length > 15) return { error: "Escribe un teléfono válido, con código de país." };
      const chats = await prisma.conversation.count({
        where: { bot: { organizationId: contact.organizationId }, OR: [{ contactId }, { customerPhone: contact.phone }] },
      });
      if (chats > 0) return { error: "Este cliente ya tiene un chat de WhatsApp: su número no se puede cambiar." };
      const taken = await prisma.contact.findFirst({
        where: { organizationId: contact.organizationId, phone: digits, id: { not: contactId } },
        select: { id: true },
      });
      if (taken) return { error: "Ya hay otro contacto con ese teléfono." };
      phone = digits;
    }
  }

  // La empresa es un registro propio de la organización: se reutiliza si ya existe con ese nombre.
  let companyId: string | null = null;
  const companyName = parsed.data.company?.trim();
  if (companyName) {
    const existing = await prisma.company.findFirst({
      where: { organizationId: contact.organizationId, name: { equals: companyName, mode: "insensitive" } },
      select: { id: true },
    });
    companyId =
      existing?.id ??
      (await prisma.company.create({ data: { organizationId: contact.organizationId, name: companyName }, select: { id: true } })).id;
  }

  await prisma.contact.update({
    where: { id: contactId },
    data: {
      fullName: parsed.data.fullName || null,
      email: parsed.data.email || null,
      city: parsed.data.city || null,
      companyId,
      jobTitle: parsed.data.jobTitle || null,
      // Solo si el formulario trae el campo: la ficha del chat no tiene país ni origen, y una pestaña
      // abierta de antes no tiene RUC / NIT. En ninguno de los dos casos se debe borrar el dato.
      ...(formData.has("country") ? { country: parsed.data.country?.trim() || null } : {}),
      ...(formData.has("source") ? { source: parsed.data.source?.trim() || null } : {}),
      ...(formData.has("taxId") ? { taxId: parsed.data.taxId || null } : {}),
      ...(phone ? { phone } : {}),
    },
  });

  revalidatePath("/dashboard/seguimiento");
  return { error: null, message: "Contacto actualizado." };
}
