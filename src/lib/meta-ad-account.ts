/** Meta accepts both numeric account IDs and the act_ form. */
export function normalizeMetaAdAccountId(value: string | null | undefined): string | null {
  const id = value?.trim().replace(/^act_/, "");
  return id && /^\d+$/.test(id) ? id : null;
}

export function sameMetaAdAccount(a: string | null | undefined, b: string | null | undefined): boolean {
  const first = normalizeMetaAdAccountId(a);
  return first !== null && first === normalizeMetaAdAccountId(b);
}

/** Keep absent metrics distinct from a reported zero. */
export function messagingConversationCount(actions?: Array<{ action_type?: string; value?: string }>): number | null {
  const value = actions?.find((a) => a.action_type === "onsite_conversion.messaging_conversation_started_7d")?.value;
  if (value === undefined || value.trim() === "") return null;
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? Math.round(count) : null;
}

export function actionCounts(actions?: Array<{ action_type?: string; value?: string }>): Record<string, number> | null {
  if (!actions) return null;
  const counts: Record<string, number> = {};
  for (const action of actions) {
    if (!action.action_type || !action.value?.trim()) continue;
    const value = Number(action.value);
    if (Number.isFinite(value) && value >= 0) counts[action.action_type] = value;
  }
  return counts;
}
