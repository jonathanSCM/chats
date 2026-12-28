"use client";

import { useState, useTransition } from "react";
import { updateContactAction } from "@/server/actions/conversation-panel";
import { Input, Label } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export interface ContactCard {
  id: string;
  fullName: string;
  phone: string;
  email: string;
  company: string;
  taxId: string;
  jobTitle: string;
  city: string;
  country: string;
  source: string;
  /** Con chat de WhatsApp el teléfono no se cambia: es lo que une al cliente con su conversación. */
  hasConversation: boolean;
}

const FIELDS = [
  { name: "fullName", label: "Nombre", max: 120 },
  { name: "phone", label: "Teléfono (con código de país)", max: 30 },
  { name: "company", label: "Empresa", max: 120 },
  { name: "taxId", label: "RUC / NIT", max: 30 },
  { name: "jobTitle", label: "Cargo", max: 80 },
  { name: "email", label: "Correo", max: 160, type: "email" },
  { name: "city", label: "Ciudad", max: 80 },
  { name: "country", label: "País", max: 80 },
  { name: "source", label: "Origen (de dónde viene)", max: 80 },
] as const;

/** Ficha del cliente desde Seguimiento: se puede completar aunque nunca haya escrito por WhatsApp. */
export function ContactCardForm({ contact, onClose }: { contact: ContactCard; onClose: () => void }) {
  const [values, setValues] = useState<ContactCard>(contact);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData();
    for (const field of FIELDS) {
      if (field.name === "phone" && contact.hasConversation) continue;
      data.set(field.name, values[field.name]);
    }
    startTransition(async () => {
      setError(null);
      const result = await updateContactAction(contact.id, { error: null }, data);
      if (result.error) setError(result.error);
      else onClose();
    });
  }

  return (
    <form onSubmit={submit} className="mb-4 space-y-3 rounded-lg border border-border bg-surface-2/40 p-3">
      <p className="text-xs font-semibold text-ink-muted">Ficha del cliente</p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {FIELDS.map((field) => {
          const locked = field.name === "phone" && contact.hasConversation;
          return (
            <div key={field.name} className="space-y-1">
              <Label htmlFor={`contact-${field.name}`}>{field.label}</Label>
              <Input
                id={`contact-${field.name}`}
                type={"type" in field ? field.type : "text"}
                maxLength={field.max}
                value={values[field.name]}
                disabled={isPending || locked}
                onChange={(e) => setValues((current) => ({ ...current, [field.name]: e.target.value }))}
                className="py-1.5 text-xs"
              />
              {locked && <p className="text-[11px] text-ink-faint">Tiene chat de WhatsApp: el número no se cambia.</p>}
            </div>
          );
        })}
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" variant="secondary" disabled={isPending} className="py-1.5 text-xs">
          {isPending ? "Guardando…" : "Guardar ficha"}
        </Button>
        <Button type="button" variant="secondary" disabled={isPending} onClick={onClose} className="py-1.5 text-xs">
          Cancelar
        </Button>
      </div>
    </form>
  );
}
