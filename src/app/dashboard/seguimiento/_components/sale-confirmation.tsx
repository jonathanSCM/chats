"use client";

import { useState } from "react";
import { confirmOpportunitySaleAction } from "@/server/actions/crm";
import { Input, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";

export function SaleConfirmation({ opportunityId, confirmedAt, channel, amount, currency, disabled }: {
  opportunityId: string; confirmedAt: string | null; channel: string | null; amount: number | null; currency: string | null; disabled: boolean;
}) {
  const t = useT();
  const [selected, setSelected] = useState(channel ?? "");
  const [value, setValue] = useState(amount?.toString() ?? "");
  const [money, setMoney] = useState(currency ?? "PEN");
  const [date, setDate] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(Boolean(confirmedAt));
  return <div className="space-y-2 rounded-lg border border-border p-3">
    <p className="text-sm font-medium">{t("Confirmación de venta")}</p>
    {saved ? <p className="text-sm text-ink-muted">{t("Venta confirmada")}</p> : <>
      <Select value={selected} disabled={disabled || busy} onChange={(e) => setSelected(e.target.value)}>
        <option value="">{t("Canal de venta")}</option>
        <option value="WHATSAPP">WhatsApp</option>
        <option value="OTHER">{t("Otro canal")}</option>
      </Select>
      <Input type="number" min="0.01" step="0.01" value={value} disabled={disabled || busy} onChange={(e) => setValue(e.target.value)} placeholder={t("Importe real")} />
      <Select value={money} disabled={disabled || busy} onChange={(e) => setMoney(e.target.value)}>
        {["PEN", "BOB", "USD"].map((c) => <option key={c} value={c}>{c}</option>)}
      </Select>
      <label className="block text-xs text-ink-muted">{t("Fecha y hora de venta")}
        <Input type="datetime-local" value={date} disabled={disabled || busy} onChange={(e) => setDate(e.target.value)} />
      </label>
      <Button type="button" disabled={disabled || busy || !selected || !value || !date} onClick={async () => {
        setBusy(true);
        try {
          const result = await confirmOpportunitySaleAction(opportunityId, selected, value, money, new Date(date).toISOString());
          setMessage(result.error ?? "");
          if (!result.error) setSaved(true);
        } catch { setMessage(t("No se pudo confirmar la venta.")); }
        finally { setBusy(false); }
      }}>{t("Confirmar venta")}</Button>
      {message && <p className="text-xs text-danger">{message}</p>}
    </>}
  </div>;
}
