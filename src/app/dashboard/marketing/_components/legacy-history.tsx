"use client";

import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n/client";

interface LegacyRow {
  id: string;
  date: string;
  adId: string;
  adName: string;
  campaignName: string;
  spend: number;
  impressions: number;
  clicks: number;
}

export function LegacyHistory({ from, to }: { from: string; to: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<LegacyRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [attributionCount, setAttributionCount] = useState(0);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (cursor) params.set("cursor", cursor);
    fetch(`/api/dashboard/marketing/legacy?${params}`)
      .then(async (res) => {
        if (!res.ok) throw new Error("No se pudo cargar el histórico.");
        return res.json() as Promise<{ rows: LegacyRow[]; nextCursor: string | null; attributionCount: number }>;
      })
      .then((data) => {
        if (cancelled) return;
        setRows((previous) => cursor ? [...previous, ...data.rows] : data.rows);
        setNext(data.nextCursor);
        setAttributionCount(data.attributionCount);
      })
      .catch(() => { if (!cancelled) setError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, from, to, cursor]);

  return (
    <section className="space-y-3 rounded-lg border border-border p-4">
      <button type="button" className="text-sm font-medium text-accent" onClick={() => {
        setOpen(!open);
        setLoading(!open);
        setError(false);
        setCursor(null);
        setRows([]);
        setNext(null);
        setAttributionCount(0);
      }}>{t("Histórico sin cuenta confirmada")} {open ? "−" : "+"}</button>
      {open && <>
        <p className="text-sm text-ink-muted">{t("Estos registros se conservan separados hasta confirmar su cuenta publicitaria. La moneda puede ser desconocida.")}</p>
        {attributionCount > 0 && <p className="text-sm text-ink-muted">{t("{count} registros de atribución siguen sin cuenta confirmada.", { count: attributionCount })}</p>}
        {error && <p className="text-sm text-danger">{t("No se pudo cargar el histórico.")}</p>}
        {!loading && !error && rows.length === 0 && <p className="text-sm text-ink-muted">{t("No hay registros pendientes en este período.")}</p>}
        {rows.length > 0 && <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr><th>{t("Fecha")}</th><th>{t("Anuncio")}</th><th>{t("Campaña")}</th><th>{t("Gasto")}</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.id}>
              <td>{r.date}</td><td>{r.adName || r.adId}</td><td>{r.campaignName}</td><td>{r.spend.toLocaleString()}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {next && <button type="button" disabled={loading} className="text-sm text-accent" onClick={() => {
          setLoading(true);
          setError(false);
          setCursor(next);
        }}>{t("Ver más")}</button>}
        {loading && <p className="text-sm text-ink-muted">{t("Calculando…")}</p>}
      </>}
    </section>
  );
}
