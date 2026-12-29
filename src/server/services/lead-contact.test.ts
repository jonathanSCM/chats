import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ find: vi.fn(), upsert: vi.fn() }));
vi.mock("@/server/db/client", () => ({ prisma: { contact: { findMany: m.find, upsert: m.upsert } } }));
import { findOrCreateLeadContact } from "./lead-contact";

const add = (phone: string) => findOrCreateLeadContact({ organizationId: "org", phone, name: " Ana ", source: "Manual" });
beforeEach(() => {
  vi.clearAllMocks();
  m.find.mockResolvedValue([]);
  m.upsert.mockResolvedValue({ id: "nuevo" });
});

it("guarda el teléfono como lo manda WhatsApp", async () => {
  await add("+51 999-888-777");
  expect(m.upsert.mock.calls[0][0].create).toMatchObject({ phone: "51999888777", fullName: "Ana" });
});

it("no duplica al cliente cargado antes con otro formato, y prefiere el que ya tiene el número de WhatsApp", async () => {
  m.find.mockResolvedValue([{ id: "viejo", phone: "+51999888777" }]);
  expect(await add("51999888777")).toEqual({ id: "viejo" });
  m.find.mockResolvedValue([{ id: "viejo", phone: "+51999888777" }, { id: "whatsapp", phone: "51999888777" }]);
  expect(await add("+51999888777")).toEqual({ id: "whatsapp" });
  expect(m.upsert).not.toHaveBeenCalled();
});
