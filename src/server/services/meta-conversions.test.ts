import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  opportunity: { findUnique: vi.fn(), updateMany: vi.fn() },
  organization: { findUnique: vi.fn() },
  metaAttributionTouch: { findFirst: vi.fn() },
  conversation: { findUnique: vi.fn() },
  whatsAppConnection: { findUnique: vi.fn(), update: vi.fn() },
}));
vi.mock("@/server/db/client", () => ({ prisma: mocks }));
vi.mock("@/lib/crypto", () => ({ decrypt: (value: string) => value }));
vi.mock("@/server/services/whatsapp", () => ({ GRAPH_API_VERSION: "v1" }));
import { reportLeadSubmitted, reportOpportunityQualified, reportOpportunityWon } from "./meta-conversions";

describe("Meta conversion destination", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.opportunity.findUnique.mockResolvedValue({ qualifiedEventSentAt: null, organizationId: "org", contact: { phone: "123" } });
    mocks.organization.findUnique.mockResolvedValue({ metaAdAccountId: "act_123", metaConversionDestinationRequired: true,
      metaConversionDatasetId: "456", metaConversionWabaId: "789" });
    mocks.metaAttributionTouch.findFirst.mockResolvedValue({ ctwaClid: "click", conversationId: "chat" });
    mocks.conversation.findUnique.mockResolvedValue({ botId: "bot" });
    mocks.whatsAppConnection.findUnique.mockResolvedValue({ wabaId: "789", accessToken: "token" });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
  });

  it("uses the configured dataset for an attributed account and matching WABA", async () => {
    await reportOpportunityQualified("opp");
    expect(mocks.metaAttributionTouch.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ adAccountId: { in: ["123", "act_123"] } }),
    }));
    expect(vi.mocked(fetch).mock.calls[0][0]).toContain("/456/events");
    expect(mocks.opportunity.updateMany).toHaveBeenCalled();
  });

  it("does not send to a different WABA", async () => {
    mocks.whatsAppConnection.findUnique.mockResolvedValue({ wabaId: "999", accessToken: "token" });
    await reportOpportunityQualified("opp");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports registration with its creation time and deterministic ID", async () => {
    const createdAt = new Date();
    mocks.opportunity.findUnique.mockResolvedValue({ leadSubmittedEventSentAt: null, createdAt, organizationId: "org", contact: { phone: "123" } });
    await reportLeadSubmitted("opp");
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(body.data[0]).toMatchObject({ event_name: "LeadSubmitted", event_id: "opportunity_opp_lead_submitted_v1", event_time: Math.floor(createdAt.getTime() / 1000) });
  });

  it("does not report an unconfirmed or external sale", async () => {
    mocks.opportunity.findUnique.mockResolvedValue({ organization: { metaConversionDestinationRequired: true }, saleChannel: "OTHER" });
    await reportOpportunityWon("opp");
    expect(fetch).not.toHaveBeenCalled();
  });
});
