import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  db: {
    landingVisit: { upsert: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    landingSite: { update: vi.fn(), findUnique: vi.fn() },
    message: { findFirst: vi.fn() },
    company: { findFirst: vi.fn(), create: vi.fn() },
    contact: { findUnique: vi.fn(), update: vi.fn(), upsert: vi.fn() },
    conversation: { findUnique: vi.fn(), count: vi.fn() },
    opportunity: { findFirst: vi.fn(), create: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
  },
  assign: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: m.db }));
vi.mock("@/server/services/pipeline", () => ({
  getOrgStages: async () => [],
  defaultEntryStage: () => ({ id: "etapa1" }),
}));
vi.mock("@/server/services/lead-assignment", () => ({ autoAssignLead: m.assign }));

import { landingPayloadSchema, normalizeOrigin } from "@/lib/landing-payload";
import { extractLandingRef, originSummary } from "@/lib/landing-origin";
import { buildLandingReport, type LandingVisitRow } from "@/lib/landing-report";
import { ingestLandingLead, linkLandingVisit } from "./landing-leads";
import { OPTIONS, POST } from "@/app/api/public/landing/v1/leads/route";

const site = { id: "s1", organizationId: "org" };
const body = {
  siteKey: "lp_x",
  type: "form",
  ref: "A1B2C3D4",
  attribution: { gclid: "G1", utm_campaign: "software", utm_term: "software a medida", utm_content: "{creative}" },
  lead: { name: "Ana", company: "Acme", activity: "Ventas", phone: "+51 999 888 777", email: "ana@acme.pe", need: "CRM" },
  consent: { dataProcessing: true, ads: "granted" },
  website: "",
};
const parse = (extra: object = {}) => landingPayloadSchema.parse({ ...body, ...extra });
const stored = {
  id: "v1",
  organizationId: "org",
  phone: "51999888777",
  name: "Ana",
  company: "Acme",
  email: "ana@acme.pe",
  activity: "Ventas",
  need: "CRM",
  gclid: "G1",
  contactId: null,
  conversationId: null,
  createdContact: false,
  createdAt: new Date("2026-11-28T10:00:00Z"),
};

beforeEach(() => {
  vi.resetAllMocks();
  m.db.landingVisit.upsert.mockResolvedValue(stored);
  m.db.landingVisit.findUnique.mockResolvedValue(stored);
  m.db.landingVisit.updateMany.mockResolvedValue({ count: 1 });
  m.db.company.create.mockResolvedValue({ id: "emp1" });
  m.db.contact.upsert.mockResolvedValue({ id: "c-form" });
  m.db.conversation.findUnique.mockResolvedValue({ contactId: "c-chat", customerPhone: "51999888777", bot: { organizationId: "org" } });
});

describe("lectura de lo que envía la landing", () => {
  it("normaliza el Ref, descarta parámetros sin reemplazar y recorta textos largos", () => {
    const p = parse({ lead: { ...body.lead, need: "x".repeat(3000) } });
    expect(p.ref).toBe("a1b2c3d4");
    expect(p.attribution?.utm_content).toBeNull();
    expect(p.lead?.need).toHaveLength(1000);
  });

  it("rechaza un Ref con otro formato", () => {
    expect(landingPayloadSchema.safeParse({ ...body, ref: "abc" }).success).toBe(false);
  });

  it("encuentra el Ref dentro del mensaje de WhatsApp", () => {
    expect(extractLandingRef("Hola\nCorreo: a@b.pe\nRef: A1b2c3d4")).toBe("a1b2c3d4");
    expect(extractLandingRef("Ref: a1b2c3d4e5")).toBeNull();
    expect(extractLandingRef("mi preferencia: a1b2c3d4")).toBeNull();
    expect(extractLandingRef(null)).toBeNull();
  });

  it("acepta dominios escritos a mano y exige https fuera de la máquina local", () => {
    expect(normalizeOrigin("Landing-Software.proshop.lat/ruta")).toBe("https://landing-software.proshop.lat");
    expect(normalizeOrigin("http://localhost:5500")).toBe("http://localhost:5500");
    expect(normalizeOrigin("http://proshop.lat")).toBeNull();
    expect(normalizeOrigin("nada")).toBeNull();
  });

  it("resume el origen para el equipo", () => {
    expect(originSummary({ gclid: "x", utmCampaign: "soft", utmTerm: "crm" })).toBe("Google Ads · soft · «crm»");
    expect(originSummary({})).toBe("Landing");
  });
});

describe("formulario de la landing", () => {
  it("crea el contacto y su tarjeta en Seguimiento", async () => {
    await ingestLandingLead(site, parse());
    expect(m.db.contact.upsert.mock.calls[0][0].create).toMatchObject({ phone: "51999888777", source: "Google Ads", companyId: "emp1" });
    expect(m.db.opportunity.create.mock.calls[0][0].data).toMatchObject({ contactId: "c-form", title: "Acme", stageId: "etapa1" });
  });

  it("no pisa los datos de un contacto que ya existe ni crea otra tarjeta si hay una abierta", async () => {
    m.db.contact.findUnique.mockResolvedValue({ id: "viejo", fullName: "Ana María", email: null, companyId: "otra", source: "Feria" });
    m.db.opportunity.findFirst.mockResolvedValue({ id: "op" });
    await ingestLandingLead(site, parse());
    expect(m.db.contact.update.mock.calls[0][0].data).toEqual({ email: "ana@acme.pe" });
    expect(m.db.opportunity.create).not.toHaveBeenCalled();
  });

  it("sin la casilla de datos no guarda nada personal", async () => {
    m.db.landingVisit.upsert.mockResolvedValue({ ...stored, phone: null });
    await ingestLandingLead(site, parse({ consent: { dataProcessing: false } }));
    const created = m.db.landingVisit.upsert.mock.calls[0][0].create;
    expect(created).not.toHaveProperty("phone");
    expect(created).not.toHaveProperty("email");
    expect(created).toMatchObject({ gclid: "G1" });
    expect(m.db.contact.upsert).not.toHaveBeenCalled();
  });

  it("el botón de WhatsApp solo guarda la visita", async () => {
    await ingestLandingLead(site, parse({ type: "whatsapp_click" }));
    expect(m.db.landingVisit.upsert.mock.calls[0][0].create).not.toHaveProperty("name");
    expect(m.db.contact.upsert).not.toHaveBeenCalled();
    expect(m.db.opportunity.create).not.toHaveBeenCalled();
  });

  it("si el WhatsApp llegó antes que el envío, los une", async () => {
    m.db.message.findFirst.mockResolvedValue({ conversationId: "chat1", content: "Ref: a1b2c3d4" });
    await ingestLandingLead(site, parse({ type: "whatsapp_click" }));
    expect(m.db.landingVisit.updateMany.mock.calls[0][0].data).toMatchObject({ conversationId: "chat1", matchedBy: "ref" });
  });
});

describe("unión con el chat de WhatsApp", () => {
  const contact = (source: string, createdAt = "2026-11-28T10:01:00Z") => ({ source, createdAt: new Date(createdAt), fullName: "A", email: "a@b.pe" });

  it("une por el Ref y marca el origen de un contacto nuevo", async () => {
    m.db.contact.findUnique.mockResolvedValue(contact("whatsapp"));
    m.db.opportunity.findFirst.mockResolvedValue({ id: "op" });
    await linkLandingVisit("chat1", "Hola\nRef: a1b2c3d4");
    expect(m.db.landingVisit.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "v1", conversationId: null },
      data: { conversationId: "chat1", contactId: "c-chat", matchedBy: "ref" },
    });
    expect(m.db.contact.update.mock.calls[0][0].data).toEqual({ source: "Google Ads" });
    expect(m.assign).toHaveBeenCalledWith({ conversationId: "chat1", opportunityId: "op" });
  });

  it("un cliente de antes conserva su origen", async () => {
    m.db.contact.findUnique.mockResolvedValue(contact("whatsapp", "2026-01-01T00:00:00Z"));
    await linkLandingVisit("chat1", "Ref: a1b2c3d4");
    expect(m.db.contact.update).not.toHaveBeenCalled();
  });

  it("sin Ref, une por el teléfono del formulario", async () => {
    m.db.landingVisit.findFirst.mockResolvedValue(stored);
    await linkLandingVisit("chat1", "hola");
    expect(m.db.landingVisit.findFirst.mock.calls[0][0].where).toMatchObject({ organizationId: "org", phone: "51999888777", conversationId: null });
    expect(m.db.landingVisit.updateMany.mock.calls[0][0].data.matchedBy).toBe("phone");
  });

  it("un Ref reenviado desde otro chat no le quita la visita a su dueño", async () => {
    m.db.landingVisit.findUnique.mockResolvedValue({ ...stored, conversationId: "otro" });
    await linkLandingVisit("chat1", "Ref: a1b2c3d4");
    expect(m.db.landingVisit.updateMany).not.toHaveBeenCalled();
  });

  it("si escribe desde otro número, la tarjeta del formulario pasa a quien conversa", async () => {
    m.db.landingVisit.findUnique.mockResolvedValue({ ...stored, contactId: "c-form", createdContact: true });
    m.db.conversation.count.mockResolvedValue(0);
    m.db.opportunity.count.mockResolvedValue(0);
    await linkLandingVisit("chat1", "Ref: a1b2c3d4");
    expect(m.db.opportunity.updateMany).toHaveBeenCalledWith({
      where: { contactId: "c-form", organizationId: "org" },
      data: { contactId: "c-chat" },
    });
  });

  it("un fallo de la base no tumba la recepción del mensaje", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.db.conversation.findUnique.mockRejectedValue(new Error("sin base"));
    await expect(linkLandingVisit("chat1", "hola")).resolves.toBeUndefined();
  });
});

describe("punto de recepción", () => {
  let ip = 0;
  const send = (payload: unknown, origin: string | null = "https://landing.pe") =>
    POST(
      new Request("https://crm/api/public/landing/v1/leads", {
        method: "POST",
        headers: { "x-forwarded-for": `10.0.0.${++ip}`, ...(origin ? { origin } : {}) },
        body: typeof payload === "string" ? payload : JSON.stringify(payload),
      }),
    );
  const found = (active: boolean, landingsEnabled: boolean) => ({
    ...site,
    active,
    allowedOrigins: ["https://landing.pe"],
    organization: { landingsEnabled },
  });
  const allow = () => m.db.landingSite.findUnique.mockResolvedValue(found(true, true));

  it("acepta desde un dominio autorizado y responde con CORS", async () => {
    allow();
    const res = await send(body);
    expect(res.status).toBe(202);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://landing.pe");
    expect(m.db.landingVisit.upsert).toHaveBeenCalled();
  });

  it("rechaza otro dominio, sin dominio, clave inexistente, pausada o función deshabilitada", async () => {
    allow();
    expect((await send(body, "https://otro.pe")).status).toBe(403);
    expect((await send(body, null)).status).toBe(403);
    m.db.landingSite.findUnique.mockResolvedValue(null);
    expect((await send(body)).status).toBe(403);
    m.db.landingSite.findUnique.mockResolvedValue(found(false, true));
    expect((await send(body)).status).toBe(403);
    m.db.landingSite.findUnique.mockResolvedValue(found(true, false));
    expect((await send(body)).status).toBe(403);
    expect(m.db.landingVisit.upsert).not.toHaveBeenCalled();
  });

  it("rechaza cuerpos inválidos o enormes", async () => {
    allow();
    expect((await send("no es json")).status).toBe(400);
    expect((await send({ ...body, type: "otro" })).status).toBe(400);
    expect((await send("x".repeat(20_000))).status).toBe(400);
  });

  it("el campo trampa se responde igual pero no se guarda", async () => {
    allow();
    expect((await send({ ...body, website: "spam.com" })).status).toBe(202);
    expect(m.db.landingVisit.upsert).not.toHaveBeenCalled();
  });

  it("limita los envíos por dirección y responde la consulta previa", async () => {
    allow();
    let last = 0;
    for (let i = 0; i < 31; i++) {
      last = (await POST(new Request("https://crm/x", { method: "POST", headers: { "x-forwarded-for": "9.9.9.9" }, body: "x" }))).status;
    }
    expect(last).toBe(429);
    expect(OPTIONS(new Request("https://crm/x", { method: "OPTIONS", headers: { origin: "https://landing.pe" } })).status).toBe(204);
  });
});

describe("reporte por campaña", () => {
  const visit = (contactId: string, extra: Partial<LandingVisitRow> = {}): LandingVisitRow => ({
    contactId,
    conversationId: "x",
    formAt: null,
    createdAt: new Date("2026-11-01"),
    gclid: "g",
    utmCampaign: "soft",
    utmTerm: "crm",
    ...extra,
  });

  it("cuenta cada cliente una vez, con sus cotizaciones y ventas", () => {
    const rows = buildLandingReport(
      [
        visit("a"),
        visit("a", { createdAt: new Date("2026-11-05"), utmCampaign: "otra" }),
        visit("b"),
        visit("c", { conversationId: null }), // pulsó el botón y no escribió
      ],
      [
        { contactId: "a", quoted: false, won: true, value: 500 },
        { contactId: "b", quoted: true, won: false, value: 900 },
      ],
    );
    expect(rows).toEqual([{ platform: "Google Ads", campaign: "soft", keyword: "crm", leads: 2, quoted: 2, won: 1, wonValue: 500 }]);
  });
});
