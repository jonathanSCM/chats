"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/server/db/client";
import { requireSession, HttpError } from "@/server/auth/guards";
import { audit } from "@/server/services/audit";
import type { ActionState } from "./types";

/** Solo el superadmin puede prender o apagar el asistente de reuniones para toda la plataforma. */
export async function setMeetingBotFeatureAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSession();
  if (session.user.role !== "SUPERADMIN") throw new HttpError(403, "Solo el superadmin puede hacer esto");

  const enabled = formData.has("meetingBotEnabled");
  await prisma.platformSetting.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", meetingBotEnabled: enabled },
    update: { meetingBotEnabled: enabled },
  });
  await audit({
    entityType: "PlatformSetting",
    entityId: "singleton",
    action: "meeting_bot_flag_updated",
    userId: session.user.id,
    after: { meetingBotEnabled: enabled },
  });
  revalidatePath("/admin/settings");
  revalidatePath("/dashboard", "layout");
  return { error: null, message: enabled ? "Asistente activado para toda la plataforma." : "Asistente desactivado." };
}
