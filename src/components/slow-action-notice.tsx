"use client";

import { useEffect, useState } from "react";

/**
 * Verdadero cuando una acción lleva demasiado tiempo "cargando". Suele ser que espera su turno:
 * Next manda las acciones de una pestaña de a una, y un envío de WhatsApp lento frena a las demás.
 * (Las pestañas de antes de un despliegue las recarga solo lib/stale-action-reload.ts.)
 */
export function useSlowPending(pending: boolean, afterMs = 15_000): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) {
      const reset = window.setTimeout(() => setSlow(false), 0);
      return () => window.clearTimeout(reset);
    }
    const timer = window.setTimeout(() => setSlow(true), afterMs);
    return () => window.clearTimeout(timer);
  }, [pending, afterMs]);
  return slow;
}

export function SlowActionNotice({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <p className="text-xs text-danger">
      Está tardando más de lo normal. No recargues la página todavía: si lo haces, puede que no se guarde.
    </p>
  );
}
