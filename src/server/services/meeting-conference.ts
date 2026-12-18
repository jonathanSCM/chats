import { enqueue } from "@/server/jobs/queue";

/** Recupera el enlace cuando Calendar tarda en generar la conferencia. */
export async function queueMeetingConference(meetingId: string, conversationId?: string): Promise<void> {
  await enqueue({
    type: "meeting_conference",
    uniqueKey: `meeting-conference:${meetingId}`,
    payload: { meetingId, ...(conversationId ? { conversationId } : {}) },
    runAfter: new Date(Date.now() + 60_000),
    maxAttempts: 6,
  });
}
