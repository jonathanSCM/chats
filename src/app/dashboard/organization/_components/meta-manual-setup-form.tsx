"use client";

import { useActionState } from "react";
import { saveMetaManualSetupAction } from "@/server/actions/organization";
import type { ActionState } from "@/server/actions/types";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { useT } from "@/lib/i18n/client";

/**
 * Configuración manual de Meta: solo aparece si el superadmin la habilitó. El token se envía al servidor, que lo
 * verifica con Meta y lo guarda cifrado; no se vuelve a mostrar después de guardar.
 */
export function MetaManualSetupForm({
  businessId,
  pageId,
  datasetId,
  wabaId,
  currency,
  adAccountId,
}: {
  businessId: string | null;
  pageId: string | null;
  datasetId: string | null;
  wabaId: string | null;
  currency: string | null;
  adAccountId: string | null;
}) {
  const t = useT();
  const [state, formAction, pending] = useActionState<ActionState, FormData>(saveMetaManualSetupAction, { error: null });

  return (
    <form action={formAction} className="mt-6 space-y-3 border-t border-border pt-4" autoComplete="off">
      <p className="text-sm font-medium text-ink">{t("Configuración manual de Meta")}</p>
      <p className="text-xs text-ink-muted">
        {t("Pega los datos de la cuenta. El token de sistema se verifica con Meta y se guarda cifrado. No se vuelve a mostrar.")}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="meta-ad-account">{t("ID de la cuenta publicitaria")}</Label>
          <Input id="meta-ad-account" name="adAccountId" defaultValue={adAccountId?.replace(/^act_/, "") ?? ""} placeholder="1478812223213391" required />
        </div>
        <div>
          <Label htmlFor="meta-business">{t("ID del portafolio (Business Portfolio)")}</Label>
          <Input id="meta-business" name="businessId" defaultValue={businessId ?? ""} placeholder="1369240384738014" />
        </div>
        <div>
          <Label htmlFor="meta-page">{t("ID de la página de Facebook")}</Label>
          <Input id="meta-page" name="pageId" defaultValue={pageId ?? ""} placeholder="172199083713724" />
        </div>
        <div>
          <Label htmlFor="meta-currency">{t("Moneda esperada")}</Label>
          <Input id="meta-currency" name="currency" defaultValue={currency ?? "PEN"} maxLength={3} />
        </div>
        <div>
          <Label htmlFor="meta-dataset">{t("ID del dataset (CAPI)")}</Label>
          <Input id="meta-dataset" name="datasetId" defaultValue={datasetId ?? ""} placeholder="957732886823406" />
        </div>
        <div>
          <Label htmlFor="meta-waba">{t("ID del WABA")}</Label>
          <Input id="meta-waba" name="wabaId" defaultValue={wabaId ?? ""} />
        </div>
      </div>
      <div>
        <Label htmlFor="meta-token">{t("Token de sistema")}</Label>
        <Input id="meta-token" name="token" type="password" autoComplete="new-password" placeholder={t("Pega el token aquí")} required />
      </div>
      {state.error && <p className="text-sm text-danger">{state.error}</p>}
      {state.message && !pending && <p className="text-sm text-accent">{state.message}</p>}
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? t("Verificando con Meta…") : t("Verificar y guardar")}
      </Button>
    </form>
  );
}
