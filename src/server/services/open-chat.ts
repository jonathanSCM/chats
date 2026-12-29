import { prisma } from "@/server/db/client";
import { decrypt } from "@/lib/crypto";
import { canonicalPhone, isDialable } from "@/lib/phone";
import { sendTemplateMessage } from "@/server/services/whatsapp";

/**
 * "Ir al chat" desde Seguimiento: encuentra el chat del cliente esté donde esté (activo, archivado o bloqueado), dice por
 * qué no se puede abrir, o permite iniciarlo si el cliente todavía no escribió.
 */
export interface Viewer {
  organizationId: string;
  userId: string;
  isAdmin: boolean;
}

export interface ChatAccount {
  id: string;
  name: string;
}

export type OpenChatResult =
  | { status: "open"; conversationId: string; customerPhone: string; view: "active" | "archived" | "blocked" }
  | { status: "unavailable"; client: string; reason: string }
  | { status: "new"; client: string; phone: string; contactId: string; accounts: ChatAccount[] };

const loadContact = (organizationId: string, contactId: string) =>
  prisma.contact.findFirst({ where: { id: contactId, organizationId }, select: { id: true, fullName: true, phone: true } });

/** Números de WhatsApp que esta persona puede usar (null = todos los de la organización). */
async function allowedBots(viewer: Viewer): Promise<string[] | null> {
  if (viewer.isAdmin) return null;
  return (await prisma.botMember.findMany({ where: { userId: viewer.userId }, select: { botId: true } })).map((m) => m.botId);
}

/** Los chats del cliente: por contacto o por número, que cargado a mano puede tener "+" y espacios. */
function findChats(organizationId: string, contact: { id: string; phone: string }) {
  return prisma.conversation.findMany({
    where: {
      bot: { organizationId },
      OR: [{ contactId: contact.id }, { customerPhone: { in: [...new Set([contact.phone, canonicalPhone(contact.phone)])] } }],
    },
    orderBy: { lastMessageAt: "desc" },
    select: {
      id: true,
      botId: true,
      customerPhone: true,
      status: true,
      blocked: true,
      assignedToId: true,
      assignedTo: { select: { name: true, email: true } },
    },
  });
}

/** Un vendedor no le escribe por primera vez al cliente que está siguiendo otro. */
async function otherSeller(viewer: Viewer, contactId: string): Promise<string | null> {
  if (viewer.isAdmin) return null;
  const open = await prisma.opportunity.findMany({
    where: { contactId, organizationId: viewer.organizationId, archivedAt: null, stage: { role: null }, assignedToId: { not: null } },
    select: { assignedToId: true, assignedTo: { select: { name: true, email: true } } },
  });
  if (open.length === 0 || open.some((o) => o.assignedToId === viewer.userId)) return null;
  return open[0].assignedTo?.name || open[0].assignedTo?.email || "otro vendedor";
}

export async function resolveChat(viewer: Viewer, contactId: string): Promise<OpenChatResult | null> {
  const contact = await loadContact(viewer.organizationId, contactId);
  if (!contact) return null;
  const client = contact.fullName || contact.phone;
  const [chats, bots] = await Promise.all([findChats(viewer.organizationId, contact), allowedBots(viewer)]);

  if (chats.length > 0) {
    const inAccount = chats.filter((c) => !bots || bots.includes(c.botId));
    const mine = inAccount.filter((c) => viewer.isAdmin || !c.assignedToId || c.assignedToId === viewer.userId);
    const chat = mine.find((c) => c.status !== "CLOSED" && !c.blocked) ?? mine[0];
    if (chat) {
      const view = chat.blocked ? "blocked" : chat.status === "CLOSED" ? "archived" : "active";
      return { status: "open", conversationId: chat.id, customerPhone: chat.customerPhone, view };
    }
    const owner = inAccount[0]?.assignedTo;
    return {
      status: "unavailable",
      client,
      reason: owner
        ? `Este chat lo atiende ${owner.name || owner.email}. Un administrador puede reasignarlo.`
        : "Este chat es de una cuenta de WhatsApp a la que no tienes acceso. Pídeselo a un administrador.",
    };
  }

  if (!isDialable(contact.phone)) {
    return {
      status: "unavailable",
      client,
      reason: `El teléfono guardado (${contact.phone}) no es válido para WhatsApp. Corrígelo en la ficha del cliente, con código de país.`,
    };
  }
  const seller = await otherSeller(viewer, contact.id);
  if (seller) return { status: "unavailable", client, reason: `Este cliente todavía no tiene chat y su oportunidad es de ${seller}.` };

  const accounts = await prisma.bot.findMany({
    where: { organizationId: viewer.organizationId, ...(bots ? { id: { in: bots } } : {}), whatsappConnection: { verified: true } },
    select: { id: true, name: true },
    orderBy: { createdAt: "asc" },
  });
  if (accounts.length === 0) {
    return { status: "unavailable", client, reason: "Este cliente todavía no escribió y no tienes una cuenta de WhatsApp conectada para iniciar el chat." };
  }
  return { status: "new", client, phone: contact.phone, contactId: contact.id, accounts };
}

export interface TemplateInput {
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  renderedContent: string;
}

/** Inicia el chat con una plantilla aprobada (lo único que WhatsApp permite si el cliente no escribió) y lo deja creado. */
export async function startChat(
  viewer: Viewer,
  input: { contactId: string; botId: string; template: TemplateInput },
): Promise<{ error: string | null; conversationId?: string }> {
  // Mismas reglas que al abrirlo: acceso a la cuenta, número válido y cliente sin chat ni otro vendedor.
  const current = await resolveChat(viewer, input.contactId);
  if (!current) return { error: "Cliente no encontrado" };
  if (current.status === "open") return { error: null, conversationId: current.conversationId };
  if (current.status === "unavailable") return { error: current.reason };
  if (!current.accounts.some((a) => a.id === input.botId)) return { error: "No tienes acceso a esa cuenta de WhatsApp." };

  const connection = await prisma.whatsAppConnection.findUnique({ where: { botId: input.botId } });
  if (!connection?.verified) return { error: "WhatsApp no está conectado." };
  const phone = canonicalPhone(current.phone);

  return prisma.$transaction(
    async (tx) => {
      // De a uno por cliente: con dos clics seguidos, el segundo encuentra el chat y no manda la plantilla otra vez.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`start-chat:${input.contactId}`}))`;
      const existing = await tx.conversation.findFirst({
        where: { botId: input.botId, customerPhone: phone },
        select: { id: true },
      });
      if (existing) return { error: null, conversationId: existing.id };

      let sent: Awaited<ReturnType<typeof sendTemplateMessage>>;
      try {
        sent = await sendTemplateMessage({
          phoneNumberId: connection.phoneNumberId,
          accessToken: decrypt(connection.accessToken),
          to: phone,
          templateName: input.template.templateName,
          languageCode: input.template.languageCode,
          bodyParams: input.template.bodyParams,
        });
      } catch (error) {
        console.error("[open-chat] No se pudo iniciar el chat:", error);
        return { error: "WhatsApp no aceptó el mensaje. Revisa que el número tenga código de país y use WhatsApp." };
      }

      const now = new Date();
      const conversation = await tx.conversation.create({
        data: {
          botId: input.botId,
          // WhatsApp puede devolver el número con otra forma: con esa van a llegar las respuestas del cliente.
          customerPhone: sent.waId ?? phone,
          customerName: current.client === current.phone ? null : current.client,
          contactId: input.contactId,
          billed: true,
          botPaused: true, // lo empezó una persona
          assignedToId: viewer.userId,
          assignedAt: now,
          lastMessageAt: now,
          messages: {
            create: { role: "STAFF", content: input.template.renderedContent, sentById: viewer.userId, externalId: sent.messageId },
          },
        },
        select: { id: true },
      });
      return { error: null, conversationId: conversation.id };
    },
    { maxWait: 10_000, timeout: 45_000 },
  );
}
