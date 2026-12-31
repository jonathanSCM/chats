"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { utcIsoToLocalInputValue } from "@/lib/datetime-local";

/**
 * Fecha y hora al EDITAR una reunión. Manda `scheduledAt` en UTC (ver datetime-local.ts).
 *
 * La fecha elegida vive en el estado y no solo en el input oculto: en un input oculto React vuelve a poner el
 * `defaultValue` cada vez que la pantalla se actualiza, y al guardar se mandaba la fecha vieja sin ningún error.
 */
export function ScheduledAtField({ iso, className }: { iso: string; className?: string }) {
  const [initial] = useState(() => ({ iso, local: utcIsoToLocalInputValue(iso) }));
  const [local, setLocal] = useState(initial.local);
  // Sin cambios se manda la original tal cual: el input no guarda los segundos y parecería que se movió.
  const utc = local === initial.local ? initial.iso : local ? new Date(local).toISOString() : "";
  return (
    <>
      <input type="hidden" name="scheduledAt" value={utc} />
      <Input type="datetime-local" required value={local} onChange={(e) => setLocal(e.target.value)} className={className} />
    </>
  );
}
