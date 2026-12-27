/**
 * Guardado de formularios por una ruta propia en vez de una Server Action. Next manda las Server
 * Actions de una pestaña de a una: si un envío de WhatsApp se demora, lo que viene detrás ni
 * siquiera sale del navegador, y al recargar se pierde. Un fetch no espera a nadie, y con un
 * tiempo máximo la pantalla nunca se queda para siempre en "Guardando…".
 */

export interface FormPostResult {
  error: string | null;
  message?: string;
  opportunityId?: string;
}

export const FORM_POST_TIMEOUT_MS = 20_000;

const TIMEOUT_ERROR =
  "El servidor tardó demasiado y no sabemos si se guardó. Lo que escribiste sigue aquí: vuelve a intentarlo.";
const NETWORK_ERROR =
  "No se pudo conectar con el servidor. Lo que escribiste sigue aquí: revisa tu conexión y vuelve a intentarlo.";
const SERVER_ERROR = "No se pudo guardar. Lo que escribiste sigue aquí: vuelve a intentarlo.";
const SESSION_ERROR =
  "Tu sesión se cerró. Entra de nuevo en otra pestaña y vuelve a guardar aquí: lo que escribiste no se pierde.";

/** Nunca lanza: cualquier falla vuelve como `error`, para que el formulario conserve lo escrito. */
export async function postForm(
  url: string,
  fields: Record<string, string>,
  timeoutMs = FORM_POST_TIMEOUT_MS,
): Promise<FormPostResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
      signal: controller.signal,
    });
    if (res.status === 401) return { error: SESSION_ERROR };
    const body = (await res.json()) as FormPostResult;
    if (typeof body?.error === "string") return body;
    return res.ok ? body : { error: SERVER_ERROR };
  } catch (error) {
    if (controller.signal.aborted) return { error: TIMEOUT_ERROR };
    // Una respuesta que no es JSON (una página de error del proxy, por ejemplo) no es falta de conexión.
    return { error: error instanceof SyntaxError ? SERVER_ERROR : NETWORK_ERROR };
  } finally {
    clearTimeout(timer);
  }
}
