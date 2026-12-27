"use client";

import { useActionState, useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { SlowActionNotice, useSlowPending } from "@/components/slow-action-notice";
import { MeetingWhen } from "@/components/org-time";
import {
  X,
  StickyNote,
  Trash2,
  UserCog,
  Tag as TagIcon,
  Briefcase,
  AlertTriangle,
  Plus,
  Bot as BotIcon,
  History,
  Video,
  Copy,
  Pencil,
  Ban,
  Phone,
  Download,
} from "lucide-react";
import { formatPhoneDisplay, phoneHref } from "@/lib/phone";
import {
  addConversationNoteAction,
  deleteConversationAction,
  deleteConversationNoteAction,
  pauseBotAction,
  resumeBotAction,
  setConversationStatusAction,
  setConversationTagsAction,
  transferConversationAction,
} from "@/server/actions/conversation-panel";
import {
  updateMeetingAction,
  cancelMeetingAction,
  deleteMeetingAction,
  completeActivityAction,
} from "@/server/actions/crm";
import { createMeetingFromConversationAction } from "@/server/actions/inbox-meetings";
import { Button } from "@/components/ui/button";
import { MeetingBotCheckbox } from "@/components/meeting-bot-feature";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { vendorColor } from "@/lib/vendor-color";
import { LandingOriginCard } from "@/components/landing-origin-card";
import type { LandingOrigin } from "@/lib/landing-report";
import { mergeDraft } from "@/lib/form-draft";
import { postForm } from "@/lib/form-post";
import { looksLikeStaleAction, reloadOnce } from "@/lib/stale-action-reload";
import { scheduledAtToUtcHidden, utcIsoToLocalInputValue } from "@/lib/datetime-local";

interface PanelData {
  status: "OPEN" | "ON_HOLD" | "CLOSED";
  tags: string[];
  assignedToId: string | null;
  botPaused: boolean;
  aiQualificationEnabled: boolean;
  services: string[];
  contact: {
    id: string;
    fullName: string | null;
    phone: string;
    email: string | null;
    city: string | null;
    jobTitle: string | null;
    taxId: string | null;
    company: { id: string; name: string } | null;
    origin: LandingOrigin | null;
    opportunities: {
      id: string;
      title: string;
      stage: string;
      open: boolean;
      estimatedValue: number | null;
      nextAction: string | null;
      nextActionAt: string | null;
      activities: {
        id: string;
        title: string;
        status: "PENDING" | "DONE" | "CANCELED";
        dueAt: string | null;
        overdue: boolean;
        source: string;
        assignee: string | null;
      }[];
      meetings: {
        id: string;
        title: string | null;
        scheduledAt: string;
        durationMinutes: number;
        status: string;
        meetingUrl: string | null;
        botEnabled: boolean;
        /** Contexto interno de la reunión; no lo ve el cliente. */
        context: string;
      }[];
    }[];
  } | null;
  notes: {
    id: string;
    body: string;
    createdAt: string;
    author: { id: string; name: string; color: string | null } | null;
  }[];
  team: { id: string; name: string }[];
  history: { label: string; at: string; actor: string }[];
  canCreateGoogleMeet: boolean;
}

const STATUS_LABEL = {
  OPEN: "Abierta",
  ON_HOLD: "En pausa",
  CLOSED: "Cerrada",
} as const;

// Las que el equipo ya usa en su planilla; se pueden escribir otras.
const SUGGESTED_TAGS = ["AGENTES IA", "SISTEMAS", "APP", "TAXI"];

const money = new Intl.NumberFormat("es", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

export function ConversationPanel({
  conversationId,
  currentUserId,
  isAdmin,
  onClose,
  onChanged,
  onDeleted,
}: {
  conversationId: string;
  currentUserId: string;
  isAdmin: boolean;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const router = useRouter();
  const [data, setData] = useState<PanelData | null>(null);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [newTag, setNewTag] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDeleteNoteId, setConfirmDeleteNoteId] = useState<string | null>(null);
  const [addingToTracking, setAddingToTracking] = useState(false);

  // Se recarga subiendo el token en vez de llamar a una función que haga
  // setState: así el fetch vive dentro del efecto y se cancela al desmontar.
  const [reloadToken, setReloadToken] = useState(0);
  const reload = useCallback(() => setReloadToken((t) => t + 1), []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const res = await fetch(`/api/inbox/conversations/${conversationId}/panel`);
        if (cancelled) return;
        if (!res.ok) {
          setError("No se pudo cargar la ficha.");
          return;
        }
        const json = await res.json();
        if (!cancelled) setData(json);
      } catch {
        if (!cancelled) setError("No se pudo cargar la ficha.");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, reloadToken]);

  function run(fn: () => Promise<{ error: string | null }>) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await fn();
        if (result.error) setError(result.error);
        else {
          reload();
          onChanged();
        }
      } catch (err) {
        // Sin esto la falla reemplaza la bandeja entera por la pantalla de error, y con ella se
        // pierde lo que estuviera escrito en la ficha.
        if (looksLikeStaleAction(err)) reloadOnce();
        else setError("No se pudo guardar el cambio. Vuelve a intentarlo.");
      }
    });
  }

  function handleDeleteNote(noteId: string) {
    if (confirmDeleteNoteId !== noteId) {
      setConfirmDeleteNoteId(noteId);
      setTimeout(() => setConfirmDeleteNoteId((c) => (c === noteId ? null : c)), 3000);
      return;
    }
    setConfirmDeleteNoteId(null);
    run(() => deleteConversationNoteAction(noteId));
  }

  function handleDeleteConversation() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await deleteConversationAction(conversationId);
      if (result.error) setError(result.error);
      else onDeleted();
    });
  }

  if (!data) {
    return (
      <aside className="w-full shrink-0 border-l border-border bg-surface p-4 lg:w-80">
        <p className="text-sm text-ink-faint">Cargando ficha…</p>
      </aside>
    );
  }

  const openOpportunities = data.contact?.opportunities.filter((o) => o.open) ?? [];

  return (
    <aside className="flex w-full shrink-0 flex-col overflow-y-auto border-l border-border bg-surface lg:w-80">
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-surface px-4 py-3">
        <h2 className="font-display text-sm font-semibold text-ink">Ficha</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar ficha"
          className="cursor-pointer text-ink-faint hover:text-ink"
        >
          <X size={16} />
        </button>
      </div>

      <div className="space-y-5 px-4 py-4">
        {error && <p className="text-xs text-danger">{error}</p>}

        {/* Estado y asignación */}
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="status">Estado</Label>
            <Select
              id="status"
              value={data.status}
              disabled={isPending}
              onChange={(e) =>
                run(() =>
                  setConversationStatusAction(
                    conversationId,
                    e.target.value as PanelData["status"],
                  ),
                )
              }
            >
              {(Object.keys(STATUS_LABEL) as (keyof typeof STATUS_LABEL)[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="assignee">
              <UserCog size={11} className="mr-1 inline" /> Vendedor
            </Label>
            <Select
              id="assignee"
              value={data.assignedToId ?? ""}
              disabled={isPending}
              onChange={(e) =>
                run(() => transferConversationAction(conversationId, e.target.value || null))
              }
            >
              <option value="">Sin asignar</option>
              {(isAdmin ? data.team : data.team.filter((u) => u.id === currentUserId)).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.id === currentUserId ? `${u.name} (tú)` : u.name}
                </option>
              ))}
            </Select>
            {!isAdmin && (
              <p className="text-xs text-ink-faint">
                Puedes tomar o soltar esta conversación. Para pasarla a otro compañero, pídeselo al
                dueño de la organización.
              </p>
            )}
          </div>
        </div>

        {data.aiQualificationEnabled && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-surface-2/40 px-3 py-2">
            <div className="flex items-center gap-1.5 text-xs text-ink-muted">
              <BotIcon size={13} />
              {data.botPaused ? "Bot pausado en esta conversación" : "Bot respondiendo solo"}
            </div>
            <button
              type="button"
              disabled={isPending}
              onClick={() =>
                run(() =>
                  data.botPaused ? resumeBotAction(conversationId) : pauseBotAction(conversationId),
                )
              }
              className="cursor-pointer whitespace-nowrap text-xs font-medium text-accent hover:underline"
            >
              {data.botPaused ? "Reactivar bot" : "Tomar control"}
            </button>
          </div>
        )}

        {data.contact?.origin && <LandingOriginCard origin={data.contact.origin} />}

        {/* Etiquetas */}
        <div className="space-y-2 border-t border-border pt-4">
          <Label>
            <TagIcon size={11} className="mr-1 inline" /> Etiquetas
          </Label>

          <div className="flex flex-wrap gap-1.5">
            {data.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                disabled={isPending}
                onClick={() =>
                  run(() =>
                    setConversationTagsAction(
                      conversationId,
                      data.tags.filter((t) => t !== tag),
                    ),
                  )
                }
                className="group flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-ink-muted hover:bg-danger-dim hover:text-danger"
                title="Quitar etiqueta"
              >
                {tag}
                <X size={10} className="opacity-0 group-hover:opacity-100" />
              </button>
            ))}
            {data.tags.length === 0 && (
              <span className="text-xs text-ink-faint">Sin etiquetas</span>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {SUGGESTED_TAGS.filter((t) => !data.tags.includes(t)).map((tag) => (
              <button
                key={tag}
                type="button"
                disabled={isPending}
                onClick={() =>
                  run(() => setConversationTagsAction(conversationId, [...data.tags, tag]))
                }
                className="rounded-full border border-dashed border-border px-2 py-0.5 text-xs text-ink-faint hover:border-accent-dim hover:text-ink"
              >
                + {tag}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newTag.trim()) return;
              run(() => setConversationTagsAction(conversationId, [...data.tags, newTag]));
              setNewTag("");
            }}
          >
            <Input
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              placeholder="Otra etiqueta y Enter"
              className="py-1.5 text-xs"
            />
          </form>
        </div>

        {/* Contacto */}
        {data.contact && (
          <ContactForm
            key={data.contact.id}
            contact={data.contact}
            onSaved={() => {
              reload();
              onChanged();
            }}
          />
        )}

        {/* Oportunidades */}
        {data.contact && (
          <div className="space-y-2 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <Label>
                <Briefcase size={11} className="mr-1 inline" /> En seguimiento
              </Label>
              {!addingToTracking && (
                <button
                  type="button"
                  onClick={() => setAddingToTracking(true)}
                  className="flex cursor-pointer items-center gap-1 text-xs text-accent hover:opacity-80"
                >
                  <Plus size={11} /> Agregar
                </button>
              )}
            </div>

            {addingToTracking && (
              <AddToTrackingForm
                contactId={data.contact.id}
                customerName={data.contact.fullName}
                services={data.services}
                onCancel={() => setAddingToTracking(false)}
                onCreated={(opportunityId) => {
                  router.push(`/dashboard/seguimiento?open=${opportunityId}`);
                }}
              />
            )}

            {data.contact.opportunities.length === 0 ? (
              <p className="text-xs text-ink-faint">Ninguno todavía.</p>
            ) : (
              <div className="space-y-1.5">
                {data.contact.opportunities.map((o) => (
                  <div
                    key={o.id}
                    className="rounded-md border border-border bg-surface px-2.5 py-2"
                  >
                    <p className="truncate text-xs font-medium text-ink">{o.title}</p>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-muted">
                      <span>{o.stage}</span>
                      {o.estimatedValue !== null && (
                        <span className="">{money.format(o.estimatedValue)}</span>
                      )}
                    </div>
                    {o.open && !o.nextAction && (
                      <p className="mt-1 flex items-center gap-1 text-xs text-warning">
                        <AlertTriangle size={10} /> sin próximo paso
                      </p>
                    )}
                    <OpportunityTasks activities={o.activities} onChanged={reload} />
                  </div>
                ))}
              </div>
            )}
            {openOpportunities.length === 0 && data.contact.opportunities.length > 0 && (
              <p className="text-xs text-ink-faint">Ninguna abierta.</p>
            )}
          </div>
        )}

        {/* Reuniones */}
        {data.contact && (
          <MeetingsPanel
            conversationId={conversationId}
            meetings={data.contact.opportunities.flatMap((o) => o.meetings)}
            canCreateGoogleMeet={data.canCreateGoogleMeet}
            onChanged={() => {
              reload();
              onChanged();
            }}
          />
        )}

        {/* Notas internas */}
        <div className="space-y-2 border-t border-border pt-4">
          <Label>
            <StickyNote size={11} className="mr-1 inline" /> Notas internas
          </Label>
          <p className="text-xs text-ink-faint">
            Solo las ve el equipo. No se envían al cliente.
          </p>

          <NoteForm conversationId={conversationId} onSaved={reload} />

          <div className="space-y-2">
            {data.notes.map((note) => (
              <div key={note.id} className="rounded-md bg-surface-2/60 px-2.5 py-2">
                <p className="whitespace-pre-wrap text-xs text-ink">{note.body}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1 text-xs text-ink-faint">
                    {note.author && (
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: vendorColor(note.author.id, note.author.color) }}
                      />
                    )}
                    {note.author?.name ?? "Sistema"} ·{" "}
                    {new Date(note.createdAt).toLocaleDateString("es", {
                      day: "2-digit",
                      month: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => handleDeleteNote(note.id)}
                    className={`shrink-0 cursor-pointer ${
                      confirmDeleteNoteId === note.id ? "text-danger" : "text-ink-faint hover:text-danger"
                    }`}
                    title={confirmDeleteNoteId === note.id ? "¿Seguro? Toca de nuevo" : "Borrar nota"}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
            {data.notes.length === 0 && (
              <p className="text-xs text-ink-faint">Todavía no hay notas.</p>
            )}
          </div>
        </div>

        {/* Historial: los movimientos del lead — cuándo entró, a qué etapa
            pasó, a quién quedó asignado. Consulta, no acción — texto chico
            y austero, no compite visualmente con el resto del panel. */}
        <div className="space-y-2 border-t border-border pt-4">
          <Label>
            <History size={11} className="mr-1 inline" /> Historial
          </Label>
          <div className="space-y-2.5 border-l border-border pl-3">
            {data.history.map((h, i) => (
              <div key={i} className="text-xs">
                <p className="text-ink-muted">{h.label}</p>
                <p className="text-ink-faint">
                  {new Date(h.at).toLocaleDateString("es", {
                    day: "2-digit",
                    month: "2-digit",
                    year: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                  {" · "}
                  {h.actor}
                </p>
              </div>
            ))}
          </div>
        </div>

        {/* Zona peligrosa */}
        <div className="border-t border-border pt-4">
          <button
            type="button"
            disabled={isPending}
            onClick={handleDeleteConversation}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-danger/30 px-3 py-2 text-xs text-danger transition-colors hover:bg-danger-dim disabled:opacity-50"
          >
            <Trash2 size={13} />
            {confirmDelete ? "¿Seguro? Toca de nuevo — se borra todo" : "Eliminar chat"}
          </button>
        </div>
      </div>
    </aside>
  );
}

function NoteForm({
  conversationId,
  onSaved,
}: {
  conversationId: string;
  onSaved: () => void;
}) {
  const [state, formAction, isPending] = useActionState(
    addConversationNoteAction.bind(null, conversationId),
    { error: null },
  );
  const saved = Boolean(state.message) && !isPending;

  useEffect(() => {
    if (saved) onSaved();
  }, [saved, onSaved]);

  return (
    <form action={formAction} className="space-y-1.5" key={state.message ?? "new"}>
      <Textarea
        name="body"
        rows={2}
        placeholder="Ej. Pidió más tiempo, retomar el viernes."
        className="min-h-0 text-xs"
        required
      />
      {state.error && <p className="text-xs text-danger">{state.error}</p>}
      <Button type="submit" variant="secondary" disabled={isPending} className="w-full py-1.5 text-xs">
        {isPending ? "Guardando…" : "Agregar nota"}
      </Button>
    </form>
  );
}

function AddToTrackingForm({
  contactId,
  customerName,
  services,
  onCancel,
  onCreated,
}: {
  contactId: string;
  customerName: string | null;
  services: string[];
  onCancel: () => void;
  onCreated: (opportunityId: string) => void;
}) {
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setIsPending(true);
    setError(null);
    const result = await postForm("/api/seguimiento/opportunities", {
      contactId,
      serviceInterest: String(form.get("serviceInterest") ?? ""),
      title: String(form.get("title") ?? ""),
    });
    // Si salió bien el botón queda ocupado mientras se abre Seguimiento: no se puede mandar dos veces.
    if (result.opportunityId) return onCreated(result.opportunityId);
    setError(result.error);
    setIsPending(false);
  }

  return (
    <form onSubmit={submit} className="space-y-2 rounded-md border border-accent-dim/40 bg-accent/5 p-2.5">
      <div className="space-y-1">
        <Label>Servicio</Label>
        <Select name="serviceInterest" defaultValue="" className="py-1.5 text-xs">
          <option value="">Sin definir</option>
          {services.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </div>
      <div className="space-y-1">
        <Label>Necesidad / contexto</Label>
        <Input
          name="title"
          defaultValue={customerName ? `${customerName} — ` : ""}
          placeholder="Qué necesita este cliente"
          className="py-1.5 text-xs"
          required
        />
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={isPending} className="flex-1 py-1.5 text-xs">
          {isPending ? "Agregando…" : "Agregar y ver"}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel} className="py-1.5 text-xs">
          Cancelar
        </Button>
      </div>
    </form>
  );
}

/** Teléfono del contacto: se ve, se llama con un toque, se copia y se guarda en la agenda del celular (.vcf). */
function PhoneActions({ contactId, phone }: { contactId: string; phone: string }) {
  const href = phoneHref(phone);
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(formatPhoneDisplay(phone));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // sin permiso del portapapeles: no pasa nada, el número se ve igual
    }
  }

  return (
    <div className="space-y-1.5">
      <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
        <Phone size={13} className="shrink-0 text-ink-faint" />
        {href ? (
          <a href={href} className="text-accent hover:underline" title="Llamar">
            {formatPhoneDisplay(phone)}
          </a>
        ) : (
          <span className="text-xs font-normal text-ink-faint">{formatPhoneDisplay(phone)}</span>
        )}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {href && (
          <a
            href={href}
            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-ink-muted transition-colors hover:text-ink"
          >
            <Phone size={11} /> Llamar
          </a>
        )}
        {href && (
          <button
            type="button"
            onClick={copy}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-ink-muted transition-colors hover:text-ink"
          >
            <Copy size={11} /> {copied ? "Copiado" : "Copiar"}
          </button>
        )}
        <a
          href={`/api/contacts/${contactId}/vcard`}
          download
          title="Descarga la ficha como tarjeta de contacto: el celular ofrece guardarla en la agenda"
          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-ink-muted transition-colors hover:text-ink"
        >
          <Download size={11} /> Guardar en el teléfono
        </a>
      </div>
    </div>
  );
}

type ContactDraft = { fullName: string; city: string; company: string; taxId: string; jobTitle: string; email: string };

function contactDraft(contact: NonNullable<PanelData["contact"]>): ContactDraft {
  return {
    fullName: contact.fullName ?? "",
    city: contact.city ?? "",
    company: contact.company?.name ?? "",
    taxId: contact.taxId ?? "",
    jobTitle: contact.jobTitle ?? "",
    email: contact.email ?? "",
  };
}

const CONTACT_FIELDS: { name: keyof ContactDraft; placeholder: string; type?: string }[] = [
  { name: "fullName", placeholder: "Nombre" },
  { name: "city", placeholder: "Ciudad" },
  { name: "company", placeholder: "Empresa" },
  { name: "taxId", placeholder: "RUC / NIT" },
  { name: "jobTitle", placeholder: "Cargo" },
  { name: "email", placeholder: "Correo", type: "email" },
];

function ContactForm({
  contact,
  onSaved,
}: {
  contact: NonNullable<PanelData["contact"]>;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState(() => contactDraft(contact));
  // Última versión guardada que conoce la ficha: lo que difiere de esto está escrito y sin guardar.
  const [base, setBase] = useState(draft);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Cambiar una etiqueta, el vendedor o una nota recarga la ficha entera: los datos nuevos entran
  // solo en los campos que no tienen algo sin guardar.
  const [seenContact, setSeenContact] = useState(contact);
  if (contact !== seenContact) {
    const next = contactDraft(contact);
    setSeenContact(contact);
    setDraft(mergeDraft(draft, base, next));
    setBase(next);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sent = draft;
    setIsPending(true);
    setError(null);
    const result = await postForm(`/api/contacts/${contact.id}`, sent);
    setIsPending(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setBase(sent);
    onSaved();
  }

  return (
    <form onSubmit={submit} className="space-y-2 border-t border-border pt-4">
      <Label>Contacto</Label>
      <PhoneActions contactId={contact.id} phone={contact.phone} />

      {CONTACT_FIELDS.map((field) => (
        <Input
          key={field.name}
          name={field.name}
          type={field.type ?? "text"}
          value={draft[field.name]}
          onChange={(e) => setDraft((current) => ({ ...current, [field.name]: e.target.value }))}
          placeholder={field.placeholder}
          className="py-1.5 text-xs"
        />
      ))}

      {error && <p className="text-xs text-danger">{error}</p>}

      <Button
        type="submit"
        variant="secondary"
        disabled={isPending}
        className="w-full py-1.5 text-xs"
      >
        {isPending ? "Guardando…" : "Guardar contacto"}
      </Button>
    </form>
  );
}

type PanelMeeting = NonNullable<PanelData["contact"]>["opportunities"][number]["meetings"][number];

/**
 * "Añadir reunión" directo desde el chat -- antes solo se podía agendar una
 * reunión desde Seguimiento (y hacía falta primero agregar el contacto a
 * seguimiento a mano). Acá alcanza con completar la fecha: si el contacto
 * todavía no tiene una oportunidad abierta, se crea una sola sin que el
 * vendedor tenga que hacer ese paso aparte (ver createMeetingFromConversationAction).
 */
function MeetingsPanel({
  conversationId,
  meetings,
  canCreateGoogleMeet,
  onChanged,
}: {
  conversationId: string;
  meetings: PanelMeeting[];
  canCreateGoogleMeet: boolean;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [withGoogleMeet, setWithGoogleMeet] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [state, formAction, createPending] = useActionState(createMeetingFromConversationAction, { error: null });
  const createSlow = useSlowPending(createPending);
  const [handledMessage, setHandledMessage] = useState<string | undefined>(undefined);
  if (state.message && state.message !== handledMessage) {
    setHandledMessage(state.message);
    setAdding(false);
    onChanged();
  }

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editPending, setEditPending] = useState(false);
  const [editError, setEditError] = useState<{ id: string; message: string } | null>(null);
  function handleEditSubmit(id: string, e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    setEditPending(true);
    setEditError(null);
    startTransition(async () => {
      const result = await updateMeetingAction(id, formData);
      setEditPending(false);
      if (result.error) setEditError({ id, message: result.error });
      else {
        setEditingId(null);
        onChanged();
      }
    });
  }

  const [cancelingId, setCancelingId] = useState<string | null>(null);
  function handleCancel(id: string) {
    if (cancelingId !== id) {
      setCancelingId(id);
      setTimeout(() => setCancelingId((c) => (c === id ? null : c)), 3000);
      return;
    }
    setCancelingId(null);
    startTransition(async () => {
      const result = await cancelMeetingAction(id);
      if (result.error) window.alert(result.error);
      onChanged();
    });
  }

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  function handleDelete(id: string) {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      setTimeout(() => setConfirmDeleteId((c) => (c === id ? null : c)), 3000);
      return;
    }
    setConfirmDeleteId(null);
    startTransition(async () => {
      await deleteMeetingAction(id);
      onChanged();
    });
  }

  return (
    <div className="space-y-2 border-t border-border pt-4">
      <div className="flex items-center justify-between gap-2">
        <Label>
          <Video size={11} className="mr-1 inline" /> Reuniones
        </Label>
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex cursor-pointer items-center gap-1 text-xs text-accent hover:opacity-80"
          >
            <Plus size={11} /> Añadir reunión
          </button>
        )}
      </div>

      {adding && (
        <form action={formAction} className="space-y-2 rounded-md border border-border p-2.5">
          <input type="hidden" name="conversationId" value={conversationId} />
          <input type="hidden" name="scheduledAt" />
          <Input
            type="text"
            name="title"
            placeholder="Título de la reunión (lo ve el cliente)"
            className="py-1.5 text-xs"
          />
          <div className="flex gap-2">
            <Input
              type="datetime-local"
              required
              className="py-1.5 text-xs"
              onChange={scheduledAtToUtcHidden}
            />
            <Input
              type="number"
              name="durationMinutes"
              placeholder="min"
              min={1}
              className="w-20 py-1.5 text-xs"
            />
          </div>
          {canCreateGoogleMeet && (
            <label className="flex items-center gap-1.5 text-xs text-ink-muted">
              <input
                type="checkbox"
                name="withGoogleMeet"
                className="h-3.5 w-3.5"
                checked={withGoogleMeet}
                onChange={(e) => setWithGoogleMeet(e.target.checked)}
              />
              Crear con Google Meet (en tu calendario, genera el link automáticamente)
            </label>
          )}
          <MeetingBotCheckbox />
          {canCreateGoogleMeet && withGoogleMeet && (
            <Input
              type="text"
              name="guestEmails"
              placeholder="Invitados (correos separados por coma)"
              className="py-1.5 text-xs"
            />
          )}
          <Input
            type="text"
            name="meetingUrl"
            placeholder="Pegá el link de la reunión (Meet, Zoom, etc.)"
            className="py-1.5 text-xs"
          />
          <textarea
            name="context"
            rows={3}
            maxLength={5000}
            placeholder="Contexto de la reunión (interno, no lo ve el cliente): para qué es, qué quieres ver o aclarar…"
            className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-xs leading-relaxed text-ink outline-none focus:border-accent-dim"
          />
          {state.error && <p className="text-xs text-danger">{state.error}</p>}
          <SlowActionNotice show={createSlow} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={createPending} className="text-xs">
              Guardar reunión
            </Button>
            <Button type="button" size="sm" variant="secondary" className="text-xs" onClick={() => setAdding(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}

      {meetings.length === 0 ? (
        <p className="text-xs text-ink-faint">Todavía no hay reuniones registradas.</p>
      ) : (
        <div className="space-y-1.5">
          {meetings.map((m) => (
            <div key={m.id} className="rounded-md border border-border bg-surface px-2.5 py-2">
              {m.title && <p className="truncate text-xs font-medium text-ink">{m.title}</p>}
              {m.context && (
                <p className="mt-0.5 whitespace-pre-wrap text-xs italic text-ink-faint" title="Contexto interno: no lo ve el cliente">
                  {m.context}
                </p>
              )}
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                <span className="">
                  <MeetingWhen iso={m.scheduledAt} />{" "}
                  · {m.status}
                </span>
                {m.meetingUrl && (
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(m.meetingUrl!)}
                    title="Copiar link de la reunión"
                    className="flex cursor-pointer items-center gap-1 rounded border border-border px-1 py-0.5 hover:border-accent-dim hover:text-accent"
                  >
                    <Copy size={9} /> Link
                  </button>
                )}
                {m.status !== "CANCELED" && m.status !== "DONE" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setEditingId(editingId === m.id ? null : m.id)}
                      className={`flex cursor-pointer items-center gap-1 rounded border border-border px-1 py-0.5 hover:border-accent-dim hover:text-accent ${
                        editingId === m.id ? "border-accent-dim text-accent" : ""
                      }`}
                    >
                      <Pencil size={9} /> Editar
                    </button>
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => handleCancel(m.id)}
                      className="flex cursor-pointer items-center gap-1 rounded border border-border px-1 py-0.5 hover:border-danger hover:text-danger disabled:cursor-not-allowed"
                    >
                      <Ban size={9} /> {cancelingId === m.id ? "¿Seguro?" : "Cancelar"}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => handleDelete(m.id)}
                  className={`ml-auto cursor-pointer disabled:cursor-not-allowed ${
                    confirmDeleteId === m.id ? "text-danger" : "text-ink-faint hover:text-danger"
                  }`}
                  title={confirmDeleteId === m.id ? "¿Seguro? Toca de nuevo" : "Borrar reunión"}
                >
                  <Trash2 size={11} />
                </button>
              </div>

              {editingId === m.id && (
                <form
                  onSubmit={(e) => handleEditSubmit(m.id, e)}
                  className="mt-1.5 space-y-1.5 rounded-md border border-border bg-surface-2/40 p-2"
                >
                  <input type="hidden" name="scheduledAt" defaultValue={m.scheduledAt} />
                  <Input
                    type="text"
                    name="title"
                    placeholder="Nombre de la reunión"
                    defaultValue={m.title ?? ""}
                    className="py-1.5 text-xs"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Input
                      type="datetime-local"
                      required
                      defaultValue={utcIsoToLocalInputValue(m.scheduledAt)}
                      onChange={scheduledAtToUtcHidden}
                      className="py-1.5 text-xs"
                    />
                    <Input
                      type="number"
                      name="durationMinutes"
                      min={1}
                      defaultValue={m.durationMinutes}
                      className="w-20 py-1.5 text-xs"
                    />
                  </div>
                  <Input
                    type="text"
                    name="meetingUrl"
                    placeholder="Link de la reunión"
                    defaultValue={m.meetingUrl ?? ""}
                    className="py-1.5 text-xs"
                  />
                  <MeetingBotCheckbox defaultChecked={m.botEnabled} />
                  <textarea
                    name="context"
                    rows={3}
                    maxLength={5000}
                    defaultValue={m.context}
                    placeholder="Contexto de la reunión (interno, no lo ve el cliente): para qué es, qué quieres ver o aclarar…"
                    className="w-full resize-y rounded-md border border-border bg-surface px-3 py-2 text-xs leading-relaxed text-ink outline-none focus:border-accent-dim"
                  />
                  {editError?.id === m.id && <p className="text-xs text-danger">{editError.message}</p>}
                  <div className="flex gap-2">
                    <Button type="submit" size="sm" className="text-xs" disabled={editPending}>
                      {editPending ? "Guardando…" : "Guardar cambios"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="text-xs"
                      onClick={() => setEditingId(null)}
                    >
                      Cancelar edición
                    </Button>
                  </div>
                </form>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}


type PanelActivity = NonNullable<PanelData["contact"]>["opportunities"][number]["activities"][number];

/** Vista mínima de tareas del caso: las pendientes primero, con "Hecho" en un clic. */
function OpportunityTasks({ activities, onChanged }: { activities: PanelActivity[]; onChanged: () => void }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  if (activities.length === 0) return null;

  function complete(id: string) {
    setError(null);
    startTransition(async () => {
      const result = await completeActivityAction(id);
      if (result.error) setError(result.error);
      else onChanged();
    });
  }

  return (
    <div className="mt-1.5 space-y-1 border-t border-border pt-1.5">
      <p className="text-xs font-medium text-ink-faint">Tareas</p>
      {activities.map((a) => {
        const done = a.status === "DONE";
        const overdue = a.overdue;
        return (
          <div key={a.id} className="flex items-start gap-1.5 text-xs">
            <input
              type="checkbox"
              checked={done}
              disabled={done || isPending}
              onChange={() => complete(a.id)}
              aria-label={`Marcar como hecha: ${a.title}`}
              className="mt-0.5"
            />
            <div className="min-w-0 flex-1">
              <p className={done ? "truncate text-ink-faint line-through" : "truncate text-ink"}>{a.title}</p>
              <p className={overdue ? "text-xs text-warning" : "text-xs text-ink-muted"}>
                {a.dueAt ? new Date(a.dueAt).toLocaleDateString("es") : "sin fecha"}
                {a.assignee ? ` · ${a.assignee}` : ""}
                {a.source === "ai" ? " · IA" : ""}
                {overdue ? " · vencida" : ""}
              </p>
            </div>
          </div>
        );
      })}
      {error && <p className="text-xs text-warning">{error}</p>}
    </div>
  );
}
