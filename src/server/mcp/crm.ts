import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { decodeCursor, finishPage, keysetAfter } from "@/server/integrations/http";
import { serializeOpportunity } from "@/server/integrations/serializers";
import { meetingSummarySchema } from "@/lib/meeting-summary";
import { conversationAdSelect, origenPublicitario } from "./anuncios";
import { registerCrmQueries } from "./consultas";
import { orgNow, organizationField, pickOrganization, runInContext, type CallContext, type ToolArgs } from "./context";
import { registerAccionesTools } from "./acciones";

const pageInput = {
  cursor: z.string().max(1000).optional(),
  limit: z.number().int().min(1).max(50).default(20),
};
const idInput = { id: z.string().min(1).max(100) };
const opportunitySelect = {
  id: true, title: true, contactId: true, assignedToId: true, priority: true,
  estimatedValue: true, currency: true, nextAction: true, nextActionAt: true,
  aiMemory: true, needSummary: true, updatedAt: true, stage: { select: { label: true } },
} as const;

/** Registra cada herramienta con el campo de organización y la ejecuta dentro de la organización elegida. */
export function toolRegistrar(server: McpServer, allowed: string[], session: Omit<CallContext, "organizationId">) {
  // Los argumentos los valida el SDK con inputSchema; aquí se tipan como any, igual que en el SDK.
  return (name: string, config: { description: string; inputSchema: Record<string, z.ZodTypeAny>; annotations?: Record<string, unknown> },
    handler: (args: ToolArgs) => Promise<unknown>) => {
    server.registerTool(name, { ...config, inputSchema: { ...config.inputSchema, ...organizationField } } as never,
      ((args: { organizacionId?: string } & Record<string, unknown>) => {
        const picked = pickOrganization(allowed, args.organizacionId);
        if (!picked.ok) return missing(picked.error);
        return runInContext({ ...session, organizationId: picked.organizationId }, () => handler(args));
      }) as never);
  };
}

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function missing(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

/** Herramientas de consulta del CRM para una organización. */
export function createCrmMcpServer(allowedOrganizationIds: string[], session: Omit<CallContext, "organizationId"> = { userId: "", clientId: "integracion", acciones: false }) {
  const server = new McpServer({ name: "proshop-crm", version: "1.0.0" });
  const readOnly = { readOnlyHint: true };
  const register = toolRegistrar(server, allowedOrganizationIds, session);

  register("listar_oportunidades", {
    description: "Lista oportunidades activas del CRM. Usa nextCursor para continuar.",
    inputSchema: pageInput, annotations: readOnly,
  }, async ({ cursor, limit }) => {
    const rows = await prisma.opportunity.findMany({
      where: { organizationId: orgNow(), archivedAt: null, ...keysetAfter("updatedAt", decodeCursor(cursor ?? null)) },
      select: opportunitySelect, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const page = finishPage(rows, limit, (r) => r.updatedAt);
    return result({ data: page.data.map(serializeOpportunity), nextCursor: page.nextCursor });
  });

  register("obtener_ficha_cliente", {
    description: "Consulta una oportunidad y su cliente por el ID de oportunidad, con los anuncios de Meta por los que llegó.",
    inputSchema: idInput, annotations: readOnly,
  }, async ({ id }) => {
    const row = await prisma.opportunity.findFirst({
      where: { id, organizationId: orgNow() },
      select: { ...opportunitySelect, authorityLevel: true, contact: { select: { fullName: true, taxId: true, company: true, conversations: { select: conversationAdSelect } } } },
    });
    if (!row) return missing("Oportunidad no encontrada.");
    const { conversations, ...cliente } = row.contact;
    const [origen] = await origenPublicitario([conversations]);
    return result({ ...serializeOpportunity(row), cliente, decisor: row.authorityLevel, ...origen });
  });

  register("listar_reuniones", {
    description: "Lista reuniones, opcionalmente de una oportunidad. Usa nextCursor para continuar.",
    inputSchema: { ...pageInput, oportunidadId: z.string().min(1).max(100).optional() }, annotations: readOnly,
  }, async ({ cursor, limit, oportunidadId }) => {
    const rows = await prisma.meeting.findMany({
      where: { organizationId: orgNow(), ...(oportunidadId ? { opportunityId: oportunidadId } : {}),
        ...keysetAfter("updatedAt", decodeCursor(cursor ?? null)) },
      select: { id: true, title: true, opportunityId: true, scheduledAt: true, status: true, updatedAt: true },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: limit + 1,
    });
    const page = finishPage(rows, limit, (r) => r.updatedAt);
    return result({ data: page.data, nextCursor: page.nextCursor });
  });

  register("obtener_resumen_reunion", {
    description: "Consulta el resumen guardado de una reunión.",
    inputSchema: idInput, annotations: readOnly,
  }, async ({ id }) => {
    const row = await prisma.meeting.findFirst({
      where: { id, organizationId: orgNow() }, select: { id: true, opportunityId: true, aiSummary: true, aiSummaryData: true, aiSummaryAt: true },
    });
    if (!row) return missing("Reunión no encontrada.");
    return result(row);
  });

  register("proponer_actualizacion_decisor", {
    description: "Compara el decisor del resumen con la ficha. Solo propone, no modifica la oportunidad.",
    inputSchema: idInput, annotations: readOnly,
  }, async ({ id }) => {
    const row = await prisma.meeting.findFirst({
      where: { id, organizationId: orgNow() },
      select: { opportunityId: true, aiSummaryData: true, opportunity: { select: { authorityLevel: true } } },
    });
    if (!row?.opportunityId || !row.opportunity) return missing("Reunión sin oportunidad vinculada.");
    const parsed = meetingSummarySchema.safeParse(row.aiSummaryData);
    if (!parsed.success) return missing("La reunión no tiene un resumen estructurado.");
    const proposed = parsed.data.informacionComercial.decisor?.trim() || null;
    return result({ oportunidadId: row.opportunityId, actual: row.opportunity.authorityLevel,
      propuesto: proposed, requiereAprobacion: Boolean(proposed && proposed !== row.opportunity.authorityLevel) });
  });
  // Lista las organizaciones de esta conexión con su ID. No pide organizacionId, para poder encontrar el ID.
  server.registerTool("listar_organizaciones", {
    description: "Lista las organizaciones a las que tiene acceso esta conexión, con su nombre y su ID. Usa ese ID en organizacionId cuando la cuenta tenga varias.",
    inputSchema: {}, annotations: readOnly,
  }, async () => {
    const rows = await prisma.organization.findMany({
      where: { id: { in: allowedOrganizationIds } }, select: { id: true, name: true }, orderBy: { name: "asc" },
    });
    return result({ data: rows });
  });
  registerCrmQueries(server, register);
  // Las acciones solo se publican si la persona las autorizó al conectar.
  if (session.acciones) registerAccionesTools(server, register);
  return server;
}
