"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { Table, Thead, Th, Td, Tr } from "@/components/ui/table";
import { Input, Select } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useLocale, useT } from "@/lib/i18n/client";
import type { GoogleAdsDashboard } from "@/lib/google-ads-dashboard";

type Data = GoogleAdsDashboard & { usdRate: number | null; usdRateAutomatic: boolean; usdRateAt: string | null; firstVisit: string | null; lastSyncedAt: string | null; syncError: string | null };

const NO_FILTERS = { from: "", to: "", campaignId: "", vendorId: "", service: "", city: "" };

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="py-3">
      <CardDescription className="mb-1 text-xs">{label}</CardDescription>
      <CardTitle className=" text-xl">{value}</CardTitle>
      {hint && <p className="mt-0.5 text-xs text-ink-faint">{hint}</p>}
    </Card>
  );
}

export function GoogleAdsClient({
  accountName,
  campaigns,
  members,
  services,
  cities,
}: {
  accountName: string;
  campaigns: { id: string; name: string }[];
  members: { id: string; name: string }[];
  services: string[];
  cities: string[];
}) {
  const t = useT();
  const locale = useLocale();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
    fetch(`/api/dashboard/marketing/google?${params}`)
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        setError(json.error ?? null);
        if (!json.error) setData(json);
      })
      .catch(() => {
        if (!cancelled) setError("No se pudieron cargar las métricas.");
      });
    return () => {
      cancelled = true;
    };
  }, [filters]);

  const set = (key: keyof typeof NO_FILTERS) => (e: { target: { value: string } }) =>
    setFilters((f) => ({ ...f, [key]: e.target.value }));

  const money = (v: number | null) =>
    v === null ? "—" : new Intl.NumberFormat(locale, { style: "currency", currency: data?.currency ?? "USD", maximumFractionDigits: 2 }).format(v);
  const num = (v: number) => v.toLocaleString(locale);
  const pct = (v: number | null, digits = 0) => (v === null ? "—" : `${(v * 100).toFixed(digits)}%`);
  const times = (v: number | null) => (v === null ? "—" : `${v.toFixed(2)}x`);
  const day = (iso: string) => iso.split("-").reverse().join("/");

  const options = (all: string, list: { value: string; label: string }[], key: keyof typeof NO_FILTERS) => (
    <Select value={filters[key]} onChange={set(key)} className="w-full py-1.5 text-sm sm:w-40">
      <option value="">{all}</option>
      {list.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
  const plain = (values: string[]) => values.map((v) => ({ value: v, label: v }));

  // Gastó y no trajo ninguna venta: es lo primero que conviene revisar.
  const noSales = (row: { cost: number; won: number }) => row.cost > 0 && row.won === 0 && <Badge tone="warning">{t("Sin ventas")}</Badge>;

  return (
    <div className="animate-fade-up space-y-6">
      <div>
        <h1 className="mb-1 text-2xl font-bold">Marketing</h1>
        <p className="text-sm text-ink-muted">{t("Embudo comercial conectado al gasto de Google Ads ({account}).", { account: accountName })}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" value={filters.from || data?.since || ""} onChange={set("from")} title={t("Desde")} className="w-full py-1.5 text-sm sm:w-36" />
        <span className="text-xs text-ink-faint">–</span>
        <Input type="date" value={filters.to || data?.until || ""} onChange={set("to")} title={t("Hasta")} className="w-full py-1.5 text-sm sm:w-36" />
        {options(t("Toda campaña"), campaigns.map((c) => ({ value: c.id, label: c.name })), "campaignId")}
        {options(t("Todo vendedor"), members.map((m) => ({ value: m.id, label: m.name })), "vendorId")}
        {options(t("Todo servicio"), plain(services), "service")}
        {options(t("Toda ciudad"), plain(cities), "city")}
        {Object.values(filters).some(Boolean) && (
          <button type="button" onClick={() => setFilters(NO_FILTERS)} className="cursor-pointer whitespace-nowrap text-xs text-ink-faint hover:text-accent">
            {t("Quitar filtros")}
          </button>
        )}
      </div>

      {error && <p className="text-sm text-danger">{t(error)}</p>}
      {!data && !error && (
        <p className="flex items-center justify-center gap-2 py-10 text-sm text-ink-muted">
          <Loader2 size={14} className="animate-spin" /> {t("Calculando…")}
        </p>
      )}

      {data && (
        <>
          <div className="space-y-1 text-xs">
            <p className="text-ink-faint">
              {data.lastSyncedAt
                ? t("Última sincronización: {date}", { date: new Date(data.lastSyncedAt).toLocaleString(locale) })
                : t("Todavía no se sincronizó.")}
            </p>
            {data.syncError && <p className="text-danger">{data.syncError}</p>}
            {(!data.firstVisit || data.since < data.firstVisit) && (
              <p className="text-warning">
                {data.firstVisit
                  ? t("Los leads se registran desde el {date}: el gasto anterior no tiene con qué compararse.", { date: day(data.firstVisit) })
                  : t("Todavía no llegó ningún lead desde las landings: por ahora solo se ve el gasto.")}
              </p>
            )}
            {data.peopleFiltered && (
              <p className="text-warning">{t("Google Ads no separa el gasto por vendedor, servicio ni ciudad: los costos comparan el gasto completo con los leads filtrados.")}</p>
            )}
            {data.withoutCampaign > 0 && (
              <p className="text-warning">{t("{count} lead(s) llegaron sin identificador de campaña: revisa el sufijo de URL en Google Ads.", { count: data.withoutCampaign })}</p>
            )}
            {data.usdRate !== null && (
              <p className="text-ink-faint">
                {t("Ventas en US$ convertidas con 1 US$ = {rate} {currency}.", { rate: data.usdRate.toLocaleString(locale), currency: data.currency ?? "" })}{" "}
                {data.usdRateAutomatic
                  ? data.usdRateAt && t("Cambio automático del {date}.", { date: new Date(data.usdRateAt).toLocaleDateString(locale) })
                  : t("Cambio fijado a mano.")}
              </p>
            )}
            {data.otherCurrency > 0 && (
              <p className="text-warning">
                {t("{count} oportunidad(es) en otra moneda no entran en ingresos ni en el retorno (la cuenta publicitaria está en {currency}). Revisa el tipo de cambio en Organización → Integraciones.", { count: data.otherCurrency, currency: data.currency ?? "" })}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("Gasto")} value={money(data.metrics.cost)} />
            <Stat label={t("Ingreso ganado")} value={money(data.metrics.wonValue)} />
            <Stat label="ROAS" value={times(data.metrics.roas)} hint={t("Ingreso por cada unidad gastada")} />
            <Stat label={t("Costo / venta")} value={money(data.metrics.costPerSale)} />
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("Costo / clic")} value={money(data.metrics.costPerClick)} />
            <Stat label={t("Costo / lead")} value={money(data.metrics.costPerLead)} />
            <Stat label={t("Costo / cotización")} value={money(data.metrics.costPerQuote)} />
            <Stat label={t("Valor del pipeline")} value={money(data.metrics.openValue)} />
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Leads" value={num(data.metrics.leads)} />
            <Stat label={t("Cotizados")} value={num(data.metrics.quoted)} />
            <Stat label={t("Ventas")} value={num(data.metrics.won)} />
            <Stat label="CTR" value={pct(data.metrics.ctr, 2)} />
          </div>

          <Card>
            <CardTitle className="mb-3 text-sm">{t("Embudo")}</CardTitle>
            <div className="space-y-2">
              {data.funnel.map((f, i) => (
                <div key={f.id} className="flex items-center gap-2 rounded px-1 py-0.5 text-xs">
                  <span className="w-36 shrink-0 truncate text-ink-muted">{i < 3 ? t(f.label) : f.label}</span>
                  <div className="h-4 flex-1 overflow-hidden rounded bg-surface-2">
                    <div
                      className="h-full rounded bg-accent"
                      style={{
                        width: f.count > 0 ? `${Math.max(4, Math.min(100, (f.count / (data.funnel[0].count || data.funnel[2].count || 1)) * 100))}%` : 0,
                        backgroundColor: f.color ?? undefined,
                      }}
                    />
                  </div>
                  <span className="w-16 shrink-0 text-right text-ink-muted">{num(f.count)}</span>
                  <span className="w-14 shrink-0 text-right text-ink-faint">{pct(f.conversionFromPrev, i === 1 || i === 2 ? 2 : 0)}</span>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardTitle className="mb-1 text-sm">{t("Campañas")}</CardTitle>
            <CardDescription className="mb-3">{t("Ordenado por gasto.")}</CardDescription>
            {data.campaigns.length === 0 ? (
              <p className="text-sm text-ink-faint">{t("No hay gasto ni leads en este periodo.")}</p>
            ) : (
              <Table>
                <Thead>
                  <tr>
                    <Th>{t("Campaña")}</Th>
                    <Th>{t("Gasto")}</Th>
                    <Th>{t("Impresiones")}</Th>
                    <Th>{t("Clics")}</Th>
                    <Th>Leads</Th>
                    <Th>{t("Costo / lead")}</Th>
                    <Th>{t("Cotizados")}</Th>
                    <Th>{t("Ventas")}</Th>
                    <Th>{t("Costo / venta")}</Th>
                    <Th>{t("Ingreso ganado")}</Th>
                    <Th>ROAS</Th>
                  </tr>
                </Thead>
                <tbody>
                  {data.campaigns.map((r) => (
                    <Tr key={r.campaignId}>
                      <Td title={r.campaign}>
                        <div className="max-w-64 truncate">{r.campaign}</div>
                        {noSales(r)}
                      </Td>
                      <Td>{money(r.cost)}</Td>
                      <Td>{num(r.impressions)}</Td>
                      <Td>{num(r.clicks)}</Td>
                      <Td>{r.leads}</Td>
                      <Td>{money(r.costPerLead)}</Td>
                      <Td>{r.quoted}</Td>
                      <Td>{r.won}</Td>
                      <Td>{money(r.costPerSale)}</Td>
                      <Td>{money(r.wonValue)}</Td>
                      <Td>{times(r.cost > 0 ? r.wonValue / r.cost : null)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          <Card>
            <CardTitle className="mb-1 text-sm">{t("Palabras clave")}</CardTitle>
            <CardDescription className="mb-3">{t("Las 200 con más gasto. Las campañas de máximo rendimiento no usan palabras clave.")}</CardDescription>
            {data.keywords.length === 0 ? (
              <p className="text-sm text-ink-faint">{t("Todavía no hay datos de palabras clave. Pulsa «Sincronizar ahora» en Organización → Integraciones.")}</p>
            ) : (
              <Table>
                <Thead>
                  <tr>
                    <Th>{t("Palabra clave")}</Th>
                    <Th>{t("Campaña")}</Th>
                    <Th>{t("Gasto")}</Th>
                    <Th>{t("Clics")}</Th>
                    <Th>Leads</Th>
                    <Th>{t("Costo / lead")}</Th>
                    <Th>{t("Cotizados")}</Th>
                    <Th>{t("Ventas")}</Th>
                    <Th>{t("Ingreso ganado")}</Th>
                  </tr>
                </Thead>
                <tbody>
                  {data.keywords.map((r) => (
                    <Tr key={r.key}>
                      <Td title={r.keyword}>
                        <div className="max-w-64 truncate">{r.keyword}</div>
                        {noSales(r)}
                      </Td>
                      <Td className="max-w-48 truncate" title={r.campaign}>
                        {r.campaign}
                      </Td>
                      <Td>{money(r.cost)}</Td>
                      <Td>{num(r.clicks)}</Td>
                      <Td>{r.leads}</Td>
                      <Td>{money(r.costPerLead)}</Td>
                      <Td>{r.quoted}</Td>
                      <Td>{r.won}</Td>
                      <Td>{money(r.wonValue)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
