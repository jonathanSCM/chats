"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Card, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/client";

/** Conexión de Claude o ChatGPT al CRM: la URL y los pasos. Visible para el dueño, sin activar nada. */
export function McpConnectCard({ url }: { url: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const steps = [
    t("En Claude o ChatGPT, agrega un conector o servidor MCP nuevo."),
    t("Pega esta dirección."),
    t("Inicia sesión con tu cuenta del CRM y elige las organizaciones que quieres conectar. Solo aparecen las de las que eres dueño."),
    t("Pide algo como «¿qué oportunidades tengo en seguimiento?». El cliente consulta tu CRM; solo puede leer."),
  ];

  return (
    <Card className="mb-6">
      <CardTitle className="mb-1">{t("Conectar Claude o ChatGPT (MCP)")}</CardTitle>
      <CardDescription className="mb-4">
        {t("Consulta oportunidades, reuniones, contactos, conversaciones y agenda desde tu asistente de IA. Solo lectura.")}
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
      <p className="mt-3 text-xs text-ink-faint">
        {t("El acceso dura 30 días. Para cortarlo, quita tu propiedad de la organización o pide que se revoque.")}
      </p>
    </Card>
  );
}
