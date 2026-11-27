import { prisma } from "@/server/db/client";
import { sendMail } from "@/server/services/mailer";
import { sendPushToUser } from "@/server/services/push";
import { getJointAvailability, JOINT_PROBLEM_TEXT, type JointAvailability } from "@/server/services/joint-availability";

/**
 * Avisa a todo el equipo de reunión (por correo y notificación) cuando no se pueden ofrecer horarios o quedan pocos.
 * El mismo aviso no se repite antes de 24 h; uno distinto sale en el momento.
 */
const REPEAT_AFTER_MS = 24 * 60 * 60 * 1000;

function describe(availability: JointAvailability): { signature: string; title: string; body: string } | null {
  if (availability.status === "unavailable") {
    const problems = [...availability.problems].sort((a, b) => a.userId.localeCompare(b.userId));
    return {
      signature: problems.map((p) => `${p.userId}:${p.reason}`).join("|"),
      title: "No se están ofreciendo horarios a los leads",
      body: problems.map((p) => `• ${p.name}: ${p.detail ?? JOINT_PROBLEM_TEXT[p.reason]}`).join("\n"),
    };
  }
  if (availability.status === "ok" && availability.slots.length < availability.team.minSlots) {
    const n = availability.slots.length;
    return {
      signature: "few",
      title: "Quedan pocos horarios en común",
      body: `En los próximos ${availability.team.horizonDays} días ${n === 1 ? "queda 1 horario" : `quedan ${n} horarios`} en común para ofrecer (el mínimo es ${availability.team.minSlots}). Revisen sus franjas o liberen espacio en la agenda.`,
    };
  }
  return null;
}

export async function alertJointTeam(botId: string, availability: JointAvailability, now: Date = new Date()): Promise<void> {
  try {
    const alert = describe(availability);
    if (!alert || availability.status === "disabled") return;

    // Solo uno gana el envío (el barrido y un lead pueden detectarlo a la vez).
    const claimed = await prisma.meetingTeam.updateMany({
      where: {
        botId,
        OR: [{ alertSignature: null }, { alertSignature: { not: alert.signature } }, { alertSentAt: { lt: new Date(now.getTime() - REPEAT_AFTER_MS) } }],
      },
      data: { alertSignature: alert.signature, alertSentAt: now },
    });
    if (claimed.count === 0) return;

    const bot = await prisma.bot.findUnique({ where: { id: botId }, select: { name: true, organizationId: true } });
    if (!bot) return;
    const members = await prisma.organizationMembership.findMany({
      where: { organizationId: bot.organizationId, userId: { in: [availability.team.ownerUserId, ...availability.team.memberUserIds] } },
      select: { userId: true, user: { select: { email: true } } },
    });
    const subject = `${alert.title} — ${bot.name}`;
    const link = process.env.NEXTAUTH_URL ? `\n\nRevisa tu calendario y disponibilidad: ${process.env.NEXTAUTH_URL}/dashboard/ajustes` : "";
    await Promise.all(
      members.map(async (m) => {
        await sendPushToUser(m.userId, { title: subject, body: alert.body, url: "/dashboard/ajustes", tag: `joint-${botId}` });
        await sendMail({ to: m.user.email, subject, text: `${alert.body}${link}` }).catch((error) =>
          console.error("[joint-alerts] No se pudo enviar el correo:", error),
        );
      }),
    );
  } catch (error) {
    console.error("[joint-alerts] No se pudo avisar al equipo:", error);
  }
}

/** Revisión periódica de un número (la encola el cron cada hora). */
export async function checkJointTeam(botId: string): Promise<void> {
  await alertJointTeam(botId, await getJointAvailability(botId));
}
