"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/server/auth/guards";
import { prisma } from "@/server/db/client";
import { dateKeyIn, isValidTimeZone, parseBlockedDates, parseWeeklyRanges, type WeeklyRange } from "@/lib/meeting-availability";
import { getJointAvailability, type JointProblemReason } from "@/server/services/joint-availability";
import { zoneLabel } from "@/lib/timezone";
import type { ActionState } from "./types";

/** Guarda la disponibilidad de quien tiene la sesión: zona horaria, franjas semanales y fechas bloqueadas. */
export async function saveMyAvailabilityAction(input: {
  timezone: string;
  weekly: WeeklyRange[];
  blockedDates: string[];
}): Promise<ActionState> {
  const session = await requireSession();
  const timezone = String(input?.timezone ?? "");
  if (!isValidTimeZone(timezone)) return { error: "Elige una zona horaria válida." };
  const weekly = parseWeeklyRanges(input.weekly);
  if (!weekly.ok) return { error: weekly.error };
  const blocked = parseBlockedDates(input.blockedDates, dateKeyIn(timezone));
  if (!blocked.ok) return { error: blocked.error };

  const data = { timezone, weekly: weekly.value.map((r) => ({ ...r })), blockedDates: blocked.value };
  await prisma.userAvailability.upsert({
    where: { userId: session.user.id },
    create: { userId: session.user.id, ...data },
    update: data,
  });
  revalidatePath("/dashboard/ajustes");
  revalidatePath("/dashboard/organization");
  return { error: null, message: "Disponibilidad guardada." };
}

const teamSchema = z.object({
  botId: z.string().min(1),
  enabled: z.boolean(),
  ownerUserId: z.string().min(1, "Elige quién organiza las reuniones."),
  memberUserIds: z.array(z.string().min(1)).max(10),
  durationMinutes: z.number().int().min(10, "La duración mínima es 10 minutos.").max(240, "La duración máxima es 240 minutos."),
  bufferMinutes: z.number().int().min(0).max(240, "El tiempo libre máximo es 240 minutos."),
  leadHours: z.number().int().min(0).max(168, "La anticipación máxima es 168 horas."),
  horizonDays: z.number().int().min(1, "El horizonte mínimo es 1 día.").max(60, "El horizonte máximo es 60 días."),
  minSlots: z.number().int().min(0).max(50),
});

export type MeetingTeamInput = z.input<typeof teamSchema>;

export interface SlotPreview {
  error: string | null;
  /** Zona en la que están escritos los horarios (la de quien organiza). */
  zone?: string;
  total?: number;
  days?: { date: string; times: string[] }[];
  problems?: { name: string; reason: JointProblemReason; detail?: string }[];
  warnings?: { name: string; calendar: string }[];
}

/** Vista previa, para el dueño, de los horarios en común que se le podrían ofrecer a un lead ahora mismo. */
export async function previewJointSlotsAction(botId: string): Promise<SlotPreview> {
  const session = await requireSession();
  const organizationId = session.user.organizationId;
  if (session.user.role !== "OWNER" || !organizationId) return { error: "Solo el dueño de la organización puede cambiar este dato" };
  const bot = await prisma.bot.findUnique({ where: { id: botId }, select: { organizationId: true } });
  if (!bot || bot.organizationId !== organizationId) return { error: "Número de WhatsApp no encontrado." };

  const result = await getJointAvailability(botId);
  if (result.status === "disabled") return { error: "Activa y guarda las reuniones conjuntas de este número para ver los horarios." };
  if (result.status === "unavailable") {
    return { error: null, problems: result.problems.map(({ name, reason, detail }) => ({ name, reason, detail })) };
  }

  const timeZone = result.team.ownerTimezone ?? "America/Lima";
  const day = new Intl.DateTimeFormat("es", { timeZone, weekday: "short", day: "2-digit", month: "2-digit" });
  const time = new Intl.DateTimeFormat("es", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const days = new Map<string, string[]>();
  for (const slot of result.slots) {
    const date = day.format(slot);
    days.set(date, [...(days.get(date) ?? []), time.format(slot)]);
  }
  return {
    error: null,
    zone: zoneLabel(timeZone),
    total: result.slots.length,
    days: [...days].map(([date, times]) => ({ date, times })),
    warnings: result.warnings.map(({ name, calendar }) => ({ name, calendar })),
  };
}

/** Configura el equipo de reunión de un número de WhatsApp (solo el dueño de la organización). */
export async function saveMeetingTeamAction(input: MeetingTeamInput): Promise<ActionState> {
  const session = await requireSession();
  const organizationId = session.user.organizationId;
  if (session.user.role !== "OWNER" || !organizationId) {
    return { error: "Solo el dueño de la organización puede cambiar este dato" };
  }
  const parsed = teamSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  const { botId, ownerUserId, enabled, ...rest } = parsed.data;
  const memberUserIds = [...new Set(rest.memberUserIds)].filter((id) => id !== ownerUserId);
  if (enabled && memberUserIds.length === 0) return { error: "Elige al menos otra persona que deba asistir." };

  const bot = await prisma.bot.findUnique({ where: { id: botId }, select: { organizationId: true } });
  if (!bot || bot.organizationId !== organizationId) return { error: "Número de WhatsApp no encontrado." };

  const everyone = [ownerUserId, ...memberUserIds];
  const valid = await prisma.organizationMembership.count({
    where: { organizationId, userId: { in: everyone }, user: { role: { not: "SYSTEM" } } },
  });
  if (valid !== everyone.length) return { error: "Alguna de las personas elegidas ya no pertenece a la organización." };

  const data = { ...rest, enabled, ownerUserId, memberUserIds };
  await prisma.meetingTeam.upsert({ where: { botId }, create: { botId, ...data }, update: data });
  revalidatePath("/dashboard/organization");
  return { error: null, message: "Reuniones conjuntas guardadas." };
}
