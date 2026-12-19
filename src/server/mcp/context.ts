import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

/** Organización de la llamada en curso: cada herramienta corre dentro de la que eligió quien la llama. */
const current = new AsyncLocalStorage<string>();

export function orgNow(): string {
  const org = current.getStore();
  if (!org) throw new Error("Herramienta MCP ejecutada fuera de una organización.");
  return org;
}

export function runInOrganization<T>(organizationId: string, fn: () => T): T {
  return current.run(organizationId, fn);
}

/**
 * Argumentos de una herramienta. El SDK los valida con su inputSchema antes de llegar aquí; el tipo se deja abierto
 * para no repetir la forma de cada consulta.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolArgs = any;

/** Campo opcional que todas las herramientas aceptan para elegir la organización. */
export const organizationField = {
  organizacionId: z.string().min(1).max(100).optional().describe(
    "ID de la organización a consultar. Si la cuenta tiene varias, es obligatorio.",
  ),
};

/**
 * Elige la organización de una llamada: la pedida si está autorizada; si no se pide, la única autorizada.
 * Nunca devuelve una organización fuera de la lista autorizada.
 */
export function pickOrganization(allowed: string[], requested: string | undefined): { ok: true; organizationId: string } | { ok: false; error: string } {
  if (requested) {
    return allowed.includes(requested)
      ? { ok: true, organizationId: requested }
      : { ok: false, error: "Esa organización no está autorizada para esta conexión." };
  }
  if (allowed.length === 1) return { ok: true, organizationId: allowed[0] };
  return { ok: false, error: "Indica organizacionId: esta conexión tiene varias organizaciones autorizadas." };
}
