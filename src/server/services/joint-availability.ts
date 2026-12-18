import { prisma } from "@/server/db/client";
import { CalendarBusyError, getUserBusy, isRevokedGrantError } from "@/server/services/google-calendar-user";
import { jointSlots, type PersonAvailability } from "@/lib/joint-slots";
import { parseWeeklyRanges } from "@/lib/meeting-availability";
import { getCrmMeetingBusy } from "@/server/services/meeting-busy";

/**
 * Horarios en común del equipo de reunión de un número de WhatsApp. Si a cualquiera de las personas le falta algo (o su
 * calendario no responde) NO se ofrece ningún horario: se devuelve quién y por qué, para avisarles.
 */

export type JointProblemReason =
  | "not_member"
  | "calendar_not_connected"
  | "calendar_disconnected"
  | "calendar_error"
  | "no_destination"
  | "no_availability";

export const JOINT_PROBLEM_TEXT: Record<JointProblemReason, string> = {
  not_member: "ya no pertenece a la organización",
  calendar_not_connected: "no conectó Google Calendar",
  calendar_disconnected: "su Google Calendar se desconectó",
  calendar_error: "no se pudo consultar su calendario",
  no_destination: "no eligió calendario de destino",
  no_availability: "no definió sus franjas",
};

export interface JointProblem {
  userId: string;
  name: string;
  reason: JointProblemReason;
  detail?: string;
}

export interface JointTeamInfo {
  ownerUserId: string;
  memberUserIds: string[];
  durationMinutes: number;
  minSlots: number;
  horizonDays: number;
  ownerTimezone: string | null;
}

export type JointAvailability =
  | { status: "disabled" }
  | { status: "unavailable"; team: JointTeamInfo; problems: JointProblem[] }
  // `warnings`: calendarios ajenos (solo lectura) que Google no dejó consultar y no se tuvieron en cuenta.
  | { status: "ok"; team: JointTeamInfo; slots: Date[]; warnings: { userId: string; name: string; calendar: string }[] };

const DAY = 24 * 60 * 60 * 1000;

export async function getJointAvailability(botId: string, now: Date = new Date()): Promise<JointAvailability> {
  const team = await prisma.meetingTeam.findUnique({ where: { botId }, include: { bot: { select: { organizationId: true } } } });
  if (!team?.enabled) return { status: "disabled" };

  const userIds = [...new Set([team.ownerUserId, ...team.memberUserIds])];
  const [memberships, accounts, availabilities] = await Promise.all([
    prisma.organizationMembership.findMany({
      where: { organizationId: team.bot.organizationId, userId: { in: userIds } },
      select: { userId: true, user: { select: { name: true, email: true } } },
    }),
    prisma.googleCalendarAccount.findMany({ where: { userId: { in: userIds } }, select: { userId: true, destinationCalendarId: true } }),
    prisma.userAvailability.findMany({ where: { userId: { in: userIds } } }),
  ]);

  const info: JointTeamInfo = {
    ownerUserId: team.ownerUserId,
    memberUserIds: team.memberUserIds,
    durationMinutes: team.durationMinutes,
    minSlots: team.minSlots,
    horizonDays: team.horizonDays,
    ownerTimezone: availabilities.find((a) => a.userId === team.ownerUserId)?.timezone ?? null,
  };
  const from = new Date(now.getTime() - DAY);
  // Margen tras el horizonte: la última reunión puede terminar (con su tiempo libre) pasado el último inicio.
  const to = new Date(now.getTime() + (team.horizonDays + 1) * DAY);

  const results = await Promise.all(
    userIds.map(async (userId): Promise<
      { problem: JointProblem } | { person: PersonAvailability; warnings: { userId: string; name: string; calendar: string }[] }
    > => {
      const member = memberships.find((m) => m.userId === userId);
      const name = member?.user.name || member?.user.email || "Persona fuera del equipo";
      const problem = (reason: JointProblemReason, detail?: string) => ({ problem: { userId, name, reason, ...(detail ? { detail } : {}) } });

      if (!member) return problem("not_member");
      const account = accounts.find((a) => a.userId === userId);
      if (!account) return problem("calendar_not_connected");
      if (userId === team.ownerUserId && !account.destinationCalendarId) return problem("no_destination");
      const availability = availabilities.find((a) => a.userId === userId);
      const weekly = parseWeeklyRanges(availability?.weekly ?? []);
      if (!availability || !weekly.ok || weekly.value.length === 0) return problem("no_availability");

      try {
        const { busy, skipped } = await getUserBusy(userId, from, to);
        return {
          person: { timezone: availability.timezone, weekly: weekly.value, blockedDates: availability.blockedDates, busy },
          warnings: skipped.map((calendar) => ({ userId, name, calendar })),
        };
      } catch (error) {
        console.warn(`[joint-availability] No se pudo consultar el calendario de ${userId}:`, error instanceof Error ? error.message : error);
        if (isRevokedGrantError(error)) return problem("calendar_disconnected");
        return problem("calendar_error", error instanceof CalendarBusyError ? error.message : undefined);
      }
    }),
  );

  const problems = results.flatMap((r) => ("problem" in r ? [r.problem] : []));
  if (problems.length > 0) return { status: "unavailable", team: info, problems };

  const people = results.flatMap((r) => ("person" in r ? [r.person] : []));
  const crmBusy = await getCrmMeetingBusy(team.bot.organizationId, userIds, from, to);
  const slots = jointSlots(people.map((person) => ({ ...person, busy: [...person.busy, ...crmBusy] })), team, now);
  return { status: "ok", team: info, slots, warnings: results.flatMap((r) => ("warnings" in r ? r.warnings : [])) };
}
