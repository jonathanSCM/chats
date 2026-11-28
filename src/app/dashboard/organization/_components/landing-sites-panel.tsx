"use client";

import { useActionState, useState, useTransition } from "react";
import { Check, Copy } from "lucide-react";
import { saveLandingSiteAction, setLandingSiteActiveAction } from "@/server/actions/landing-sites";
import type { ActionState } from "@/server/actions/types";
import { Input, Label } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";

export interface LandingSiteRow {
  id: string;
  name: string;
  siteKey: string;
  allowedOrigins: string[];
  active: boolean;
  lastReceivedAt: string | null;
  visits: number;
}

export function LandingSitesPanel({ sites }: { sites: LandingSiteRow[] }) {
  const t = useT();
  return (
    <div className="space-y-6">
      {sites.map((site) => (
        <SiteCard key={site.id} site={site} />
      ))}
      <section className="space-y-3">
        <h3 className="text-sm font-medium text-ink">{t("Agregar una página")}</h3>
        {/* Al crear se limpia el formulario: la nueva página aparece en la lista de arriba. */}
        <SiteForm key={sites.length} />
      </section>
    </div>
  );
}

function SiteCard({ site }: { site: LandingSiteRow }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <section className="space-y-2 rounded-md border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink">
          {site.name}
          {!site.active && <span className="ml-2 text-xs text-danger">{t("En pausa")}</span>}
        </p>
        <div className="flex gap-1">
          <Button type="button" size="sm" variant="secondary" onClick={() => setEditing((v) => !v)}>
            {t("Editar")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                setError((await setLandingSiteActiveAction(site.id, !site.active)).error);
              })
            }
          >
            {site.active ? t("Pausar") : t("Reactivar")}
          </Button>
        </div>
      </div>
      <p className="text-xs text-ink-faint">{site.allowedOrigins.join(" · ")}</p>
      <div className="flex items-center gap-2 rounded-md border border-border bg-surface-raised px-3 py-2">
        <p className="flex-1 break-all font-code text-xs text-ink">{site.siteKey}</p>
        <button
          type="button"
          className="text-ink-muted hover:text-ink"
          aria-label={t("Copiar clave")}
          onClick={() => {
            void navigator.clipboard.writeText(site.siteKey).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            });
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      <p className="text-xs text-ink-muted">
        {site.lastReceivedAt
          ? t("{n} visitas recibidas · última: {date}", { n: site.visits, date: new Date(site.lastReceivedAt).toLocaleString("es") })
          : t("Todavía no se recibió nada de esta página.")}
      </p>
      {error && <p className="text-sm text-danger">{error}</p>}
      {editing && <SiteForm site={site} />}
    </section>
  );
}

function SiteForm({ site }: { site?: LandingSiteRow }) {
  const t = useT();
  const [state, formAction, isPending] = useActionState<ActionState, FormData>(saveLandingSiteAction, { error: null });
  const suffix = site?.id ?? "nueva";

  return (
    <form action={formAction} className="space-y-3">
      {site && <input type="hidden" name="siteId" value={site.id} />}
      <div>
        <Label htmlFor={`landing-name-${suffix}`}>{t("Nombre")}</Label>
        <Input id={`landing-name-${suffix}`} name="name" defaultValue={site?.name} placeholder="Landing de software a medida" required maxLength={80} />
      </div>
      <div>
        <Label htmlFor={`landing-origins-${suffix}`}>{t("Dominios desde los que envía (uno o varios)")}</Label>
        <Input
          id={`landing-origins-${suffix}`}
          name="origins"
          defaultValue={site?.allowedOrigins.join(" ")}
          placeholder="landing-software.proshop.lat"
          required
        />
      </div>
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.message && !isPending && <p className="text-sm text-accent">{state.message}</p>}
      <Button type="submit" size="sm" disabled={isPending}>
        {isPending ? t("Guardando…") : site ? t("Guardar") : t("Crear clave")}
      </Button>
    </form>
  );
}
