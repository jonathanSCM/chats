import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { analyzeFollowUp } from "@/server/services/ai/follow-up";
import { cancelMeetingFor, canActOnOpportunity, rescheduleMeetingFor } from "@/server/services/meeting-actions";
import { generateMeetingSummary } from "@/server/services/meeting-summary";
import { VENTANA_WHATSAPP_MS, sendStaffMessageFor } from "@/server/services/inbox-send";
import { actorNow, type ToolArgs } from "./context";

/**
 * Acciones del MCP en dos pasos: proponer (no cambia nada, devuelve un resumen) y confirmar (ejecuta una sola vez,
 * solo para quien la propuso, y antes de 5 minutos). El cliente MCP debe pedir confirmación a la persona antes de llamar
 * a confirmar_accion; además, cada herramienta está marcada como destructiva para que el cliente lo haga.
 */
export const ACCION_TTL_MS = 5 * 60 * 1000;

type Register = (
  name: string,
  config: { description: string; inputSchema: Record<string, z.ZodTypeAny>; annotations?: Record<string, unknown> },
  handler: (args: ToolArgs) => Promise<unknown>,
) => void;

const result = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const failed = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
const destructive = { destructiveHint: true };
const fmt = (d: Date) => new Intl.DateTimeFormat("es", { dateStyle: "full", timeStyle: "short", timeZone: "America/La_Paz" }).format(d);

/** Quién actúa desde el MCP: siempre el dueño que conectó (OWNER), así que tiene permiso sobre toda la organización. */
function mcpActor() {
  const ctx = actorNow();
  return { organizationId: ctx.organizationId, userId: ctx.userId, isAdmin: true, via: undefined as undefined };
}

async function meetingFor(meetingId: string) {
  const ctx = actorNow();
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    select: { id: true, organizationId: true, title: true, scheduledAt: true, status: true, opportunity: { select: { assignedToId: true } } },
  });
  if (!meeting || meeting.organizationId !== ctx.organizationId) return "Reunión no encontrada.";
  if (meeting.opportunity && !canActOnOpportunity(meeting.opportunity, mcpActor())) return "Este cliente está asignado a otro vendedor.";
  return meeting;
}

async function opportunityFor(opportunityId: string) {
  const ctx = actorNow();
  const opportunity = await prisma.opportunity.findUnique({
    where: { id: opportunityId },
    select: { id: true, organizationId: true, title: true, assignedToId: true },
  });
  if (!opportunity || opportunity.organizationId !== ctx.organizationId) return "Oportunidad no encontrada.";
  if (!canActOnOpportunity(opportunity, mcpActor())) return "Este cliente está asignado a otro vendedor.";
  return opportunity;
}

async function conversationFor(conversationId: string) {
  const ctx = actorNow();
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { id: true, blocked: true, customerName: true, customerPhone: true, bot: { select: { organizationId: true } } },
  });
  if (!conversation || conversation.bot.organizationId !== ctx.organizationId) return "Conversación no encontrada.";
  if (conversation.blocked) return "La conversación está bloqueada.";
  const last = await prisma.message.findFirst({ where: { conversationId, role: "CUSTOMER" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (!last || Date.now() - last.createdAt.getTime() > VENTANA_WHATSAPP_MS) {
    return "Pasaron más de 24 horas desde el último mensaje del cliente. WhatsApp no permite escribirle con texto libre.";
  }
  return conversation;
}

/** Guarda la acción pendiente y devuelve el resumen para la persona. No cambia nada. */
async function propose(tipo: string, payload: Record<string, unknown>, resumen: string) {
  const ctx = actorNow();
  const id = `acc_${randomBytes(18).toString("base64url")}`;
  await prisma.mcpPendingAction.create({
    data: {
      id, clientId: ctx.clientId, userId: ctx.userId, organizationId: ctx.organizationId,
      tipo, payload: payload as never, resumen, expiresAt: new Date(Date.now() + ACCION_TTL_MS),
    },
  });
  return result({
    accionId: id,
    resumen,
    aviso: "No se ha cambiado nada. Muestra este resumen a la persona y solo llama a confirmar_accion si confirma. La acción vence en 5 minutos.",
  });
}

/** Ejecuta la acción ya confirmada, con las mismas reglas de la pantalla. */
async function execute(row: { tipo: string; payload: unknown; organizationId: string; userId: string }, clientName: string): Promise<{ error: string | null; resultado: string }> {
  const actor = { organizationId: row.organizationId, userId: row.userId, isAdmin: true, via: { channel: "mcp" as const, client: clientName } };
  const p = row.payload as Record<string, string>;
  switch (row.tipo) {
    case "cancelar_cita": {
      const r = await cancelMeetingFor(actor, p.meetingId);
      return { error: r.error, resultado: r.error ?? "Reunión cancelada." };
    }
    case "reprogramar_cita": {
      const r = await rescheduleMeetingFor(actor, p.meetingId, { scheduledAt: new Date(p.nuevaFecha) });
      return { error: r.error, resultado: r.error ?? "Reunión reprogramada." };
    }
    case "enviar_mensaje": {
      const r = await sendStaffMessageFor(actor, p.conversationId, p.texto, `asistente IA (${clientName})`);
      return { error: r.error, resultado: r.error ?? "Mensaje enviado." };
    }
    case "calificar_lead": {
      const f = await analyzeFollowUp(p.opportunityId, row.userId);
      return { error: null, resultado: JSON.stringify({ calidad_lead: f.calidad_lead, cobertura_informacion: f.cobertura_informacion, razon: f.razon, siguiente_pregunta: f.siguiente_pregunta }) };
    }
    case "generar_resumen": {
      const r = await generateMeetingSummary(p.meetingId);
      if (r.status !== "generated") return { error: "No se pudo generar el resumen: " + r.status, resultado: r.status };
      return { error: null, resultado: "Resumen generado." };
    }
    default:
      return { error: "Acción desconocida.", resultado: "Acción desconocida." };
  }
}

export function registerAccionesTools(_server: McpServer, register: Register) {
  register("proponer_cancelar_cita", {
    description: "Prepara la cancelación de una reunión. No cambia nada: devuelve un resumen para que la persona confirme y luego se usa confirmar_accion.",
    inputSchema: { meetingId: z.string().min(1).max(100), motivo: z.string().max(300).optional() },
    annotations: destructive,
  }, async ({ meetingId, motivo }) => {
    const m = await meetingFor(meetingId);
    if (typeof m === "string") return failed(m);
    if (m.status === "CANCELED") return failed("La reunión ya está cancelada.");
    return propose("cancelar_cita", { meetingId, motivo: motivo ?? null },
      `Cancelar la reunión «${m.title ?? "sin título"}» del ${fmt(m.scheduledAt)}${motivo ? ` (motivo: ${motivo})` : ""}. Se quita el evento de Google y el asistente de la reunión.`);
  });

  register("proponer_reprogramar_cita", {
    description: "Prepara el cambio de fecha de una reunión. No cambia nada: devuelve un resumen para que la persona confirme y luego se usa confirmar_accion.",
    inputSchema: { meetingId: z.string().min(1).max(100), nuevaFecha: z.string().datetime({ offset: true }) },
    annotations: destructive,
  }, async ({ meetingId, nuevaFecha }) => {
    const nueva = new Date(nuevaFecha);
    if (Number.isNaN(nueva.getTime()) || nueva.getTime() <= Date.now()) return failed("La nueva fecha debe ser válida y futura.");
    const m = await meetingFor(meetingId);
    if (typeof m === "string") return failed(m);
    if (m.status === "CANCELED") return failed("La reunión está cancelada.");
    return propose("reprogramar_cita", { meetingId, nuevaFecha: nueva.toISOString() },
      `Mover la reunión «${m.title ?? "sin título"}» del ${fmt(m.scheduledAt)} al ${fmt(nueva)}. Se actualiza el evento de Google y se avisa a los invitados.`);
  });

  register("proponer_enviar_mensaje", {
    description: "Prepara el envío de un mensaje de WhatsApp a un cliente. No envía nada: devuelve el texto exacto para que la persona lo apruebe. Solo funciona dentro de 24 horas desde el último mensaje del cliente.",
    inputSchema: { conversationId: z.string().min(1).max(100), texto: z.string().min(1).max(4000) },
    annotations: destructive,
  }, async ({ conversationId, texto }) => {
    const c = await conversationFor(conversationId);
    if (typeof c === "string") return failed(c);
    const cliente = c.customerName ?? "el cliente";
    return propose("enviar_mensaje", { conversationId, texto },
      `Enviar a ${cliente} por WhatsApp, con este texto exacto:\n«${texto}»\nQuedará marcado como enviado por el asistente IA.`);
  });

  register("proponer_calificar_lead", {
    description: "Prepara la calificación con IA de una oportunidad. No cambia la oportunidad, pero consume créditos de IA. Requiere confirmación.",
    inputSchema: { opportunityId: z.string().min(1).max(100) },
    annotations: destructive,
  }, async ({ opportunityId }) => {
    const o = await opportunityFor(opportunityId);
    if (typeof o === "string") return failed(o);
    return propose("calificar_lead", { opportunityId }, `Calificar con IA la oportunidad «${o.title}». Consume créditos de IA y actualiza la calificación del lead.`);
  });

  register("proponer_generar_resumen", {
    description: "Prepara un resumen nuevo de una reunión con su transcripción. Consume créditos de IA y requiere confirmación.",
    inputSchema: { meetingId: z.string().min(1).max(100) },
    annotations: destructive,
  }, async ({ meetingId }) => {
    const m = await meetingFor(meetingId);
    if (typeof m === "string") return failed(m);
    return propose("generar_resumen", { meetingId }, `Generar un resumen nuevo de la reunión «${m.title ?? "sin título"}». Consume créditos de IA.`);
  });

  register("confirmar_accion", {
    description: "Ejecuta una acción propuesta con proponer_*. Úsala solo después de que la persona confirme el resumen.",
    inputSchema: { accionId: z.string().min(1).max(100) },
    annotations: destructive,
  }, async ({ accionId }) => {
    const ctx = actorNow();
    const row = await prisma.mcpPendingAction.findUnique({ where: { id: accionId } });
    if (!row || row.userId !== ctx.userId || row.clientId !== ctx.clientId || row.organizationId !== ctx.organizationId) {
      return failed("Acción no encontrada para esta conexión.");
    }
    if (row.status !== "pendiente") return failed(`La acción ya está ${row.status}.`);
    if (row.expiresAt <= new Date()) {
      await prisma.mcpPendingAction.updateMany({ where: { id: accionId, status: "pendiente" }, data: { status: "vencida" } });
      return failed("La acción venció. Vuelve a proponerla.");
    }
    // Reclamo atómico: una confirmación no puede ejecutarse dos veces.
    const claimed = await prisma.mcpPendingAction.updateMany({ where: { id: accionId, status: "pendiente" }, data: { status: "ejecutando" } });
    if (claimed.count !== 1) return failed("La acción ya se está ejecutando o ya terminó.");

    const client = await prisma.mcpOAuthClient.findUnique({ where: { id: row.clientId }, select: { name: true } });
    let outcome: { error: string | null; resultado: string };
    try {
      outcome = await execute(row, client?.name ?? row.clientId);
    } catch (e) {
      outcome = { error: "Error inesperado al ejecutar la acción.", resultado: e instanceof Error ? e.message : "error" };
    }
    await prisma.mcpPendingAction.update({
      where: { id: accionId },
      data: { status: outcome.error ? "fallida" : "ejecutada", resultado: outcome.resultado },
    });
    return outcome.error ? failed(outcome.error) : result({ accionId, estado: "ejecutada", resultado: outcome.resultado });
  });
}
