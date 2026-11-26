"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/server/auth/guards";
import { disconnectGoogleCalendar, setDestinationCalendar } from "@/server/services/google-calendar-user";
import type { ActionState } from "./types";

export async function disconnectGoogleCalendarAction(): Promise<ActionState> {
  const session = await requireSession();
  await disconnectGoogleCalendar(session.user.id);
  revalidatePath("/dashboard/ajustes");
  return { error: null, message: "Google Calendar desconectado." };
}

/** Elige en qué calendario se crean las reuniones de quien tiene la sesión ("" = el principal). */
export async function setDestinationCalendarAction(calendarId: string): Promise<ActionState> {
  const session = await requireSession();
  try {
    const chosen = await setDestinationCalendar(session.user.id, calendarId || null);
    revalidatePath("/dashboard/ajustes");
    return { error: null, message: chosen ? "Calendario de destino guardado." : "Se usará tu calendario principal." };
  } catch (error) {
    console.error("[google-calendar] No se pudo cambiar el calendario de destino:", error);
    return { error: "No se pudo guardar el calendario. Comprueba que puedes escribir en él y vuelve a intentarlo." };
  }
}
