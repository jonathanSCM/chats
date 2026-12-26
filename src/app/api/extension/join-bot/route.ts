import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { resolveExtensionMeeting, resolveExtensionOrg } from "@/server/services/extension-meeting";
import { isMeetingBotEnabled, scheduleMeetingBotJoinNow } from "@/server/services/meeting-bot";
import { isMeetingBotFeatureOn } from "@/server/services/meeting-bot-flag";

/**
 * "Unir el asistente" desde la extensión, sin ir a la web -- mismo efecto
 * que "Unir el bot ya mismo" en /dashboard/reuniones (adhoc-meetings.ts,
 * joinMeetingNowAction), pero autenticado con el token personal de la
 * extensión en vez de una sesión de navegador. Reusa resolveExtensionMeeting
 * (mismo helper que transcript/audio) para que, si en esta misma reunión
 * también se usan los subtítulos de la extensión, todo quede en la MISMA
 * fila de Meeting en vez de crear una duplicada.
 */
const bodySchema = z.object({
  meetingUrl: z.string().min(1).max(500),
  // Organización elegida en el panel de la extensión; sin ella, la del link ya agendado o la activa del CRM.
  organizationId: z.string().optional(),
  // Nombre de la reunión (opcional): se guarda en vez de "Reunión Extensión".
  title: z.string().max(300).optional(),
});

export async function POST(req: NextRequest) {
  const token = req.headers.get("authorization")?.replace("Bearer ", "").trim();
  if (!token) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { meetExtensionToken: token },
    select: { id: true, organizationId: true, email: true },
  });
  if (!user?.organizationId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Apagado para toda la plataforma (superadmin). Esta ruta no depende de la versión de la extensión: aunque el botón siga
  // visible en una versión vieja, no entra nadie.
  if (!(await isMeetingBotFeatureOn())) {
    return NextResponse.json(
      { error: "El asistente de reuniones está desactivado para la plataforma." },
      { status: 403 },
    );
  }

  if (!isMeetingBotEnabled()) {
    return NextResponse.json(
      { error: "El asistente no está configurado en el servidor." },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  const org = await resolveExtensionOrg({
    user: { id: user.id, organizationId: user.organizationId, email: user.email },
    meetingUrl: parsed.data.meetingUrl,
    requestedOrganizationId: parsed.data.organizationId,
  });
  if (!org.ok) return NextResponse.json({ error: org.error }, { status: 403 });

  const resolved = await resolveExtensionMeeting({
    organizationId: org.organizationId,
    meetingUrl: parsed.data.meetingUrl,
    recordedById: user.id,
    title: parsed.data.title,
  });

  await scheduleMeetingBotJoinNow(resolved.id);

  return NextResponse.json({ ok: true, meetingId: resolved.id });
}
