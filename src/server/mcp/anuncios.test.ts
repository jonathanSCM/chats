import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Origen publicitario en la conexión de Claude: qué anuncio trajo a cada chat, sin repetir ni filtrar datos crudos. */
const db = vi.hoisted(() => ({ conversations: vi.fn(), contact: vi.fn(), assets: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: {
  conversation: { findMany: db.conversations },
  contact: { findFirst: db.contact },
  metaAdAsset: { findMany: db.assets },
} }));
import { serveCrmMcp } from "./http";

const day = (n: number) => new Date(Date.UTC(2026, 11, n));
const referral = (over: object = {}) => ({
  sourceId: "111", sourceType: "ad", sourceUrl: "https://fb.me/x", headline: "Agentes IA", body: "Escríbenos",
  mediaUrl: "https://meta/imagen", ctwaClid: "clic-secreto", ...over,
});
const touch = (n: number, json: object, over: object = {}) => ({
  sourceId: "111", sourceType: "ad", sourceUrl: "https://fb.me/x", referralJson: json, capturedAt: day(n),
  campaignId: null, campaignName: null, adsetId: null, adsetName: null, adId: "111", adName: null, ...over,
});
const chat = (over: object = {}) => ({
  id: "chat", customerName: "Ana", customerPhone: "51900", status: "OPEN", contactId: "c", assignedToId: null,
  botMemory: null, lastMessageAt: day(20), adReferral: false, adReferralAt: null, adReferralData: null,
  metaAttributionTouches: [], ...over,
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), {
    fetch: async (input, init) => serveCrmMcp(["org-test"], new Request(input, init)),
  }));
  try {
    const response = (await client.callTool({ name, arguments: args })) as { content: { text: string }[] };
    return JSON.parse(response.content[0].text);
  } finally { await client.close(); }
}

beforeEach(() => {
  vi.resetAllMocks();
  db.assets.mockResolvedValue([]);
});

describe("origen publicitario en el MCP", () => {
  it("dice de qué anuncio vino el chat, sin publicar el aviso crudo de Meta", async () => {
    const json = referral({ adName: "Video 1", campaignId: "9", campaignName: "Navidad", adsetId: "5", adsetName: "Lima" });
    db.conversations.mockResolvedValue([chat({ adReferral: true, adReferralAt: day(1), adReferralData: json, metaAttributionTouches: [touch(1, json)] })]);
    const { data } = await call("listar_conversaciones");
    expect(data[0]).toMatchObject({ id: "chat", vinoDeAnuncio: true, anuncios: [{
      anuncioId: "111", anuncio: "Video 1", campaniaId: "9", campania: "Navidad", conjunto: "Lima", titulo: "Agentes IA", fecha: day(1).toISOString(),
    }] });
    expect(JSON.stringify(data)).not.toMatch(/clic-secreto|adReferralData|referralJson/);
  });

  it("un chat viejo, sin historial de atribución, usa el dato guardado en el chat", async () => {
    db.conversations.mockResolvedValue([chat({ adReferral: true, adReferralAt: day(1), adReferralData: referral() })]);
    const { data } = await call("listar_conversaciones");
    expect(data[0].anuncios).toHaveLength(1);
    expect(data[0].anuncios[0]).toMatchObject({ anuncioId: "111", titulo: "Agentes IA" });
  });

  it("el mismo anuncio tocado dos veces sale una vez, con la primera fecha; otro anuncio sale aparte", async () => {
    db.conversations.mockResolvedValue([chat({ adReferral: true, adReferralAt: day(3), adReferralData: referral(), metaAttributionTouches: [
      touch(3, referral()), touch(8, referral(), { adName: "Video 1" }), touch(9, referral({ sourceId: "222" }), { sourceId: "222", adId: "222" }),
    ] })]);
    const { data } = await call("listar_conversaciones");
    expect(data[0].anuncios.map((a: { anuncioId: string }) => a.anuncioId)).toEqual(["111", "222"]);
    expect(data[0].anuncios[0]).toMatchObject({ anuncio: "Video 1", fecha: day(3).toISOString() });
  });

  it("completa los nombres que faltaban con el catálogo de anuncios de la misma organización", async () => {
    db.conversations.mockResolvedValue([chat({ adReferral: true, adReferralAt: day(1), adReferralData: referral() })]);
    db.assets.mockResolvedValueOnce([{ kind: "ad", externalId: "111", name: "Video 1", campaignId: "9", adsetId: "5" }])
      .mockResolvedValueOnce([{ kind: "campaign", externalId: "9", name: "Navidad" }, { kind: "adset", externalId: "5", name: "Lima" }]);
    const { data } = await call("listar_conversaciones");
    expect(data[0].anuncios[0]).toMatchObject({ anuncio: "Video 1", campania: "Navidad", conjunto: "Lima" });
    for (const [query] of db.assets.mock.calls) expect(query.where.organizationId).toBe("org-test");
  });

  it("distingue un chat orgánico de uno marcado a mano como venido de un anuncio", async () => {
    db.conversations.mockResolvedValue([chat({ id: "a" }), chat({ id: "b", adReferral: true, adReferralAt: day(1) })]);
    const { data } = await call("listar_conversaciones");
    expect(data[0]).toMatchObject({ id: "a", vinoDeAnuncio: false, anuncios: [] });
    expect(data[1]).toMatchObject({ id: "b", vinoDeAnuncio: true, anuncios: [] });
    expect(db.assets).not.toHaveBeenCalled();
  });

  it("soloAnuncios filtra en la consulta, y sin pedirlo no cambia nada", async () => {
    db.conversations.mockResolvedValue([]);
    await call("listar_conversaciones", { soloAnuncios: true });
    expect(db.conversations.mock.calls[0][0].where).toMatchObject({ adReferral: true, bot: { organizationId: "org-test" } });
    await call("listar_conversaciones");
    expect(db.conversations.mock.calls[1][0].where).not.toHaveProperty("adReferral");
  });

  it("la ficha de un contacto junta los anuncios de todos sus chats y trae el RUC / NIT", async () => {
    db.contact.mockResolvedValue({ id: "c", fullName: "Ana", taxId: "20123456789", conversations: [
      chat({ adReferral: true, adReferralAt: day(5), adReferralData: referral({ sourceId: "222" }) }),
      chat({ adReferral: true, adReferralAt: day(2), adReferralData: referral() }),
    ] });
    const contact = await call("obtener_contacto", { id: "c" });
    expect(contact).toMatchObject({ id: "c", taxId: "20123456789", vinoDeAnuncio: true });
    expect(contact.anuncios.map((a: { anuncioId: string }) => a.anuncioId)).toEqual(["111", "222"]);
    expect(contact).not.toHaveProperty("conversations");
  });
});
