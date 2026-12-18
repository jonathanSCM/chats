import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  metaAdAsset: { upsert: vi.fn(), updateMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/server/db/client", () => ({ prisma: mocks }));
vi.mock("@/server/services/whatsapp", () => ({ GRAPH_API_VERSION: "v1" }));
import { syncMetaAdAssets } from "./meta-ad-assets";

describe("Meta asset inventory", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.$transaction.mockResolvedValue([]); });
  it("follows pages and stores statuses for each asset level", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: [{ id: "1", name: "Campaign", effective_status: "ACTIVE" }], paging: { next: "next-page" } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: [] }) })
      .mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: "2", name: "Ad", effective_status: "PAUSED", campaign_id: "1" }] }) });
    vi.stubGlobal("fetch", fetchMock);
    await syncMetaAdAssets("org", "act_123", "token");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(mocks.metaAdAsset.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ adAccountId: "123", kind: "campaign", effectiveStatus: "ACTIVE" }),
    }));
    expect(mocks.metaAdAsset.updateMany).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });
});
