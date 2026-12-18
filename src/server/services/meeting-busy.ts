import { prisma } from "@/server/db/client";
import type { Interval } from "@/lib/joint-slots";

/** CRM reservations can exist before their Google events have been copied. */
export async function getCrmMeetingBusy(organizationId: string, userIds: string[], from: Date, to: Date): Promise<Interval[]> {
  const meetings = await prisma.meeting.findMany({
    where: {
      organizationId, status: { notIn: ["CANCELED", "NO_SHOW"] }, scheduledAt: { lt: to },
      OR: [
        { googleCalendarOwnerId: { in: userIds } },
        { opportunity: { assignedToId: { in: userIds } } },
        { isTeam: true },
        { googleCalendarOwnerId: null, opportunity: { assignedToId: null } },
        { googleCalendarOwnerId: null, opportunityId: null },
      ],
    },
    select: { scheduledAt: true, durationMinutes: true },
  });
  return meetings.map((m) => ({ start: m.scheduledAt.getTime(), end: m.scheduledAt.getTime() + m.durationMinutes * 60_000 }))
    .filter((m) => m.end > from.getTime());
}
