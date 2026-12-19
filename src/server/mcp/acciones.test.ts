import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  meetingFind: vi.fn(), pendingCreate: vi.fn(), pendingFind: vi.fn(), pendingUpdateMany: vi.fn(), pendingUpdate: vi.fn(), clientFind: vi.fn(),
  cancel: vi.fn(), reschedule: vi.fn(), convFind: vi.fn(), msgFind: vi.fn(), send: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: {
  meeting: { findUnique: db.meetingFind },
  mcpPendingAction: { create: db.pendingCreate, findUnique: db.pendingFind, updateMany: db.pendingUpdateMany, update: db.pendingUpdate },
  mcpOAuthClient: { findUnique: db.clientFind },
  conversation: { findUnique: db.convFind },
  message: { findFirst: db.msgFind },
} }));
vi.mock("@/server/services/meeting-actions", () => ({
  cancelMeetingFor: db.cancel,
  rescheduleMeetingFor: db.reschedule,
  canActOnOpportunity: () => true,
}));
vi.mock("@/server/services/inbox-send", () => ({ sendStaffMessageFor: db.send, VENTANA_WHATSAPP_MS: 24 * 60 * 60 * 1000 }));
import { serveCrmMcp } from "./http";

const future = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();
beforeEach(() => {
  vi.resetAllMocks();
  db.meetingFind.mockResolvedValue({ id: "m1", organizationId: "org1", title: "Demo", scheduledAt: new Date(future), status: "SCHEDULED", opportunity: { assignedToId: "u1" } });
  db.clientFind.mockResolvedValue({ name: "Claude" });
});

async function connect(acciones: boolean, userId = "u1") {
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    fetch: async (input, init) => serveCrmMcp(["org1"], new Request(input, init), { userId, clientId: "c1", acciones }),
  });
  await client.connect(transport);
  return client;
}
const text = (r: unknown) => JSON.parse(((r as { content: { text: string }[] }).content)[0].text);

describe("acciones del MCP", () => {
  it("sin permiso de acciones no se publican las herramientas que cambian datos", async () => {
    const client = await connect(false);
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).not.toContain("proponer_cancelar_cita");
      expect(names).not.toContain("confirmar_accion");
    } finally { await client.close(); }
  });

  it("proponer no cambia nada y deja una acción pendiente de confirmar", async () => {
    const client = await connect(true);
    try {
      db.pendingCreate.mockResolvedValue({});
      const r = await client.callTool({ name: "proponer_cancelar_cita", arguments: { meetingId: "m1" } });
      expect(text(r).accionId).toMatch(/^acc_/);
      expect(db.cancel).not.toHaveBeenCalled();
      expect(db.pendingCreate.mock.calls[0][0].data).toMatchObject({ tipo: "cancelar_cita", userId: "u1", organizationId: "org1" });
    } finally { await client.close(); }
  });

  it("no propone cambios sobre una reunión de otra organización", async () => {
    const client = await connect(true);
    try {
      db.meetingFind.mockResolvedValue({ id: "m1", organizationId: "otra", title: "x", scheduledAt: new Date(future), status: "SCHEDULED", opportunity: null });
      const r = await client.callTool({ name: "proponer_cancelar_cita", arguments: { meetingId: "m1" } });
      expect(r.isError).toBe(true);
      expect(db.pendingCreate).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it("confirmar ejecuta una sola vez y solo para quien la propuso", async () => {
    const client = await connect(true, "u1");
    try {
      db.pendingFind.mockResolvedValue({ id: "a1", tipo: "cancelar_cita", payload: { meetingId: "m1" }, userId: "u1", clientId: "c1", organizationId: "org1", status: "pendiente", expiresAt: new Date(Date.now() + 60_000) });
      db.pendingUpdateMany.mockResolvedValueOnce({ count: 1 });
      db.cancel.mockResolvedValue({ error: null });
      const ok = await client.callTool({ name: "confirmar_accion", arguments: { accionId: "a1" } });
      expect(ok.isError).toBeFalsy();
      expect(db.cancel.mock.calls[0][1]).toBe("m1");
      expect(db.cancel.mock.calls[0][0]).toMatchObject({ via: { channel: "mcp", client: "Claude" } });

      db.pendingUpdateMany.mockResolvedValueOnce({ count: 0 });
      const again = await client.callTool({ name: "confirmar_accion", arguments: { accionId: "a1" } });
      expect(again.isError).toBe(true);
      expect(db.cancel).toHaveBeenCalledTimes(1);
    } finally { await client.close(); }
  });

  it("otro usuario no puede confirmar una acción ajena", async () => {
    const client = await connect(true, "u2");
    try {
      db.pendingFind.mockResolvedValue({ id: "a1", tipo: "cancelar_cita", payload: { meetingId: "m1" }, userId: "u1", clientId: "c1", organizationId: "org1", status: "pendiente", expiresAt: new Date(Date.now() + 60_000) });
      const r = await client.callTool({ name: "confirmar_accion", arguments: { accionId: "a1" } });
      expect(r.isError).toBe(true);
      expect(db.cancel).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it("una acción vencida no se ejecuta", async () => {
    const client = await connect(true, "u1");
    try {
      db.pendingFind.mockResolvedValue({ id: "a1", tipo: "cancelar_cita", payload: { meetingId: "m1" }, userId: "u1", clientId: "c1", organizationId: "org1", status: "pendiente", expiresAt: new Date(Date.now() - 1) });
      const r = await client.callTool({ name: "confirmar_accion", arguments: { accionId: "a1" } });
      expect(r.isError).toBe(true);
      expect(db.cancel).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });
});

describe("enviar mensajes desde el MCP", () => {
  const conv = { id: "c1", blocked: false, customerName: "Ana", customerPhone: "51999", bot: { organizationId: "org1" } };

  it("propone el envío con el texto exacto y no envía nada", async () => {
    const client = await connect(true);
    try {
      db.convFind.mockResolvedValue(conv);
      db.msgFind.mockResolvedValue({ createdAt: new Date(Date.now() - 3600_000) });
      db.pendingCreate.mockResolvedValue({});
      const r = await client.callTool({ name: "proponer_enviar_mensaje", arguments: { conversationId: "c1", texto: "Hola Ana" } });
      expect(text(r).resumen).toContain("Hola Ana");
      expect(db.send).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it("no propone un envío fuera de las 24 horas", async () => {
    const client = await connect(true);
    try {
      db.convFind.mockResolvedValue(conv);
      db.msgFind.mockResolvedValue({ createdAt: new Date(Date.now() - 3 * 24 * 3600_000) });
      const r = await client.callTool({ name: "proponer_enviar_mensaje", arguments: { conversationId: "c1", texto: "Hola" } });
      expect(r.isError).toBe(true);
      expect(db.pendingCreate).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });
});
