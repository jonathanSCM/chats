"use client";

import { Megaphone } from "lucide-react";
import type { LandingOrigin } from "@/lib/landing-report";

/** De qué anuncio o página llegó el cliente. */
export function LandingOriginCard({ origin }: { origin: LandingOrigin }) {
  const rows: [string, string | null][] = [
    ["Campaña", origin.campaign],
    ["Palabra clave", origin.keyword],
    ["Actividad", origin.activity],
    ["Necesita", origin.need],
  ];
  // Sin los parámetros del anuncio: la dirección completa no le dice nada a quien atiende.
  const page = origin.landingUrl?.split(/[?#]/)[0] ?? null;

  return (
    <div className="rounded-md border border-accent-dim/40 bg-accent/5 px-3 py-2 text-xs">
      <p className="flex items-center gap-1.5 font-medium text-ink">
        <Megaphone size={12} className="shrink-0 text-accent" />
        Llegó por {origin.platform}
      </p>
      <dl className="mt-1 space-y-0.5">
        {rows.map(
          ([label, value]) =>
            value && (
              <div key={label} className="flex gap-1.5">
                <dt className="shrink-0 text-ink-faint">{label}:</dt>
                <dd className="min-w-0 whitespace-pre-line break-words text-ink-muted">{value}</dd>
              </div>
            ),
        )}
      </dl>
      <p className="mt-1 break-all text-ink-faint">
        {new Date(origin.at).toLocaleDateString("es")}
        {origin.form && " · llenó el formulario"}
        {origin.visits > 1 && ` · ${origin.visits} visitas`}
        {page && ` · ${page}`}
      </p>
    </div>
  );
}
