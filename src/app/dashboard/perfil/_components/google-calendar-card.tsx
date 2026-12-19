"use client";

import { useState, useTransition } from "react";
import { disconnectGoogleCalendarAction, setDestinationCalendarAction } from "@/server/actions/google-calendar-account";
import { useT } from "@/lib/i18n/client";

export function GoogleCalendarCard({
  connectedEmail,
  notice,
  broken = false,
  destination = null,
}: {
  connectedEmail: string | null;
  /** Calendario de destino elegido y la lista donde se puede escribir (null = no se pudo leer de Google). */
  destination?: { id: string | null; name: string | null; calendars: { id: string; name: string }[] | null } | null;
  /** La conexión existe pero Google ya no la acepta: hay que volver a conectar. */
  broken?: boolean;
  notice: { type: "ok" | "error"; text: string } | null;
}) {
  const [isPending, startTransition] = useTransition();
  const t = useT();

  return (
    <div>
      {notice && (
        <p className={`mb-3 text-sm ${notice.type === "ok" ? "text-accent" : "text-danger"}`}>{notice.text}</p>
      )}
      {connectedEmail && broken && (
        <div className="mb-3 rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">
          <p>{t("Tu Google Calendar ({email}) se desconectó. Las reuniones nuevas ya no llegan a tu calendario hasta que lo vuelvas a conectar.", { email: connectedEmail })}</p>
          <a
            href="/api/oauth/google-calendar/connect"
            className="mt-2 inline-block rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink hover:opacity-90"
          >
            {t("Volver a conectar")}
          </a>
        </div>
      )}
      {connectedEmail ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-ink">{t("Conectado como")} <strong>{connectedEmail}</strong></span>
          <button
            type="button"
            disabled={isPending}
            onClick={() => startTransition(async () => { await disconnectGoogleCalendarAction(); })}
            className="shrink-0 rounded-md border border-border px-3 py-1.5 text-xs text-ink-muted hover:border-danger hover:text-danger disabled:opacity-50"
          >
            {isPending ? t("Desconectando…") : t("Desconectar")}
          </button>
        </div>
      ) : (
        <a
          href="/api/oauth/google-calendar/connect"
          className="inline-block rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-ink hover:opacity-90"
        >
          {t("Conectar mi Google Calendar")}
        </a>
      )}
      {connectedEmail && !broken && destination && <DestinationCalendar {...destination} />}
    </div>
  );
}

function DestinationCalendar({
  id,
  name,
  calendars,
}: {
  id: string | null;
  name: string | null;
  calendars: { id: string; name: string }[] | null;
}) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const t = useT();
  const missing = Boolean(id && calendars && !calendars.some((c) => c.id === id));

  return (
    <div className="mt-4 border-t border-border pt-3">
      <label htmlFor="destinationCalendar" className="mb-1 block text-sm font-medium text-ink">
        {t("Calendario de destino")}
      </label>
      {calendars ? (
        <select
          id="destinationCalendar"
          disabled={isPending}
          value={id ?? ""}
          onChange={(e) => {
            const value = e.target.value;
            setError(null);
            startTransition(async () => {
              const result = await setDestinationCalendarAction(value);
              if (result.error) setError(result.error);
            });
          }}
          className="w-full rounded-md border border-border bg-transparent px-2 py-1.5 text-sm text-ink disabled:opacity-50"
        >
          {!id && <option value="" disabled>{t("Elige un calendario")}</option>}
          {missing && <option value={id ?? ""}>{name ?? id}</option>}
          {calendars.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      ) : (
        <p className="text-sm text-danger">{t("No se pudo leer tu lista de calendarios. Recarga la página o vuelve a conectar Google.")}</p>
      )}
      {missing && <p className="mt-1 text-sm text-danger">{t("Ya no puedes escribir en el calendario elegido. Elige otro.")}</p>}
      {error && <p className="mt-1 text-sm text-danger">{t(error)}</p>}
      <p className="mt-1 text-xs text-ink-muted">
        {t("Las reuniones nuevas se crean en este calendario. Las que ya existen se quedan donde están y dejan de sincronizarse desde Google si cambias de calendario.")}
      </p>
    </div>
  );
}
