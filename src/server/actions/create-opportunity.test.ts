import { beforeEach, describe, expect, it, vi } from "vitest";

/** Agregar a seguimiento: reintentar tras una respuesta perdida abre la misma tarjeta, no falla ni duplica. */
const m = vi.hoisted(() => ({
  lock: vi.fn(),
  open: vi.fn(),
  create: vi.fn(),
  role: { value: "MEMBER" },
  stages: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/db/client", () => ({
  prisma: {
    contact: { findUnique: async () => ({ id: "c1", organizationId: "org" }) },
    $transaction: async (run: (tx: unknown) => unknown) =>
      run({ $executeRaw: m.lock, opportunity: { findFirst: m.open, create: m.create } }),
  },
}));
vi.mock("@/server/auth/guards", () => ({
  requireSession: async () => ({ user: { id: "u1", organizationId: "org", role: m.role.value } }),
}));
vi.mock("@/server/services/audit", () => ({ audit: vi.fn() }));
vi.mock("@/server/services/pipeline", () => ({
  getOrgStages: m.stages,
  defaultEntryStage: (stages: unknown[]) => stages[0],
}));
vi.mock("@/server/jobs", () => ({ enqueue: vi.fn() }));
vi.mock("@/server/integrations/events", () => ({ emitIntegrationEvent: vi.fn(), eventIds: vi.fn() }));

import { createOpportunityAction } from "./crm";

const add = () => {
  const data = new FormData();
  data.set("contactId", "c1");
  data.set("title", "Ana — sistema");
  return createOpportunityAction({ error: null }, data);
};
const existing = (over: object = {}) => ({
  id: "o1",
  title: "Ana — sistema",
  createdAt: new Date(),
  assignedToId: "u1",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.role.value = "MEMBER";
  m.open.mockResolvedValue(null);
  m.stages.mockResolvedValue([{ id: "s1", label: "Nuevo" }]);
  m.create.mockResolvedValue({ id: "o1", title: "Ana — sistema" });
});

describe("agregar a seguimiento", () => {
  it("crea la tarjeta, tomando antes el turno del cliente", async () => {
    expect(await add()).toMatchObject({ error: null, opportunityId: "o1" });
    expect(m.lock.mock.invocationCallOrder[0]).toBeLessThan(m.open.mock.invocationCallOrder[0]);
    expect(m.create.mock.calls[0][0].data).toMatchObject({ stageId: "s1", assignedToId: "u1" });
  });

  it("el mismo pedido repetido abre la tarjeta que ya se había creado", async () => {
    m.open.mockResolvedValue(existing());
    expect(await add()).toMatchObject({ error: null, opportunityId: "o1" });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("si la abierta es otra, vieja o de otro vendedor, avisa como siempre", async () => {
    for (const over of [{ title: "Otra" }, { createdAt: new Date(Date.now() - 3_600_000) }, { assignedToId: "u2" }]) {
      m.open.mockResolvedValue(existing(over));
      const result = await add();
      expect(result.error).toMatch(/ya tiene una oportunidad abierta/);
      expect(result.opportunityId).toBeUndefined();
    }
    expect(m.create).not.toHaveBeenCalled();
  });

  it("sin etapas configuradas no crea nada", async () => {
    m.stages.mockResolvedValue([]);
    expect((await add()).error).toMatch(/etapas/);
    expect(m.create).not.toHaveBeenCalled();
  });
});
