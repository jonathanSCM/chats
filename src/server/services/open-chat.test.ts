import { beforeEach, describe, expect, it, vi } from "vitest";

/** "Ir al chat" desde Seguimiento: abrirlo donde esté, explicar por qué no, o iniciarlo sin mandar dos veces. */
const m = vi.hoisted(() => ({
  contact: vi.fn(), chats: vi.fn(), members: vi.fn(), opportunities: vi.fn(), bots: vi.fn(),
  existing: vi.fn(), create: vi.fn(), lock: vi.fn(), send: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({
  prisma: {
    contact: { findFirst: m.contact },
    conversation: { findMany: m.chats },
    botMember: { findMany: m.members },
    opportunity: { findMany: m.opportunities },
    bot: { findMany: m.bots },
    whatsAppConnection: { findUnique: vi.fn().mockResolvedValue({ verified: true, phoneNumberId: "pn", accessToken: "t" }) },
    $transaction: (run: (tx: unknown) => unknown) => run({ $executeRaw: m.lock, conversation: { findFirst: m.existing, create: m.create } }),
  },
}));
vi.mock("@/lib/crypto", () => ({ decrypt: (v: string) => v }));
vi.mock("@/server/services/whatsapp", () => ({ sendTemplateMessage: m.send }));

import { resolveChat, startChat } from "./open-chat";

const seller = { organizationId: "org", userId: "u1", isAdmin: false };
const admin = { ...seller, isAdmin: true };
const chat = (over = {}) => ({
  id: "chat", botId: "b1", customerPhone: "51999888777", status: "OPEN", blocked: false, assignedToId: null, assignedTo: null, ...over,
});
const start = (viewer = admin, botId = "b1") =>
  startChat(viewer, { contactId: "c1", botId, template: { templateName: "hola", languageCode: "es", bodyParams: ["Ana"], renderedContent: "Hola Ana" } });

beforeEach(() => {
  vi.clearAllMocks();
  m.contact.mockResolvedValue({ id: "c1", fullName: "Ana", phone: "+51 999-888-777" });
  m.chats.mockResolvedValue([]);
  m.members.mockResolvedValue([{ botId: "b1" }]);
  m.opportunities.mockResolvedValue([]);
  m.bots.mockResolvedValue([{ id: "b1", name: "Perú" }]);
  m.existing.mockResolvedValue(null);
  m.create.mockResolvedValue({ id: "nuevo" });
  m.send.mockResolvedValue({ messageId: "wamid" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("resolveChat", () => {
  it("busca por contacto y por el número como lo guarda WhatsApp, aunque se haya cargado con + y espacios", async () => {
    m.chats.mockResolvedValue([chat()]);
    expect(await resolveChat(seller, "c1")).toMatchObject({ status: "open", conversationId: "chat", view: "active" });
    expect(m.chats.mock.calls[0][0].where).toMatchObject({
      bot: { organizationId: "org" },
      OR: [{ contactId: "c1" }, { customerPhone: { in: ["+51 999-888-777", "51999888777"] } }],
    });
  });

  it("abre los archivados y bloqueados en su pestaña, pero prefiere uno activo", async () => {
    m.chats.mockResolvedValue([chat({ status: "CLOSED" })]);
    expect(await resolveChat(admin, "c1")).toMatchObject({ view: "archived" });
    m.chats.mockResolvedValue([chat({ blocked: true })]);
    expect(await resolveChat(admin, "c1")).toMatchObject({ view: "blocked" });
    m.chats.mockResolvedValue([chat({ id: "viejo", status: "CLOSED" }), chat({ id: "activo" })]);
    expect(await resolveChat(admin, "c1")).toMatchObject({ conversationId: "activo", view: "active" });
  });

  it("si lo atiende otro o es de otra cuenta, lo explica; el administrador sí entra", async () => {
    m.chats.mockResolvedValue([chat({ assignedToId: "u2", assignedTo: { name: "Luis", email: "l@x" } })]);
    expect(await resolveChat(seller, "c1")).toMatchObject({ status: "unavailable", reason: expect.stringContaining("Luis") });
    expect(await resolveChat(admin, "c1")).toMatchObject({ status: "open" });
    // De una cuenta ajena no se dice quién lo atiende.
    m.chats.mockResolvedValue([chat({ botId: "b2", assignedToId: "u2", assignedTo: { name: "Luis", email: "l@x" } })]);
    const other = await resolveChat(seller, "c1");
    expect(other).toMatchObject({ status: "unavailable", reason: expect.stringContaining("no tienes acceso") });
    expect(JSON.stringify(other)).not.toContain("Luis");
  });

  it("sin chat ofrece iniciarlo solo si se puede", async () => {
    expect(await resolveChat(seller, "c1")).toMatchObject({ status: "new", accounts: [{ id: "b1", name: "Perú" }] });
    m.opportunities.mockResolvedValue([{ assignedToId: "u2", assignedTo: { name: "Luis", email: "l@x" } }]);
    expect(await resolveChat(seller, "c1")).toMatchObject({ status: "unavailable", reason: expect.stringContaining("Luis") });
    expect(await resolveChat(admin, "c1")).toMatchObject({ status: "new" });
    m.bots.mockResolvedValue([]);
    expect(await resolveChat(admin, "c1")).toMatchObject({ status: "unavailable" });
    m.contact.mockResolvedValue({ id: "c1", fullName: "Ana", phone: "999" });
    expect(await resolveChat(admin, "c1")).toMatchObject({ status: "unavailable", reason: expect.stringContaining("código de país") });
  });

  it("un cliente de otra organización no existe", async () => {
    m.contact.mockResolvedValue(null);
    expect(await resolveChat(admin, "ajeno")).toBeNull();
    expect(m.contact.mock.calls[0][0].where).toEqual({ id: "ajeno", organizationId: "org" });
  });
});

describe("startChat", () => {
  it("manda la plantilla y crea el chat a nombre de quien lo inició, con el número que devuelve WhatsApp", async () => {
    m.send.mockResolvedValue({ messageId: "wamid", waId: "51999888777" });
    expect(await start(seller)).toEqual({ error: null, conversationId: "nuevo" });
    expect(m.send.mock.calls[0][0]).toMatchObject({ to: "51999888777", templateName: "hola", bodyParams: ["Ana"] });
    expect(m.create.mock.calls[0][0].data).toMatchObject({
      botId: "b1", contactId: "c1", customerPhone: "51999888777", assignedToId: "u1", botPaused: true,
      messages: { create: { role: "STAFF", content: "Hola Ana", externalId: "wamid" } },
    });
  });

  it("si otro clic ya lo creó, lo abre sin mandar de nuevo", async () => {
    m.existing.mockResolvedValue({ id: "ya" });
    expect(await start()).toEqual({ error: null, conversationId: "ya" });
    expect(m.lock.mock.invocationCallOrder[0]).toBeLessThan(m.existing.mock.invocationCallOrder[0]);
    expect(m.send).not.toHaveBeenCalled();
  });

  it("si WhatsApp lo rechaza no queda un chat vacío", async () => {
    m.send.mockRejectedValue(new Error("131026"));
    expect((await start()).error).toMatch(/WhatsApp no aceptó/);
    expect(m.create).not.toHaveBeenCalled();
  });

  it("no manda nada desde una cuenta ajena ni a un cliente que ya atiende otro", async () => {
    expect((await start(seller, "b2")).error).toMatch(/No tienes acceso/);
    m.chats.mockResolvedValue([chat({ assignedToId: "u2", assignedTo: { name: "Luis", email: "l@x" } })]);
    expect((await start(seller)).error).toContain("Luis");
    expect(m.send).not.toHaveBeenCalled();
  });
});
