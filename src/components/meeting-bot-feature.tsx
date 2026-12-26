"use client";

import { createContext, useContext } from "react";

/**
 * Interruptor del asistente de reuniones (Vexa), decidido por el superadmin en /admin/settings.
 * Con el interruptor apagado no sale la casilla "que el asistente se una" en ningún formulario de reunión.
 */
const MeetingBotFeatureContext = createContext(false);

export function MeetingBotFeatureProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <MeetingBotFeatureContext.Provider value={enabled}>{children}</MeetingBotFeatureContext.Provider>;
}

/** ¿Está encendido el asistente para la plataforma? Para ocultar cualquier pantalla que lo pida. */
export function useMeetingBotFeature(): boolean {
  return useContext(MeetingBotFeatureContext);
}

/** Casilla "que el asistente se una a esta reunión". No renderiza nada si el asistente está apagado. */
export function MeetingBotCheckbox({ defaultChecked }: { defaultChecked?: boolean }) {
  const enabled = useContext(MeetingBotFeatureContext);
  if (!enabled) return null;
  return (
    <label className="flex items-center gap-1.5 text-xs text-ink-muted">
      <input type="checkbox" name="botEnabled" className="h-3.5 w-3.5" defaultChecked={defaultChecked} />
      Que el asistente se una a esta reunión (opcional)
    </label>
  );
}
