import { redirect } from "next/navigation";
import { auth } from "@/server/auth";
import { findMcpClient, isAllowedRedirectUri, ownerOrganizations } from "@/server/mcp/oauth";
import { decideMcpAccessAction } from "./actions";

export const metadata = { title: "Permitir acceso al CRM — ProShop" };

const ERRORS: Record<string, string> = {
  solicitud: "La solicitud de acceso no es válida. Vuelve a intentarlo desde tu cliente MCP.",
  sin_organizaciones: "Marca al menos una organización.",
};

/**
 * Pantalla de consentimiento para clientes MCP: la persona elige con qué organizaciones de las que es dueña
 * puede trabajar el cliente. No se muestra nada si la solicitud no es válida.
 */
export default async function McpAuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][]);
  const session = await auth();
  if (!session?.user?.id) redirect(`/login?callbackUrl=${encodeURIComponent(`/mcp/oauth/authorize?${query}`)}`);

  const clientId = params.client_id ?? "";
  const redirectUri = params.redirect_uri ?? "";
  const challenge = params.code_challenge ?? "";
  const valid =
    params.response_type === "code" &&
    params.code_challenge_method === "S256" &&
    /^[A-Za-z0-9_-]{43}$/.test(challenge) &&
    isAllowedRedirectUri(redirectUri);
  const client = valid ? await findMcpClient(clientId) : null;
  if (!client || !client.redirectUris.includes(redirectUri)) {
    return (
      <main className="mx-auto max-w-lg px-6 py-16">
        <h1 className="mb-3 text-xl font-semibold">No se puede continuar</h1>
        <p className="text-sm text-ink-muted">La solicitud de acceso no es válida o el cliente no está registrado.</p>
      </main>
    );
  }

  const orgs = await ownerOrganizations(session.user.id);
  const error = params.error ? ERRORS[params.error] : null;

  return (
    <main className="mx-auto max-w-lg px-6 py-16">
      <h1 className="mb-2 text-xl font-semibold">Permitir acceso al CRM</h1>
      <p className="mb-6 text-sm text-ink-muted">
        <strong className="text-ink">{client.name}</strong> quiere consultar tu CRM: oportunidades, reuniones, contactos,
        conversaciones y agenda. Solo puede leer. Elige las organizaciones que puede ver.
      </p>

      {orgs.length === 0 ? (
        <p className="text-sm text-danger">No eres dueño de ninguna organización, así que no hay nada que autorizar.</p>
      ) : (
        <form action={decideMcpAccessAction} className="space-y-5">
          <input type="hidden" name="client_id" value={clientId} />
          <input type="hidden" name="redirect_uri" value={redirectUri} />
          <input type="hidden" name="code_challenge" value={challenge} />
          {params.state && <input type="hidden" name="state" value={params.state} />}

          <fieldset className="space-y-2">
            {orgs.map((org) => (
              <label key={org.id} className="flex items-center gap-3 rounded-md border border-border px-3 py-2 text-sm">
                <input type="checkbox" name="org" value={org.id} defaultChecked={orgs.length === 1} />
                <span>{org.name}</span>
              </label>
            ))}
          </fieldset>

          <label className="flex items-start gap-3 rounded-md border border-border px-3 py-2 text-sm">
            <input type="checkbox" name="acciones" value="1" className="mt-1" />
            <span>
              <strong className="text-ink">Permitir acciones</strong>
              <span className="block text-ink-muted">
                Reprogramar y cancelar citas, y enviar mensajes a tus clientes. Cada acción muestra antes lo que va a hacer y
                necesita tu confirmación. Los mensajes quedan marcados como enviados por el asistente.
              </span>
            </span>
          </label>

          {error && <p className="text-sm text-danger">{error}</p>}

          <div className="flex gap-2">
            <button name="decision" value="allow" className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink">
              Permitir
            </button>
            <button name="decision" value="deny" formNoValidate className="rounded-md border border-border px-4 py-2 text-sm">
              Cancelar
            </button>
          </div>
        </form>
      )}
    </main>
  );
}
