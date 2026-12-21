"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";
import { MCP_TOOLS } from "@/lib/mcp-tool-catalog";

/** Conexión de Claude o ChatGPT al CRM: la URL, los pasos y las herramientas disponibles. Visible para el dueño, sin activar nada. */
export function McpConnectCard({ url }: { url: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const steps = [
    t("En Claude o ChatGPT, agrega un conector o servidor MCP nuevo."),
    t("Pega esta dirección."),
    t("Inicia sesión con tu cuenta del CRM y elige las organizaciones que quieres conectar. Solo aparecen las de las que eres dueño."),
    t("Pide algo como «¿qué oportunidades tengo en seguimiento?». El cliente consulta tu CRM. Solo puede proponer cambios si permitiste acciones, y tú confirmas cada uno."),
  ];
  const readTools = MCP_TOOLS.filter((tool) => !tool.action);
  const actionTools = MCP_TOOLS.filter((tool) => tool.action);

  return (
    <Card className="mb-6">
      <CardTitle className="mb-1">{t("Conectar Claude o ChatGPT (MCP)")}</CardTitle>
      <CardDescription className="mb-4">
        {t("Consulta oportunidades, reuniones, contactos, conversaciones y agenda desde tu asistente de IA. Las acciones (citas, mensajes, calificación) solo si lo permites al conectar.")}
      </CardDescription>

      <div className="flex items-center gap-2 rounded-md border border-border bg-surface-raised px-3 py-2">
        <p className="flex-1 break-all font-code text-xs text-ink">{url}</p>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            void navigator.clipboard.writeText(url).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            });
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? t("Copiada") : t("Copiar")}
        </Button>
      </div>

      <ol className="mt-4 list-decimal space-y-1.5 pl-5 text-sm text-ink-muted">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <details className="mt-5 group">
        <summary className="mb-2 cursor-pointer text-sm font-medium text-ink">{t("Herramientas disponibles")}</summary>
        <p className="mb-2 text-xs font-medium text-ink-muted">{t("Lectura")}</p>
        <ul className="mb-4 space-y-2">
          {readTools.map((tool) => (
            <li key={tool.name} className="text-sm">
              <code className="font-code text-xs text-ink">{tool.name}</code>
              <span className="text-ink-muted"> — {t(tool.description)}</span>
            </li>
          ))}
        </ul>
        <p className="mb-2 text-xs font-medium text-ink-muted">{t("Acciones (solo si permites acciones al conectar)")}</p>
        <ul className="space-y-2">
          {actionTools.map((tool) => (
            <li key={tool.name} className="text-sm">
              <code className="font-code text-xs text-ink">{tool.name}</code>
              <span className="text-ink-muted"> — {t(tool.description)}</span>
            </li>
          ))}
        </ul>
      </details>
      <p className="mt-3 text-xs text-ink-faint">
        {t("El acceso dura 30 días. Para cortarlo, quita tu propiedad de la organización o pide que se revoque.")}
      </p>
    </Card>
  );
}
