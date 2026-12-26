import { prisma } from "@/server/db/client";

/**
 * ¿Está activado el asistente de reuniones (Vexa) para toda la plataforma?
 * Lo decide el superadmin en /admin/settings. Apagado por defecto: sin él no sale la casilla
 * "que el asistente se una" y el servidor no le pide a Vexa que entre a ninguna reunión.
 * La extensión de Meet no depende de esto.
 */
export async function isMeetingBotFeatureOn(): Promise<boolean> {
  try {
    const row = await prisma.platformSetting.findUnique({
      where: { id: "singleton" },
      select: { meetingBotEnabled: true },
    });
    return row?.meetingBotEnabled ?? false;
  } catch (error) {
    // Si la base no responde, lo seguro es no pedir al asistente.
    console.error("[meeting-bot-flag] No se pudo leer el interruptor; se considera apagado:", error);
    return false;
  }
}
