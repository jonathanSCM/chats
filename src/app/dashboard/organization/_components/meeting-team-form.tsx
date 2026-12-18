"use client";

import { useState, useTransition } from "react";
import { previewJointSlotsAction, saveMeetingTeamAction, type MeetingTeamInput, type SlotPreview } from "@/server/actions/meeting-availability";
import { Input, Label, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";

export interface TeamPerson {
  userId: string;
  name: string;
  calendarConnected: boolean;
  destinationName: string | null;
  hasAvailability: boolean;
}

const NUMBERS = [
  { key: "durationMinutes", label: "Duración (min)", min: 10, max: 240 },
  { key: "bufferMinutes", label: "Tiempo libre entre reuniones (min)", min: 0, max: 240 },
  { key: "leadHours", label: "Anticipación mínima (h)", min: 0, max: 168 },
  { key: "horizonDays", label: "Días de agenda", min: 1, max: 60 },
  { key: "minSlots", label: "Avisar si quedan menos horarios que", min: 0, max: 50 },
] as const;

const PROBLEMS: Record<NonNullable<SlotPreview["problems"]>[number]["reason"], string> = {
  not_member: "ya no pertenece a la organización",
  calendar_not_connected: "no conectó Google Calendar",
  calendar_disconnected: "su Google Calendar se desconectó",
  calendar_error: "no se pudo consultar su calendario",
  no_destination: "no eligió calendario de destino",
  no_availability: "no definió sus franjas",
};

function SlotsPreview({ botId }: { botId: string }) {
  const t = useT();
  const [preview, setPreview] = useState<SlotPreview | null>(null);
  const [isPending, startTransition] = useTransition();

  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            setPreview(await previewJointSlotsAction(botId).catch(() => ({ error: "No se pudieron calcular los horarios." })));
          })
        }
        className="text-xs text-accent hover:underline disabled:opacity-50"
      >
        {isPending ? t("Consultando calendarios…") : t("Ver horarios en común")}
      </button>
      {preview?.error && <p className="text-xs text-danger">{t(preview.error)}</p>}
      {preview?.problems && (
        <div className="text-xs text-danger">
          <p>{t("No se ofrece ningún horario:")}</p>
          <ul>
            {preview.problems.map((p) => (
              <li key={p.name + p.reason}>
                {p.name}: {t(PROBLEMS[p.reason])}
                {p.detail ? ` — ${p.detail}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview?.days && (
        <div className="max-h-56 space-y-1 overflow-y-auto text-xs text-ink">
          <p className="text-ink-muted">
            {t("{n} horarios, en hora de {zone} (según la configuración guardada)", { n: String(preview.total ?? 0), zone: preview.zone ?? "" })}
          </p>
          {preview.warnings?.map((w) => (
            <p key={w.name + w.calendar} className="text-danger">
              {t("No se tuvo en cuenta el calendario «{calendar}» de {name}: Google no permite consultarlo.", { calendar: w.calendar, name: w.name })}
            </p>
          ))}
          {preview.days.map((d) => (
            <p key={d.date}>
              <strong>{d.date}:</strong> {d.times.join(" · ")}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function MeetingTeamForm({ botName, initial, people }: { botName: string; initial: MeetingTeamInput; people: TeamPerson[] }) {
  const t = useT();
  const [team, setTeam] = useState<MeetingTeamInput>(initial);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();
  const set = (patch: Partial<MeetingTeamInput>) => {
    setResult(null);
    setTeam((current) => ({ ...current, ...patch }));
  };
  const selected = people.filter((p) => p.userId === team.ownerUserId || team.memberUserIds.includes(p.userId));

  const missing = (p: TeamPerson) =>
    [
      !p.calendarConnected && t("conectar Google Calendar"),
      p.userId === team.ownerUserId && p.calendarConnected && !p.destinationName && t("elegir calendario de destino"),
      !p.hasAvailability && t("definir sus franjas"),
    ].filter(Boolean) as string[];

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <label className="flex items-center gap-2 text-sm font-medium text-ink">
        <input type="checkbox" checked={team.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        {botName}
      </label>

      {team.enabled && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`owner-${team.botId}`}>{t("Organiza (la cita se crea en su calendario de destino)")}</Label>
            <Select id={`owner-${team.botId}`} value={team.ownerUserId} onChange={(e) => set({ ownerUserId: e.target.value })} className="max-w-xs">
              <option value="">{t("Elegir…")}</option>
              {people.map((p) => (
                <option key={p.userId} value={p.userId}>
                  {p.name}
                </option>
              ))}
            </Select>
          </div>

          <fieldset className="space-y-1.5">
            <legend className="text-sm font-medium text-ink">{t("También deben estar libres (van como invitados)")}</legend>
            <p className="text-xs text-ink-faint">{t("Opcional: sin marcar a nadie, solo se revisa la agenda de quien organiza.")}</p>
            <div className="flex flex-wrap gap-3">
              {people
                .filter((p) => p.userId !== team.ownerUserId)
                .map((p) => (
                  <label key={p.userId} className="flex items-center gap-1.5 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={team.memberUserIds.includes(p.userId)}
                      onChange={(e) =>
                        set({
                          memberUserIds: e.target.checked ? [...team.memberUserIds, p.userId] : team.memberUserIds.filter((id) => id !== p.userId),
                        })
                      }
                    />
                    {p.name}
                  </label>
                ))}
            </div>
          </fieldset>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {NUMBERS.map((n) => (
              <div key={n.key} className="space-y-1.5">
                <Label htmlFor={`${n.key}-${team.botId}`}>{t(n.label)}</Label>
                <Input
                  id={`${n.key}-${team.botId}`}
                  type="number"
                  min={n.min}
                  max={n.max}
                  value={Number.isNaN(team[n.key]) ? "" : team[n.key]}
                  onChange={(e) => set({ [n.key]: e.target.value === "" ? Number.NaN : Number(e.target.value) })}
                />
              </div>
            ))}
          </div>

          <SlotsPreview botId={team.botId} />

          {selected.length > 0 && (
            <ul className="space-y-1 text-xs">
              {selected.map((p) => {
                const pending = missing(p);
                return (
                  <li key={p.userId} className={pending.length ? "text-danger" : "text-accent"}>
                    {p.name}: {pending.length ? `${t("falta")} ${pending.join(", ")}` : t("listo")}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          disabled={isPending}
          onClick={() =>
            startTransition(async () => {
              const res = await saveMeetingTeamAction(team);
              setResult(res.error ? { ok: false, text: res.error } : { ok: true, text: res.message ?? "" });
            })
          }
        >
          {isPending ? t("Guardando…") : t("Guardar")}
        </Button>
        {result && <p className={`text-xs ${result.ok ? "text-accent" : "text-danger"}`}>{t(result.text)}</p>}
      </div>
    </div>
  );
}
