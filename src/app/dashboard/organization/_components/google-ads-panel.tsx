"use client";

import { useActionState, useState, useTransition } from "react";
import {
  disconnectGoogleAdsAction,
  refreshGoogleAdsAccountsAction,
  saveGoogleAdsRateAction,
  selectGoogleAdsAccountAction,
  syncGoogleAdsNowAction,
} from "@/server/actions/google-ads";
import type { ActionState } from "@/server/actions/types";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { useT } from "@/lib/i18n/client";

export interface GoogleAdsPanelState {
  /** El servidor tiene el ID y el secreto de Google. */
  configured: boolean;
  /** Hay una autorización guardada y vigente. */
  connected: boolean;
  needsReconnect: boolean;
  accounts: { id: string; label: string }[];
  selected: { id: string; label: string } | null;
  currency: string | null;
  usdRate: string | null;
  autoRate: { rate: string; source: string; at: string | null } | null;
  lastSyncedAt: string | null;
  error: string | null;
}

export function GoogleAdsPanel({ state, result }: { state: GoogleAdsPanelState; result: string | null }) {
  const t = useT();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<ActionState | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const run = (action: () => Promise<ActionState>) => {
    setFeedback(null);
    startTransition(async () => {
      const r = await action();
      setFeedback(r);
      if (!r.error) setChoosing(false);
    });
  };

  // Resultado de la vuelta desde Google.
  const returnMessage: Record<string, string> = {
    cancelado: t("Cancelaste la conexión con Google."),
    vencido: t("La solicitud venció. Vuelve a pulsar «Conectar Google Ads»."),
    rechazado: t("Google no completó la autorización. Vuelve a intentarlo y acepta el permiso de Google Ads."),
    sin_configurar: t("Falta configurar Google Ads en el servidor."),
    no_autorizado: t("No tienes permiso para conectar Google Ads."),
  };

  const connectLink = (label: string) => (
    // Enlace normal (no <Link>): es una ruta del servidor que redirige a Google.
    <a
      href="/api/oauth/google-ads/connect"
      className="inline-flex h-9 items-center rounded-md bg-accent px-3 text-[13px] font-medium text-accent-ink shadow-sm hover:brightness-110"
    >
      {label}
    </a>
  );

  const showAccountList = state.connected && state.accounts.length > 0 && (!state.selected || choosing);

  return (
    <section className="space-y-3 rounded-md border border-border p-3">
      <div>
        <h3 className="text-sm font-medium text-ink">{t("Cuenta de Google Ads")}</h3>
        <p className="text-xs text-ink-muted">
          {t("Conéctala para ver el gasto de cada campaña y cuánto cuesta cada lead y cada venta. El CRM solo consulta: no cambia tus campañas.")}
        </p>
      </div>

      {result && returnMessage[result] && <p className="text-sm text-danger">{returnMessage[result]}</p>}

      {!state.configured ? (
        <p className="text-sm text-ink-muted">{t("Falta configurar Google Ads en el servidor.")}</p>
      ) : !state.connected ? (
        <div className="space-y-2">
          {state.needsReconnect && <p className="text-sm text-danger">{t("La conexión venció. Vuelve a conectarla.")}</p>}
          {connectLink(t("Conectar Google Ads"))}
        </div>
      ) : (
        <div className="space-y-3">
          {state.selected && (
            <p className="text-sm text-ink">
              {state.selected.label}
              <span className="block text-xs text-ink-faint">
                {state.lastSyncedAt
                  ? t("Última sincronización: {date}", { date: new Date(state.lastSyncedAt).toLocaleString("es") })
                  : t("Todavía no se sincronizó.")}
              </span>
            </p>
          )}

          {showAccountList && (
            <ul className="space-y-1">
              {state.accounts.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 text-sm text-ink">
                  <span>{a.label}</span>
                  <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => run(() => selectGoogleAdsAccountAction(a.id))}>
                    {t("Usar esta cuenta")}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {state.selected && state.currency && state.currency !== "USD" && <RateForm currency={state.currency} rate={state.usdRate} auto={state.autoRate} />}

          <div className="flex flex-wrap gap-2">
            {state.selected ? (
              <Button type="button" size="sm" disabled={pending} onClick={() => run(syncGoogleAdsNowAction)}>
                {pending ? t("Consultando…") : t("Sincronizar ahora")}
              </Button>
            ) : (
              <Button type="button" size="sm" disabled={pending} onClick={() => run(refreshGoogleAdsAccountsAction)}>
                {pending ? t("Consultando…") : t("Buscar cuentas")}
              </Button>
            )}
            {state.selected && state.accounts.length > 1 && (
              <Button type="button" size="sm" variant="secondary" onClick={() => setChoosing((v) => !v)}>
                {t("Cambiar cuenta")}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={pending}
              onClick={() => {
                if (!confirmDisconnect) {
                  setConfirmDisconnect(true);
                  setTimeout(() => setConfirmDisconnect(false), 3000);
                  return;
                }
                setConfirmDisconnect(false);
                run(disconnectGoogleAdsAction);
              }}
            >
              {confirmDisconnect ? t("¿Seguro? Toca de nuevo") : t("Desconectar")}
            </Button>
          </div>
        </div>
      )}

      {feedback?.error && <p className="text-sm text-danger">{feedback.error}</p>}
      {state.error && state.error !== feedback?.error && <p className="text-sm text-danger">{state.error}</p>}
      {feedback?.message && !pending && <p className="text-sm text-accent">{feedback.message}</p>}
    </section>
  );
}

/** Las ventas del CRM están en dólares: para comparar con el gasto hace falta saber cuánto vale cada uno. */
function RateForm({ currency, rate, auto }: { currency: string; rate: string | null; auto: GoogleAdsPanelState["autoRate"] }) {
  const t = useT();
  const [state, formAction, pending] = useActionState<ActionState, FormData>(saveGoogleAdsRateAction, { error: null });

  return (
    <form action={formAction} className="space-y-1">
      <p className="text-sm text-ink">
        {rate
          ? t("Tipo de cambio fijado a mano: 1 US$ = {rate} {currency}", { rate, currency })
          : auto
            ? t("Tipo de cambio automático: 1 US$ = {rate} {currency}", { rate: auto.rate, currency })
            : t("Todavía no se obtuvo el tipo de cambio automático.")}
      </p>
      {auto?.at && (
        <p className="text-xs text-ink-faint">
          {t("Actualizado el {date}. Fuente:", { date: new Date(auto.at).toLocaleString("es") })}{" "}
          {auto.source === "bcb" ? (
            <a href="https://bo.dolarapi.com" target="_blank" rel="noopener noreferrer" className="underline">
              {t("oficial de Bolivia (DolarApi)")}
            </a>
          ) : (
            // Sus condiciones de uso gratuito piden este enlace.
            <a href="https://www.exchangerate-api.com" target="_blank" rel="noopener noreferrer" className="underline">
              Rates By Exchange Rate API
            </a>
          )}
        </p>
      )}
      <Label htmlFor="google-ads-rate">{t("Usar otro valor (déjalo vacío para el automático)")}</Label>
      <div className="flex gap-2">
        <Input id="google-ads-rate" name="usdRate" inputMode="decimal" defaultValue={rate ?? ""} className="w-32" />
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>
          {t("Guardar")}
        </Button>
      </div>
      <p className="text-xs text-ink-faint">
        {t("Se usa para calcular ingresos y retorno en Marketing. Si escribes los importes de venta directamente en {currency}, pon 1.", { currency })}
      </p>
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.message && !pending && <p className="text-sm text-accent">{state.message}</p>}
    </form>
  );
}
