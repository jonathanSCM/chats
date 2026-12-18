import { describe, expect, it } from "vitest";
import { actionCounts, messagingConversationCount, normalizeMetaAdAccountId, sameMetaAdAccount } from "./meta-ad-account";

describe("Meta ad accounts", () => {
  it("normalizes numeric and prefixed account IDs", () => {
    expect(normalizeMetaAdAccountId(" act_1478812223213391 ")).toBe("1478812223213391");
    expect(sameMetaAdAccount("act_123", "123")).toBe(true);
    expect(sameMetaAdAccount("123", "456")).toBe(false);
    expect(sameMetaAdAccount(null, null)).toBe(false);
    expect(normalizeMetaAdAccountId("invalid")).toBeNull();
  });

  it("keeps missing conversation metrics distinct from zero", () => {
    expect(messagingConversationCount()).toBeNull();
    expect(messagingConversationCount([{ action_type: "other", value: "5" }])).toBeNull();
    expect(messagingConversationCount([{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "0" }])).toBe(0);
    expect(messagingConversationCount([{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "12" }])).toBe(12);
    expect(messagingConversationCount([{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "bad" }])).toBeNull();
  });

  it("retains valid action counts for result reporting", () => {
    expect(actionCounts([{ action_type: "link_click", value: "8" }, { action_type: "bad", value: "NaN" }])).toEqual({ link_click: 8 });
    expect(actionCounts(undefined)).toBeNull();
  });
});
