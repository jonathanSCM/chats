import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ touches: vi.fn(), assets: vi.fn(), update: vi.fn() }));
vi.mock("@/server/db/client", () => ({
  prisma: {
    metaAttributionTouch: { findMany: m.touches, updateMany: m.update },
    metaAdAsset: { findMany: m.assets },
  },
}));
vi.mock("@/server/services/meta-ads", () => ({ resolveAdInfo: vi.fn() }));
vi.mock("@/server/jobs/queue", () => ({ enqueue: vi.fn() }));
import { reconcileMetaAttribution } from "./meta-attribution";

beforeEach(() => vi.resetAllMocks());

describe("atribución histórica", () => {
  it("solo confirma anuncios presentes en el inventario de esa cuenta", async () => {
    m.touches.mockResolvedValue([
      { id: "known", sourceId: "123", opportunityId: null },
      { id: "unknown", sourceId: "456", opportunityId: null },
    ]);
    m.assets.mockResolvedValue([{ externalId: "123", name: "Anuncio", campaignId: "c", adsetId: null }]);
    m.update.mockResolvedValue({ count: 1 });
    await reconcileMetaAttribution("org", "789");
    expect(m.assets).toHaveBeenCalledWith(expect.objectContaining({
      where: { organizationId: "org", adAccountId: "789", kind: "ad", externalId: { in: ["123", "456"] } },
    }));
    expect(m.update).toHaveBeenCalledTimes(1);
    expect(m.update).toHaveBeenCalledWith({
      where: { id: "known", organizationId: "org", adAccountId: null },
      data: { adAccountId: "789", adId: "123", adName: "Anuncio", campaignId: "c" },
    });
  });
});
