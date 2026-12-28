import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { decodeCursor, finishPage, keysetAfter } from "@/server/integrations/http";
import { serializeActivity, serializeMessage, serializeOpportunity } from "@/server/integrations/serializers";
import { conversationAdSelect, origenPublicitario } from "./anuncios";
import { orgNow, type ToolArgs } from "./context";

const page = {
  cursor: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(50).default(20),
};
const id = z.string().min(1).max(100);
const term = z.string().trim().min(1).max(200);
const readOnly = { readOnlyHint: true };
const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const missing = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
const opportunitySelect = {
  id: true, title: true, contactId: true, assignedToId: true, priority: true,
  estimatedValue: true, currency: true, nextAction: true, nextActionAt: true,
  aiMemory: true, needSummary: true, updatedAt: true, stage: { select: { label: true } },
} as const;
const contactSelect = {
  id: true, fullName: true, phone: true, email: true, jobTitle: true, city: true,
  country: true, source: true, assignedToId: true, updatedAt: true, company: { select: { name: true } },
  taxId: true, conversations: { select: conversationAdSelect },
} as const;
const activitySelect = {
  id: true, type: true, title: true, description: true, dueAt: true, assignedToId: true,
  opportunityId: true, contactId: true, source: true, status: true, completedAt: true, createdAt: true,
} as const;

export function registerCrmQueries(server: McpServer, register: (name: string, config: { description: string; inputSchema: Record<string, import("zod").ZodTypeAny>; annotations?: Record<string, unknown> }, handler: (args: ToolArgs) => Promise<unknown>) => void) {
  register("buscar_oportunidades", {
    description: "Busca oportunidades activas por título, cliente o empresa, con etapa opcional.",
    inputSchema: { ...page, busqueda: term, etapa: term.optional() }, annotations: readOnly,
  }, async ({ busqueda, etapa, cursor, limit }) => {
    const rows = await prisma.opportunity.findMany({
      where: { organizationId: orgNow(), archivedAt: null, AND: [
        { OR: [
          { title: { contains: busqueda, mode: "insensitive" } },
          { contact: { fullName: { contains: busqueda, mode: "insensitive" } } },
          { contact: { company: { name: { contains: busqueda, mode: "insensitive" } } } },
        ] },
        ...(etapa ? [{ stage: { label: { equals: etapa, mode: "insensitive" as const } } }] : []),
        keysetAfter("updatedAt", decodeCursor(cursor ?? null)),
      ] },
      select: opportunitySelect, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const p = finishPage(rows, limit, r => r.updatedAt);
    return result({ data: p.data.map(serializeOpportunity), nextCursor: p.nextCursor });
  });

  register("listar_contactos", {
    description: "Lista contactos y los anuncios de Meta por los que llegaron, con búsqueda opcional por nombre, teléfono, correo, empresa o RUC/NIT.",
    inputSchema: { ...page, busqueda: term.optional() }, annotations: readOnly,
  }, async ({ busqueda, cursor, limit }) => {
    const rows = await prisma.contact.findMany({
      where: { organizationId: orgNow(), AND: [
        ...(busqueda ? [{ OR: [
          { fullName: { contains: busqueda, mode: "insensitive" as const } },
          { phone: { contains: busqueda } },
          { email: { contains: busqueda, mode: "insensitive" as const } },
          { taxId: { contains: busqueda, mode: "insensitive" as const } },
          { company: { name: { contains: busqueda, mode: "insensitive" as const } } },
        ] }] : []),
        keysetAfter("updatedAt", decodeCursor(cursor ?? null)),
      ] },
      select: contactSelect, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const p = finishPage(rows, limit, r => r.updatedAt);
    const origenes = await origenPublicitario(p.data.map(r => r.conversations));
    return result({ data: p.data.map((r, i) => ({ ...r, conversations: undefined, ...origenes[i] })), nextCursor: p.nextCursor });
  });

  register("obtener_contacto", {
    description: "Consulta los datos de un contacto por su ID de contacto, con los anuncios de Meta por los que llegó.",
    inputSchema: { id }, annotations: readOnly,
  }, async ({ id }) => {
    const row = await prisma.contact.findFirst({ where: { id, organizationId: orgNow() }, select: contactSelect });
    if (!row) return missing("Contacto no encontrado.");
    const { conversations, ...contacto } = row;
    const [origen] = await origenPublicitario([conversations]);
    return result({ ...contacto, ...origen });
  });

  register("listar_conversaciones", {
    description: "Lista conversaciones de WhatsApp, la memoria acumulada del bot y el anuncio de Meta del que vino cada una. Con soloAnuncios trae solo las que llegaron por un anuncio.",
    inputSchema: { ...page, contactoId: id.optional(), estado: z.enum(["OPEN", "ON_HOLD", "CLOSED"]).optional(),
      soloAnuncios: z.boolean().optional().describe("true: solo las conversaciones que llegaron por un anuncio.") },
    annotations: readOnly,
  }, async ({ cursor, limit, contactoId, estado, soloAnuncios }) => {
    const rows = await prisma.conversation.findMany({
      where: { bot: { organizationId: orgNow() }, ...(contactoId ? { contactId: contactoId } : {}),
        ...(estado ? { status: estado } : {}), ...(soloAnuncios ? { adReferral: true } : {}),
        ...keysetAfter("lastMessageAt", decodeCursor(cursor ?? null)) },
      select: { id: true, customerName: true, customerPhone: true, status: true, contactId: true,
        assignedToId: true, botMemory: true, lastMessageAt: true, ...conversationAdSelect },
      orderBy: [{ lastMessageAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const p = finishPage(rows, limit, r => r.lastMessageAt);
    const origenes = await origenPublicitario(p.data.map(r => [r]));
    // Campo por campo: el aviso crudo de Meta no sale tal cual, solo resumido en `anuncios`.
    return result({ data: p.data.map((r, i) => ({ id: r.id, customerName: r.customerName, customerPhone: r.customerPhone,
      status: r.status, contactId: r.contactId, assignedToId: r.assignedToId, botMemory: r.botMemory,
      lastMessageAt: r.lastMessageAt, ...origenes[i] })), nextCursor: p.nextCursor });
  });

  register("listar_mensajes", {
    description: "Consulta el historial de una conversación por ID, en orden cronológico.",
    inputSchema: { ...page, conversacionId: id }, annotations: readOnly,
  }, async ({ conversacionId, cursor, limit }) => {
    const conversation = await prisma.conversation.findFirst({
      where: { id: conversacionId, bot: { organizationId: orgNow() } }, select: { id: true },
    });
    if (!conversation) return missing("Conversación no encontrada.");
    const rows = await prisma.message.findMany({
      where: { conversationId: conversation.id, ...keysetAfter("createdAt", decodeCursor(cursor ?? null)) },
      select: { id: true, conversationId: true, role: true, content: true, mediaType: true,
        isVoiceNote: true, fileName: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const p = finishPage(rows, limit, r => r.createdAt);
    return result({ data: p.data.map(serializeMessage), nextCursor: p.nextCursor });
  });

  register("listar_actividades", {
    description: "Lista tareas, llamadas y seguimientos, con filtros opcionales por oportunidad y estado.",
    inputSchema: { ...page, oportunidadId: id.optional(),
      estado: z.enum(["PENDING", "DONE", "CANCELED"]).optional() }, annotations: readOnly,
  }, async ({ cursor, limit, oportunidadId, estado }) => {
    const rows = await prisma.activity.findMany({
      where: { organizationId: orgNow(), ...(oportunidadId ? { opportunityId: oportunidadId } : {}),
        ...(estado ? { status: estado } : {}), ...keysetAfter("createdAt", decodeCursor(cursor ?? null)) },
      select: activitySelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const p = finishPage(rows, limit, r => r.createdAt);
    return result({ data: p.data.map(serializeActivity), nextCursor: p.nextCursor });
  });

  register("obtener_actividad", {
    description: "Consulta una actividad por su ID.",
    inputSchema: { id }, annotations: readOnly,
  }, async ({ id }) => {
    const row = await prisma.activity.findFirst({ where: { id, organizationId: orgNow() }, select: activitySelect });
    return row ? result(serializeActivity(row)) : missing("Actividad no encontrada.");
  });

  register("buscar_base_conocimiento", {
    description: "Busca contenido comercial activo en la base de conocimiento por título o texto.",
    inputSchema: { ...page, busqueda: term }, annotations: readOnly,
  }, async ({ busqueda, cursor, limit }) => {
    const rows = await prisma.knowledgeItem.findMany({
      where: { organizationId: orgNow(), active: true, AND: [
        { OR: [{ title: { contains: busqueda, mode: "insensitive" } },
          { content: { contains: busqueda, mode: "insensitive" } }] },
        keysetAfter("updatedAt", decodeCursor(cursor ?? null)),
      ] },
      select: { id: true, category: true, title: true, content: true, updatedAt: true },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const p = finishPage(rows, limit, r => r.updatedAt);
    return result({ data: p.data, nextCursor: p.nextCursor });
  });

  register("consultar_agenda", {
    description: "Consulta reuniones programadas en un intervalo de fechas ISO, incluidas las canceladas.",
    inputSchema: { ...page, desde: z.string().datetime({ offset: true }), hasta: z.string().datetime({ offset: true }) },
    annotations: readOnly,
  }, async ({ desde, hasta, cursor, limit }) => {
    const start = new Date(desde), end = new Date(hasta);
    if (start >= end) return missing("La fecha desde debe ser anterior a hasta.");
    const rows = await prisma.meeting.findMany({
      where: { organizationId: orgNow(), scheduledAt: { gte: start, lt: end },
        ...keysetAfter("updatedAt", decodeCursor(cursor ?? null)) },
      select: { id: true, title: true, opportunityId: true, scheduledAt: true, status: true, updatedAt: true },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const p = finishPage(rows, limit, r => r.updatedAt);
    return result({ data: p.data, nextCursor: p.nextCursor });
  });
}
