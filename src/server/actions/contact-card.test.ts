import { beforeEach, describe, expect, it, vi } from "vitest";

/** Ficha del cliente: editable sin conversación, sin borrar campos que un formulario no trae. */
const m = vi.hoisted(() => ({
  find: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  chats: vi.fn(),
  company: vi.fn(),
  newCompany: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/db/client", () => ({
  prisma: {
    contact: { findUnique: m.find, findFirst: m.findFirst, update: m.update },
    conversation: { count: m.chats },
    company: { findFirst: m.company, create: m.newCompany },
  },
}));
vi.mock("@/server/auth/guards", () => ({ requireSession: async () => ({ user: { id: "u1", organizationId: "org" } }) }));
vi.mock("@/server/services/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/media-storage", () => ({ deleteMediaFile: vi.fn() }));
vi.mock("@/lib/crypto", () => ({ decrypt: (v: string) => v }));
vi.mock("@/server/services/meta-ads", () => ({ resolveAdInsights: vi.fn() }));

import { updateContactAction } from "./conversation-panel";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const save = (fields: Record<string, string>) => updateContactAction("c1", { error: null }, form(fields));
const saved = () => m.update.mock.calls[0][0].data;

beforeEach(() => {
  vi.clearAllMocks();
  m.find.mockResolvedValue({ id: "c1", organizationId: "org", phone: "51999888777" });
  m.findFirst.mockResolvedValue(null);
  m.chats.mockResolvedValue(0);
  m.company.mockResolvedValue(null);
  m.newCompany.mockResolvedValue({ id: "emp1" });
});

describe("ficha del cliente", () => {
  it("guarda empresa, origen y país de un lead cargado a mano", async () => {
    expect((await save({ fullName: "Ana", company: "Acme", country: "Perú", source: "Feria" })).error).toBeNull();
    expect(saved()).toMatchObject({ fullName: "Ana", companyId: "emp1", country: "Perú", source: "Feria" });
    expect(saved()).not.toHaveProperty("phone");
  });

  it("un formulario sin país ni origen (el del chat) no los borra", async () => {
    await save({ fullName: "Ana" });
    expect(saved()).not.toHaveProperty("country");
    expect(saved()).not.toHaveProperty("source");
  });

  it("corrige el teléfono solo sin chat, en formato de solo dígitos", async () => {
    await save({ phone: "+51 911-222-333" });
    expect(saved().phone).toBe("51911222333");
  });

  it("no cambia el teléfono si hay chat, si ya lo usa otro o si no es válido", async () => {
    m.chats.mockResolvedValueOnce(1);
    expect((await save({ phone: "51911222333" })).error).toMatch(/chat de WhatsApp/);
    m.findFirst.mockResolvedValueOnce({ id: "otro" });
    expect((await save({ phone: "51911222333" })).error).toMatch(/otro contacto/);
    expect((await save({ phone: "123" })).error).toMatch(/válido/);
    expect(m.update).not.toHaveBeenCalled();
  });

  it("dejar el mismo número escrito de otra forma no cuenta como cambio", async () => {
    m.chats.mockResolvedValue(3);
    expect((await save({ phone: "+51 999 888 777" })).error).toBeNull();
    expect(saved()).not.toHaveProperty("phone");
  });

  it("guarda el RUC / NIT, lo borra si se deja vacío y no lo toca si el formulario no lo trae", async () => {
    await save({ taxId: " 20123456789 " });
    await save({ taxId: "900.123.456-7" });
    await save({ taxId: "" });
    await save({ fullName: "Ana" });
    const [ruc, nit, vacio, sinCampo] = m.update.mock.calls.map((call) => call[0].data);
    expect(ruc.taxId).toBe("20123456789");
    expect(nit.taxId).toBe("900.123.456-7");
    expect(vacio.taxId).toBeNull();
    expect(sinCampo).not.toHaveProperty("taxId");
  });

  it("rechaza un RUC / NIT con símbolos raros o demasiado largo", async () => {
    expect((await save({ taxId: "<b>20</b>" })).error).toMatch(/RUC \/ NIT/);
    expect((await save({ taxId: "1".repeat(31) })).error).toMatch(/largo/);
    expect(m.update).not.toHaveBeenCalled();
  });

  it("no toca contactos de otra organización", async () => {
    m.find.mockResolvedValue({ id: "c1", organizationId: "otra", phone: "1" });
    expect((await save({ fullName: "X" })).error).toMatch(/no encontrado/);
    expect(m.update).not.toHaveBeenCalled();
  });
});
