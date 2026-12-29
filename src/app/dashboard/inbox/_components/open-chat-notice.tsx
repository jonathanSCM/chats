"use client";

import { useState } from "react";
import { MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatPhoneDisplay } from "@/lib/phone";
import { startChatAction } from "@/server/actions/inbox";
import type { OpenChatResult } from "@/server/services/open-chat";
import { TemplatePickerModal } from "./template-picker-modal";

export type ChatNotice = Exclude<OpenChatResult, { status: "open" }> | { status: "error"; reason: string };

/** Lo que se ve al llegar desde Seguimiento cuando no hay un chat para abrir: el motivo, o cómo iniciarlo. */
export function OpenChatNotice({
  notice,
  onClose,
  onStarted,
}: {
  notice: ChatNotice;
  onClose: () => void;
  onStarted: () => void;
}) {
  const accounts = notice.status === "new" ? notice.accounts : [];
  const [botId, setBotId] = useState(accounts[0]?.id ?? "");
  const [picking, setPicking] = useState(false);

  return (
    <div className="wa-wallpaper flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-lg border border-border bg-surface p-5 text-center">
        <MessageCircle size={22} className="mx-auto text-ink-faint" />
        {notice.status !== "error" && <p className="mt-2 font-display text-base font-semibold text-ink">{notice.client}</p>}
        {notice.status === "new" ? (
          <>
            <p className="text-sm text-ink-muted">{formatPhoneDisplay(notice.phone)}</p>
            <p className="mt-3 text-sm text-ink-muted">
              Todavía no tiene chat. WhatsApp exige que el primer mensaje sea una plantilla aprobada; cuando el cliente
              responda, podrás escribirle normalmente.
            </p>
            {accounts.length > 1 && (
              <label className="mt-3 block text-left text-xs text-ink-muted">
                Escribir desde
                <select
                  value={botId}
                  onChange={(e) => setBotId(e.target.value)}
                  className="mt-1 w-full rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-ink"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        ) : (
          <p className="mt-3 text-sm text-ink-muted">{notice.reason}</p>
        )}
        <div className="mt-4 flex justify-center gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Ver todos los chats
          </Button>
          {notice.status === "new" && (
            <Button type="button" onClick={() => setPicking(true)}>
              Iniciar chat
            </Button>
          )}
        </div>
      </div>
      {picking && notice.status === "new" && (
        <TemplatePickerModal
          botId={botId}
          send={(template) => startChatAction({ contactId: notice.contactId, botId, template })}
          onClose={() => setPicking(false)}
          onSent={onStarted}
        />
      )}
    </div>
  );
}
