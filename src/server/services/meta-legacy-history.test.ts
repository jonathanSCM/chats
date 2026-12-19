import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ assets: vi.fn(), update: vi.fn() }));
vi.mock("@/server/db/client", () => ({
  prisma: { metaAdAsset: { findMany: m.assets }, adSpendSnapshot: { updateMany: m.update } },
}));
import { associateLegacySpend } from "./meta-legacy-history";

beforeEach(() => vi.resetAllMocks());

describe("asociación del histórico de Meta", () => {
  it("solo asocia anuncios confirmados de la organización y deja intactas las filas ya asignadas", async () => {
    m.assets.mockResolvedValue([{ externalId: "123" }, { externalId: "456" }]);
    await associateLegacySpend("org", "act_789");
    expect(m.assets).toHaveBeenCalledWith({
      where: { organizationId: "org", adAccountId: "789", kind: "ad" },
      select: { externalId: true },
    });
    expect(m.update).toHaveBeenCalledWith({
      where: { organizationId: "org", adAccountId: null, adId: { in: ["123", "456"] } },
      data: { adAccountId: "789" },
    });
  });

  it("no asigna datos sin anuncios confirmados", async () => {
    m.assets.mockResolvedValue([]);
    await associateLegacySpend("org", "789");
    expect(m.update).not.toHaveBeenCalled();
  });

  it("rechaza una cuenta inválida antes de consultar", async () => {
    await expect(associateLegacySpend("org", "unknown")).rejects.toThrow();
    expect(m.assets).not.toHaveBeenCalled();
  });
});
