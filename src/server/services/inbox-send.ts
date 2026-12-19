import { decrypt } from "@/lib/crypto";
import { firstUrl } from "@/lib/urls";
import { prisma } from "@/server/db/client";
import { enqueue } from "@/server/jobs";
import { maybeActivateFreeEntryPoint } from "@/server/services/conversation";
import { sendTextMessage } from "@/server/services/whatsapp";

/** WhatsApp solo deja mandar texto libre dentro de las 24 horas desde el último mensaje del cliente. */
export const VENTANA_WHATSAPP_MS = 24 * 60 * 60 * 1000;

/**
 * Envía un mensaje de texto a un cliente en nombre de una persona de la organización, con las mismas reglas que el
 * chat. `sentVia` marca el mensaje como enviado por el asistente (MCP) para que se vea en el chat.
 */
export async function sendStaffMessageFor(
  actor: { organizationId: string; userId: string },
  conversationId: string,
  content: string,
  sentVia: string | null,
): Promise<{ error: string | null; messageId?: string }> {
  const text = content.trim();
  if (!text) return { error: "El mensaje está vacío." };
  if (text.length > 4000) return { error: "El mensaje es demasiado largo (máximo 4000 caracteres)." };

  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true, blocked: true, customerPhone: true, assignedToId: true,
      bot: { select: { organizationId: true, whatsappConnection: { select: { verified: true, phoneNumberId: true, accessToken: true } } } },
    },
  });
  if (!conversation || conversation.bot.organizationId !== actor.organizationId) return { error: "Conversación no encontrada." };
  if (conversation.blocked) return { error: "Esta conversación está bloqueada. Desbloquéala para poder responder." };
  const connection = conversation.bot.whatsappConnection;
  if (!connection?.verified) return { error: "WhatsApp no está conectado." };

  const lastCustomer = await prisma.message.findFirst({
    where: { conversationId, role: "CUSTOMER" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (!lastCustomer || Date.now() - lastCustomer.createdAt.getTime() > VENTANA_WHATSAPP_MS) {
    return { error: "Pasaron más de 24 horas desde el último mensaje del cliente. WhatsApp no permite escribirle con texto libre; hay que usar una plantilla aprobada." };
  }

  let messageId: string | null;
  try {
    ({ messageId } = await sendTextMessage({
      phoneNumberId: connection.phoneNumberId,
      accessToken: decrypt(connection.accessToken),
      to: conversation.customerPhone,
      body: text,
    }));
  } catch (error) {
    console.error("[inbox-send] No se pudo enviar el mensaje:", error instanceof Error ? error.message : error);
    return { error: "No se pudo enviar el mensaje por WhatsApp." };
  }

  const created = await prisma.$transaction(async (tx) => {
    const message = await tx.message.create({
      data: { conversationId, role: "STAFF", content: text, sentById: actor.userId, sentVia, externalId: messageId },
      select: { id: true },
    });
    await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date(), botPaused: true } });
    await tx.conversation.updateMany({
      where: { id: conversationId, assignedToId: null },
      data: { assignedToId: actor.userId, assignedAt: new Date(), autoAssigned: false },
    });
    return message;
  });
  await maybeActivateFreeEntryPoint(conversationId);
  if (firstUrl(text)) {
    await enqueue({ type: "fetch_link_preview", uniqueKey: `fetch_link_preview:${created.id}`, payload: { messageId: created.id } });
  }
  return { error: null, messageId: created.id };
}
