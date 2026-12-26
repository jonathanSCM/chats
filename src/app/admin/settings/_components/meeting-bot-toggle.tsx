"use client";

import { useActionState } from "react";
import { setMeetingBotFeatureAction } from "@/server/actions/meeting-bot-flag";
import { Button } from "@/components/ui/button";

export function MeetingBotToggle({ enabled }: { enabled: boolean }) {
  const [state, formAction, isPending] = useActionState(setMeetingBotFeatureAction, { error: null });

  return (
    <form action={formAction} className="space-y-3">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="meetingBotEnabled" defaultChecked={enabled} className="h-4 w-4" />
        Asistente de reuniones (Vexa) activado para todas las organizaciones
      </label>
      <p className="text-xs text-ink-muted">
        Apagado: nadie ve la casilla «Que el asistente se una a esta reunión» y no se pide al asistente que entre.
        La extensión de Meet sigue funcionando igual.
      </p>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={isPending}>
          {isPending ? "Guardando…" : "Guardar"}
        </Button>
        {state.error && <span className="text-xs text-danger">{state.error}</span>}
        {!state.error && state.message && <span className="text-xs text-ink-muted">{state.message}</span>}
      </div>
    </form>
  );
}
