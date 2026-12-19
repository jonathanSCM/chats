import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  opportunities: vi.fn(), opportunity: vi.fn(), meetings: vi.fn(), meeting: vi.fn(),
  conversation: vi.fn(), messages: vi.fn(), contacts: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: {
  opportunity: { findMany: db.opportunities, findFirst: db.opportunity },
  meeting: { findMany: db.meetings, findFirst: db.meeting },
  conversation: { findFirst: db.conversation },
  message: { findMany: db.messages },
  contact: { findMany: db.contacts },
} }));
import { serveCrmMcp } from "./http";

beforeEach(() => vi.resetAllMocks());

async function connect() {
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    fetch: async (input, init) => serveCrmMcp(["org-test"], new Request(input, init)),
  });
  await client.connect(transport);
  return client;
}

describe("MCP CRM por HTTP", () => {
  it("publica las herramientas y consulta oportunidades de la organización", async () => {
    db.opportunities.mockResolvedValue([]);
    const client = await connect();
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual(expect.arrayContaining([
        "proponer_actualizacion_decisor", "buscar_oportunidades", "listar_contactos",
        "obtener_contacto", "listar_conversaciones", "listar_mensajes", "listar_actividades",
        "obtener_actividad", "buscar_base_conocimiento", "consultar_agenda",
      ]));
      await client.callTool({ name: "listar_oportunidades", arguments: { limit: 10 } });
      expect(db.opportunities).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ organizationId: "org-test", archivedAt: null }), take: 11,
      }));
    } finally { await client.close(); }
  });

  it("busca oportunidades con filtros y pagina los resultados", async () => {
    const date = new Date("2026-01-01T00:00:00Z");
    const row = { id: "a", title: "Proyecto", contactId: "c", assignedToId: null,
      priority: null, estimatedValue: null, currency: "USD", nextAction: null,
      nextActionAt: null, updatedAt: date, stage: { label: "Nuevo" } };
    db.opportunities.mockResolvedValue([row, { ...row, id: "b" }]);
    const client = await connect();
    try {
      const response = await client.callTool({ name: "buscar_oportunidades",
        arguments: { busqueda: "Proyecto", etapa: "Nuevo", limit: 1 } });
      expect(db.opportunities).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ organizationId: "org-test", archivedAt: null }),
        take: 2,
      }));
      expect(JSON.stringify(response)).toContain("nextCursor");
      expect(JSON.stringify(response)).toContain("Proyecto");
    } finally { await client.close(); }
  });

  it("no consulta mensajes si la conversación no existe en la organización", async () => {
    db.conversation.mockResolvedValue(null);
    const client = await connect();
    try {
      const response = await client.callTool({ name: "listar_mensajes", arguments: { conversacionId: "c" } });
      expect(response.isError).toBe(true);
      expect(db.conversation).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: "c", bot: { organizationId: "org-test" } },
      }));
      expect(db.messages).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it("rechaza intervalos de agenda invertidos", async () => {
    const client = await connect();
    try {
      const response = await client.callTool({ name: "consultar_agenda", arguments: {
        desde: "2026-02-01T00:00:00Z", hasta: "2026-01-01T00:00:00Z",
      } });
      expect(response.isError).toBe(true);
      expect(db.meetings).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it("propone el decisor sin modificar la ficha", async () => {
    db.meeting.mockResolvedValue({ opportunityId: "opp", opportunity: { authorityLevel: null }, aiSummaryData: {
      resumen: "Reunión", puntosClave: [], decisiones: [], proximosPasos: [],
      informacionComercial: { necesidad: null, dolor: null, presupuesto: null, decisor: "Ana, directora",
        urgencia: null, objeciones: [], acuerdos: [] },
    } });
    const client = await connect();
    try {
      const response = await client.callTool({ name: "proponer_actualizacion_decisor", arguments: { id: "meeting" } });
      expect(db.meeting).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "meeting", organizationId: "org-test" } }));
      expect(JSON.stringify(response)).toContain("Ana, directora");
      expect(JSON.stringify(response)).toContain("requiereAprobacion");
    } finally { await client.close(); }
  });
});
