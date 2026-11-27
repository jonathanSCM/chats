"use client";

import { useState, useTransition } from "react";
import { saveMyAvailabilityAction } from "@/server/actions/meeting-availability";
import { MEETING_TIMEZONES, type WeeklyRange } from "@/lib/meeting-availability";
import { Input, Label, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";

const DAYS = [
  { value: 1, label: "Lunes" },
  { value: 2, label: "Martes" },
  { value: 3, label: "Miércoles" },
  { value: 4, label: "Jueves" },
  { value: 5, label: "Viernes" },
  { value: 6, label: "Sábado" },
  { value: 0, label: "Domingo" },
];

export function AvailabilityForm({ initial }: { initial: { timezone: string; weekly: WeeklyRange[]; blockedDates: string[] } }) {
  const t = useT();
  const [timezone, setTimezone] = useState(initial.timezone);
  const [weekly, setWeekly] = useState<WeeklyRange[]>(initial.weekly);
  const [blocked, setBlocked] = useState<string[]>(initial.blockedDates);
  const [newDate, setNewDate] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();
  const zones: { value: string; label: string }[] = MEETING_TIMEZONES.some((z) => z.value === timezone)
    ? [...MEETING_TIMEZONES]
    : [{ value: timezone, label: timezone }, ...MEETING_TIMEZONES];

  const change = (index: number, patch: Partial<WeeklyRange>) => {
    setResult(null);
    setWeekly((list) => list.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };
  const addRange = (day: number) => {
    setResult(null);
    const last = weekly.filter((r) => r.day === day).at(-1);
    const afternoon = Boolean(last && last.end <= "14:00");
    setWeekly((list) => [...list, last ? { day, start: afternoon ? "15:00" : "", end: afternoon ? "18:00" : "" } : { day, start: "09:00", end: "12:00" }]);
  };
  const addDate = () => {
    if (!newDate || blocked.includes(newDate)) return;
    setResult(null);
    setBlocked((list) => [...list, newDate].sort());
    setNewDate("");
  };
  const save = () =>
    startTransition(async () => {
      const res = await saveMyAvailabilityAction({ timezone, weekly, blockedDates: blocked });
      setResult(res.error ? { ok: false, text: res.error } : { ok: true, text: res.message ?? "" });
    });

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="availabilityTimezone" className="block">{t("Mi zona horaria")}</Label>
        <Select id="availabilityTimezone" value={timezone} onChange={(e) => setTimezone(e.target.value)} className="max-w-xs">
          {zones.map((z) => (
            <option key={z.value} value={z.value}>
              {z.label}
            </option>
          ))}
        </Select>
      </div>

      <ul className="divide-y divide-border">
        {DAYS.map((day) => {
          const rows = weekly.map((r, index) => ({ r, index })).filter(({ r }) => r.day === day.value);
          return (
            <li key={day.value} className="flex flex-wrap items-start gap-x-3 gap-y-2 py-2">
              <span className="w-24 pt-1.5 text-sm text-ink">{t(day.label)}</span>
              <div className="flex-1 space-y-2">
                {rows.length === 0 && <p className="pt-1.5 text-sm text-ink-faint">{t("No disponible")}</p>}
                {rows.map(({ r, index }) => (
                  <div key={index} className="flex items-center gap-2">
                    <Input type="time" aria-label={`${t(day.label)} ${t("desde")}`} value={r.start} onChange={(e) => change(index, { start: e.target.value })} className="w-32" />
                    <span className="text-ink-muted">–</span>
                    <Input type="time" aria-label={`${t(day.label)} ${t("hasta")}`} value={r.end} onChange={(e) => change(index, { end: e.target.value })} className="w-32" />
                    <button
                      type="button"
                      aria-label={t("Quitar franja")}
                      onClick={() => {
                        setResult(null);
                        setWeekly((list) => list.filter((_, i) => i !== index));
                      }}
                      className="px-2 text-ink-muted hover:text-danger"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
              <button type="button" onClick={() => addRange(day.value)} className="pt-1.5 text-xs text-accent hover:underline">
                {t("+ Franja")}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="space-y-1.5">
        <Label htmlFor="blockedDate">{t("Fechas bloqueadas")}</Label>
        <div className="flex gap-2">
          <Input id="blockedDate" type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className="w-44" />
          <Button type="button" variant="secondary" onClick={addDate} disabled={!newDate}>
            {t("Bloquear")}
          </Button>
        </div>
        {blocked.length > 0 && (
          <ul className="flex flex-wrap gap-2 pt-1">
            {blocked.map((date) => (
              <li key={date} className="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs text-ink">
                {date.split("-").reverse().join("/")}
                <button
                  type="button"
                  aria-label={t("Quitar fecha")}
                  onClick={() => {
                    setResult(null);
                    setBlocked((list) => list.filter((d) => d !== date));
                  }}
                  className="text-ink-muted hover:text-danger"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Button type="button" variant="secondary" onClick={save} disabled={isPending}>
          {isPending ? t("Guardando…") : t("Guardar disponibilidad")}
        </Button>
        {result && <p className={`text-xs ${result.ok ? "text-accent" : "text-danger"}`}>{t(result.text)}</p>}
      </div>
    </div>
  );
}
