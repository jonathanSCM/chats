import { randomUUID, randomBytes } from "node:crypto";
import { google, type calendar_v3 } from "googleapis";
import { prisma } from "@/server/db/client";
import { proshopEventStyle } from "@/lib/google-event-style";

/**
 * Calendario de Google *personal* de cada usuario (a diferencia de
 * `google-calendar.ts`, que usa una sola cuenta compartida por toda la
 * plataforma). Cuando un usuario conecta el suyo desde Ajustes, sus reuniones
 * se crean/editan en el calendario de destino que elija (o en el principal si
 * no eligió) — con sincronización en las dos direcciones vía
 * `calendar.events.watch` sobre ese mismo calendario.
 */

/**
 * Cliente OAuth SEPARADO del que usa el bot compartido (google-calendar.ts,
 * GOOGLE_CLIENT_ID/SECRET) -- ese es de tipo "Escritorio" (flujo por
 * localhost, ver scripts/get-google-refresh-token.ts) y Google no deja
 * agregarle una URI de redirección web de verdad. Este es de tipo
 * "Aplicación web", con /api/oauth/google-calendar/callback autorizado.
 */
function requireGoogleClientCreds(): { clientId: string; clientSecret: string } {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      "Google Calendar (por usuario) no está configurado en el servidor (faltan GOOGLE_CALENDAR_CLIENT_ID/GOOGLE_CALENDAR_CLIENT_SECRET).",
    );
  }
  return { clientId, clientSecret };
}

function redirectUri(): string {
  const appUrl = process.env.NEXTAUTH_URL;
  if (!appUrl) throw new Error("NEXTAUTH_URL no está configurada.");
  return `${appUrl}/api/oauth/google-calendar/callback`;
}

// Se pide el permiso completo `calendar`, el que la aplicación ya tiene declarado en Google Cloud: cubre listar calendarios
// (elegir destino), crear/editar eventos y consultar ocupado/libre. Pedir los acotados obligaría a declararlos y verificarlos.
const SCOPE_BASE = "https://www.googleapis.com/auth/";
const SCOPES = [`${SCOPE_BASE}calendar`, `${SCOPE_BASE}userinfo.email`];
/** Lo mínimo que el CRM necesita si no se concedió el permiso completo. */
const CALENDAR_SCOPES = ["calendar.calendarlist.readonly", "calendar.events", "calendar.freebusy"].map((s) => SCOPE_BASE + s);

/** Google deja desmarcar permisos uno por uno: devuelve los que faltan (ninguno si concedió el completo). */
export function missingCalendarScopes(granted: string | null | undefined): string[] {
  if (!granted) return []; // Google no informó los permisos: no se puede afirmar que falte alguno
  const set = new Set(granted.split(/\s+/));
  if (set.has(`${SCOPE_BASE}calendar`)) return [];
  return CALENDAR_SCOPES.filter((s) => !set.has(s));
}

export function isGoogleCalendarOAuthEnabled(): boolean {
  return Boolean(
    process.env.GOOGLE_CALENDAR_CLIENT_ID && process.env.GOOGLE_CALENDAR_CLIENT_SECRET && process.env.NEXTAUTH_URL,
  );
}

/**
 * `state` lleva el userId firmado implícitamente por venir de una sesión ya
 * autenticada en `/api/oauth/google-calendar/connect` -- no hace falta un
 * JWT propio, ese endpoint ya exige sesión antes de generar esta URL.
 */
export function buildGoogleCalendarAuthUrl(userId: string): string {
  const { clientId, clientSecret } = requireGoogleClientCreds();
  const client = new google.auth.OAuth2(clientId, clientSecret, redirectUri());
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent", // fuerza a que SIEMPRE devuelva refresh_token, no solo la primera vez
    scope: SCOPES,
    state: userId,
  });
}

export async function exchangeGoogleCalendarCode(code: string, userId: string): Promise<void> {
  const { clientId, clientSecret } = requireGoogleClientCreds();
  const client = new google.auth.OAuth2(clientId, clientSecret, redirectUri());
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token || !tokens.access_token || !tokens.expiry_date) {
    throw new Error(
      "Google no devolvió un refresh_token -- si ya habías conectado esta cuenta antes, desconectala primero y volvé a intentar.",
    );
  }
  if (missingCalendarScopes(tokens.scope).length > 0) {
    throw new Error("Faltan permisos: vuelve a conectar y marca todas las casillas de Google Calendar.");
  }
  client.setCredentials(tokens);

  const oauth2 = google.oauth2({ version: "v2", auth: client });
  const { data } = await oauth2.userinfo.get();
  if (!data.email) throw new Error("Google no devolvió el email de la cuenta conectada.");

  // Si conecta OTRA cuenta de Google, el calendario elegido antes no existe en ella: se olvida.
  const previous = await prisma.googleCalendarAccount.findUnique({ where: { userId }, select: { googleEmail: true } });
  const otherAccount = Boolean(previous && previous.googleEmail !== data.email);

  // En otra cuenta no existen las copias anteriores: se olvidan para que se creen de nuevo en la nueva.
  if (otherAccount) await prisma.meetingMemberCopy.deleteMany({ where: { userId } }).catch(() => {});

  await prisma.googleCalendarAccount.upsert({
    where: { userId },
    create: {
      userId,
      googleEmail: data.email,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      tokenExpiresAt: new Date(tokens.expiry_date),
    },
    update: {
      ...(otherAccount ? { destinationCalendarId: null, destinationCalendarName: null, syncToken: null } : {}),
      googleEmail: data.email,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      tokenExpiresAt: new Date(tokens.expiry_date),
    },
  });

  await startWatch(userId).catch((error) => {
    // La conexión en sí ya quedó guardada y sirve para el sentido CRM→Google
    // aunque esto falle -- no se corta todo el flujo por esto.
    console.warn(`[google-calendar-user] No se pudo suscribir a notificaciones para ${userId}:`, error);
  });
}

async function getClientForAccount(account: {
  refreshToken: string;
  accessToken: string;
  tokenExpiresAt: Date;
  userId: string;
}) {
  const { clientId, clientSecret } = requireGoogleClientCreds();
  const client = new google.auth.OAuth2(clientId, clientSecret);
  client.setCredentials({
    refresh_token: account.refreshToken,
    access_token: account.accessToken,
    expiry_date: account.tokenExpiresAt.getTime(),
  });
  // Persiste el access_token renovado -- sin esto, cada llamada volvería a
  // pedir uno nuevo con el refresh_token en vez de reusar el vigente.
  client.on("tokens", (tokens) => {
    if (!tokens.access_token || !tokens.expiry_date) return;
    void prisma.googleCalendarAccount
      .update({
        where: { userId: account.userId },
        data: { accessToken: tokens.access_token, tokenExpiresAt: new Date(tokens.expiry_date) },
      })
      .catch(() => {});
  });
  return client;
}

async function getCalendarClientForUser(
  userId: string,
): Promise<{ calendar: calendar_v3.Calendar; accountId: string; calendarId: string } | null> {
  const account = await prisma.googleCalendarAccount.findUnique({ where: { userId } });
  if (!account) return null;
  const client = await getClientForAccount(account);
  return {
    calendar: google.calendar({ version: "v3", auth: client }),
    accountId: account.id,
    calendarId: account.destinationCalendarId || "primary", // donde se crean las reuniones nuevas
  };
}

export interface WritableCalendar {
  id: string;
  name: string;
}

/**
 * Calendarios de la cuenta conectada donde la persona puede escribir y que sirven de destino. El principal también se
 * ofrece, con su identificador real (el correo de la cuenta): así la elección queda guardada y las reuniones conjuntas
 * la aceptan como destino.
 */
export async function listWritableCalendars(userId: string): Promise<WritableCalendar[]> {
  const client = await getCalendarClientForUser(userId);
  if (!client) return [];
  const out: WritableCalendar[] = [];
  let pageToken: string | undefined;
  do {
    const page = await client.calendar.calendarList.list({ minAccessRole: "writer", pageToken, maxResults: 250 });
    for (const item of page.data.items ?? []) {
      if (!item.id || item.deleted) continue;
      if (item.primary) out.push({ id: item.id, name: `Mi calendario principal${item.summary ? ` (${item.summary})` : ""}` });
      else out.push({ id: item.id, name: item.summaryOverride || item.summary || item.id });
    }
    pageToken = page.data.nextPageToken ?? undefined;
  } while (pageToken);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const FREEBUSY_MAX_CALENDARS = 50; // tope de la API por consulta

/**
 * Ocupado de una persona en TODOS sus calendarios (el principal incluido), con su propia conexión. Si Google no puede
 * responder por uno de SU agenda (principal, destino o donde puede escribir) se lanza un error: es preferible no ofrecer
 * horarios a ofrecerlos a ciegas. Si el que falla es uno ajeno en solo lectura (feriados, suscripciones, el de otra
 * persona), se omite y se devuelve su nombre en `skipped` para avisar, sin bloquear todo.
 */
export async function getUserBusy(
  userId: string,
  from: Date,
  to: Date,
): Promise<{ busy: { start: number; end: number }[]; skipped: string[] }> {
  const client = await getCalendarClientForUser(userId);
  if (!client) throw new Error("Este usuario no tiene Google Calendar conectado.");

  const calendars: { id: string; name: string; own: boolean }[] = [];
  let pageToken: string | undefined;
  do {
    const page = await client.calendar.calendarList.list({ pageToken, maxResults: 250, showHidden: true });
    for (const item of page.data.items ?? []) {
      if (!item.id || item.deleted) continue;
      // Solo se considera ajeno cuando Google dice expresamente que es de solo lectura.
      const readOnly = item.accessRole === "reader" || item.accessRole === "freeBusyReader";
      const own = !readOnly || Boolean(item.primary) || item.id === client.calendarId;
      calendars.push({ id: item.id, name: item.summaryOverride || item.summary || item.id, own });
    }
    pageToken = page.data.nextPageToken ?? undefined;
  } while (pageToken);
  if (calendars.length === 0) throw new Error("Google no devolvió ningún calendario.");

  const busy: { start: number; end: number }[] = [];
  const skipped: string[] = [];
  for (let i = 0; i < calendars.length; i += FREEBUSY_MAX_CALENDARS) {
    const chunk = calendars.slice(i, i + FREEBUSY_MAX_CALENDARS);
    const { data } = await client.calendar.freebusy.query({
      requestBody: { timeMin: from.toISOString(), timeMax: to.toISOString(), items: chunk.map((c) => ({ id: c.id })) },
    });
    for (const calendar of chunk) {
      const result = data.calendars?.[calendar.id];
      if (!result || result.errors?.length) {
        if (calendar.own) throw new CalendarBusyError(calendar.name, result?.errors?.[0]?.reason ?? "sin respuesta");
        skipped.push(calendar.name);
        continue;
      }
      for (const period of result.busy ?? []) {
        const start = Date.parse(period.start ?? "");
        const end = Date.parse(period.end ?? "");
        if (Number.isNaN(start) || Number.isNaN(end)) throw new CalendarBusyError(calendar.name, "respuesta no válida");
        busy.push({ start, end });
      }
    }
  }
  return { busy, skipped };
}

export class CalendarBusyError extends Error {
  constructor(
    public calendarName: string,
    reason: string,
  ) {
    super(`No se pudo consultar el calendario «${calendarName}» (${reason}).`);
    this.name = "CalendarBusyError";
  }
}

/**
 * Guarda el calendario de destino (o `null` para volver al principal) y mueve la sincronización Google → CRM a ese
 * calendario. Solo acepta calendarios donde la persona puede escribir.
 */
export async function setDestinationCalendar(userId: string, calendarId: string | null): Promise<WritableCalendar | null> {
  let chosen: WritableCalendar | null = null;
  if (calendarId) {
    chosen = (await listWritableCalendars(userId)).find((c) => c.id === calendarId) ?? null;
    if (!chosen) throw new Error("Ese calendario ya no está disponible o no puedes escribir en él.");
  }
  await stopWatch(userId).catch(() => {}); // mientras todavía apunta a la suscripción anterior
  await prisma.googleCalendarAccount.update({
    where: { userId },
    data: {
      destinationCalendarId: chosen?.id ?? null,
      destinationCalendarName: chosen?.name ?? null,
      syncToken: null, // el marcador de sincronización es de un calendario concreto
      watchChannelId: null,
      watchResourceId: null,
      watchToken: null,
      watchExpiresAt: null,
    },
  });
  await startWatch(userId).catch((error) => {
    console.warn(`[google-calendar-user] No se pudo suscribir al nuevo calendario de ${userId}:`, error); // el cron reintenta
  });
  return chosen;
}

/**
 * "ok" = Google aceptó renovar el acceso; "broken" = la conexión murió (la persona revocó el acceso, cambió su
 * contraseña, venció…) y hay que volver a conectar; "unknown" = no se pudo comprobar ahora (red, Google caído).
 */
export type CalendarConnectionStatus = "ok" | "broken" | "unknown";

/** Un error de Google que significa "este permiso ya no vale" (no un fallo pasajero). */
export function isRevokedGrantError(error: unknown): boolean {
  const e = error as { code?: number | string; message?: string; response?: { data?: { error?: string } } };
  const text = `${e?.message ?? ""} ${e?.response?.data?.error ?? ""}`;
  return /invalid_grant|unauthorized_client|invalid_client/i.test(text) || e?.code === 401;
}

/**
 * Comprueba de verdad, pidiéndole a Google un acceso nuevo, si cada conexión sigue viva. Se usa para mostrar al
 * dueño (y a la propia persona) cuándo una conexión se cayó, en vez de seguir diciendo "Conectado" hasta que falle
 * una reunión. Corre en paralelo y con tope de tiempo para no trabar la pantalla.
 */
export async function checkCalendarConnections(userIds: string[]): Promise<Map<string, CalendarConnectionStatus>> {
  const result = new Map<string, CalendarConnectionStatus>();
  if (userIds.length === 0) return result;
  const accounts = await prisma.googleCalendarAccount.findMany({ where: { userId: { in: userIds } } });
  await Promise.all(
    accounts.map(async (account) => {
      try {
        const client = await getClientForAccount(account);
        const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 6000));
        await Promise.race([client.refreshAccessToken(), timeout]);
        result.set(account.userId, "ok");
      } catch (error) {
        result.set(account.userId, isRevokedGrantError(error) ? "broken" : "unknown");
      }
    }),
  );
  return result;
}

/** La zona horaria de la organización activa de esa persona (para marcar la zona de los eventos que se le crean). */
async function timeZoneOfUserOrg(userId: string): Promise<string | undefined> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { organization: { select: { timezone: true } } } });
  return user?.organization?.timezone || undefined;
}

export async function hasGoogleCalendarConnected(userId: string): Promise<boolean> {
  const account = await prisma.googleCalendarAccount.findUnique({ where: { userId }, select: { id: true } });
  return Boolean(account);
}

export interface CreatedUserMeetEvent {
  meetingUrl: string | null;
  eventId: string;
  /** Calendario donde quedó el evento; hay que guardarlo para editarlo o cancelarlo después. */
  calendarId: string;
}

/**
 * Crea el evento en el calendario de destino del usuario -- siempre que esté
 * conectado, sin importar cómo haya quedado la reunión: con un link propio
 * ya pegado a mano (`existingMeetingUrl`, se usa tal cual, sin pedirle a
 * Calendar que genere uno nuevo), con "Crear con Google Meet" tildado y sin
 * link (`generateMeetLink`, ahí sí genera uno), o sin ninguna de las dos
 * (reunión sin videollamada -- igual se refleja en el calendario, solo que
 * sin conferenceData).
 */
export async function createUserMeetEvent({
  userId,
  summary,
  scheduledAt,
  durationMinutes,
  attendeeEmails,
  silentAttendeeEmails,
  existingMeetingUrl,
  generateMeetLink,
  timeZone,
  description,
  requireDestination,
}: {
  userId: string;
  summary: string;
  scheduledAt: Date;
  durationMinutes: number;
  attendeeEmails?: string[];
  /** Gente del equipo que asiste: queda en el evento ya aceptada y SIN correo de invitación. */
  silentAttendeeEmails?: string[];
  existingMeetingUrl?: string | null;
  generateMeetLink?: boolean;
  description?: string;
  /** Falla en vez de usar el calendario principal si no hay uno de destino (reuniones conjuntas). */
  requireDestination?: boolean;
  /** Zona horaria del evento; sin ella, la de la organización activa de la persona. */
  timeZone?: string;
}): Promise<CreatedUserMeetEvent> {
  const client = await getCalendarClientForUser(userId);
  if (!client) throw new Error("Este usuario no tiene Google Calendar conectado.");
  if (requireDestination && client.calendarId === "primary") throw new Error("Este usuario no eligió un calendario de destino.");
  const endAt = new Date(scheduledAt.getTime() + durationMinutes * 60_000);
  const tz = timeZone ?? (await timeZoneOfUserOrg(userId));

  const res = await client.calendar.events.insert({
    calendarId: client.calendarId,
    conferenceDataVersion: generateMeetLink && !existingMeetingUrl ? 1 : undefined,
    sendUpdates: attendeeEmails?.length ? "all" : "none",
    requestBody: {
      summary,
      description,
      ...proshopEventStyle(),
      start: { dateTime: scheduledAt.toISOString(), ...(tz ? { timeZone: tz } : {}) },
      end: { dateTime: endAt.toISOString(), ...(tz ? { timeZone: tz } : {}) },
      location: existingMeetingUrl ?? undefined,
      conferenceData:
        generateMeetLink && !existingMeetingUrl
          ? { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } }
          : undefined,
      attendees: attendeeEmails?.map((email) => ({ email })),
    },
  });

  const eventId = res.data.id;
  if (!eventId) throw new Error("Google Calendar no devolvió el evento creado.");

  // En una segunda llamada porque el aviso por correo es por pedido, no por invitado: primero el cliente (con correo) y
  // después el equipo (sin correo). Si falla, la cita ya está creada: se reintenta una vez y se deja registrado.
  if (silentAttendeeEmails?.length) {
    const attendees = [
      ...(res.data.attendees ?? []),
      ...silentAttendeeEmails.map((email) => ({ email, responseStatus: "accepted" })),
    ];
    const add = () => client.calendar.events.patch({ calendarId: client.calendarId, eventId, sendUpdates: "none", requestBody: { attendees } });
    await add()
      .catch(() => add())
      .catch((error) => console.error("[google-calendar-user] No se pudo agregar al equipo a la cita:", error));
  }
  const meetingUrl = existingMeetingUrl ?? res.data.hangoutLink ?? null;
  return { meetingUrl, eventId, calendarId: client.calendarId };
}

export async function updateUserMeetEvent({
  userId,
  eventId,
  scheduledAt,
  durationMinutes,
  timeZone,
  calendarId,
  summary,
}: {
  userId: string;
  eventId: string;
  /** El guardado en la reunión; null = reuniones de antes, en el principal. */
  calendarId?: string | null;
  /** Solo si cambió el título. */
  summary?: string;
  scheduledAt: Date;
  durationMinutes: number;
  /** Zona horaria del evento; sin ella, la de la organización activa de la persona. */
  timeZone?: string;
}): Promise<void> {
  const client = await getCalendarClientForUser(userId);
  if (!client) return;
  const endAt = new Date(scheduledAt.getTime() + durationMinutes * 60_000);
  const tz = timeZone ?? (await timeZoneOfUserOrg(userId));
  await client.calendar.events.patch({
    calendarId: calendarId || "primary",
    eventId,
    sendUpdates: "all",
    requestBody: {
      ...(summary ? { summary } : {}),
      start: { dateTime: scheduledAt.toISOString(), ...(tz ? { timeZone: tz } : {}) },
      end: { dateTime: endAt.toISOString(), ...(tz ? { timeZone: tz } : {}) },
    },
  });
}

export async function cancelUserMeetEvent({
  userId,
  eventId,
  calendarId,
}: {
  userId: string;
  eventId: string;
  calendarId?: string | null;
}): Promise<void> {
  const client = await getCalendarClientForUser(userId);
  if (!client) return;
  await client.calendar.events.delete({ calendarId: calendarId || "primary", eventId, sendUpdates: "all" }).catch((error) => {
    if (error?.code !== 404 && error?.code !== 410) throw error;
  });
}

/**
 * Suscribe a notificaciones push de Calendar (habilita el sentido
 * Google→CRM). El canal vence solo (Google lo corta después de un tiempo),
 * por eso `watchExpiresAt` se revisa periódicamente para renovarlo -- ver
 * `renewExpiringGoogleCalendarWatches`.
 */
export async function startWatch(userId: string): Promise<void> {
  const client = await getCalendarClientForUser(userId);
  if (!client) return;
  const appUrl = process.env.NEXTAUTH_URL;
  if (!appUrl) return;

  const channelId = randomUUID();
  const watchToken = randomBytes(24).toString("hex");

  const res = await client.calendar.events.watch({
    calendarId: client.calendarId,
    requestBody: {
      id: channelId,
      type: "web_hook",
      address: `${appUrl}/api/webhooks/google-calendar`,
      token: watchToken,
    },
  });

  await prisma.googleCalendarAccount.update({
    where: { userId },
    data: {
      watchChannelId: channelId,
      watchResourceId: res.data.resourceId ?? null,
      watchToken,
      watchExpiresAt: res.data.expiration ? new Date(Number(res.data.expiration)) : null,
    },
  });

  // Un canal nuevo no trae syncToken -- hace falta una vuelta de sync
  // "completa" (filtrada a partir de ahora) solo para conseguirlo; los
  // eventos que devuelve acá se descartan, total v1 no importa nada
  // preexistente del calendario personal (ver el job de sync).
  let pageToken: string | undefined;
  let syncToken: string | null = null;
  do {
    const page = await client.calendar.events.list({
      calendarId: client.calendarId,
      timeMin: new Date().toISOString(),
      singleEvents: true,
      pageToken,
    });
    pageToken = page.data.nextPageToken ?? undefined;
    if (page.data.nextSyncToken) syncToken = page.data.nextSyncToken;
  } while (pageToken);

  if (syncToken) {
    await prisma.googleCalendarAccount.update({ where: { userId }, data: { syncToken } });
  }
}

export async function stopWatch(userId: string): Promise<void> {
  const account = await prisma.googleCalendarAccount.findUnique({ where: { userId } });
  if (!account?.watchChannelId || !account.watchResourceId) return;
  const client = await getCalendarClientForUser(userId);
  if (!client) return;
  await client.calendar.channels
    .stop({ requestBody: { id: account.watchChannelId, resourceId: account.watchResourceId } })
    .catch(() => {});
}

// ─── Copias de las reuniones del equipo en el calendario propio de cada persona ─────────────────

function googleCode(error: unknown): number | undefined {
  return (error as { code?: number })?.code;
}

/** ¿La persona ya tiene ese evento en su calendario principal? (es invitada: no necesita copia). */
export async function userHasEvent(userId: string, eventId: string): Promise<boolean> {
  const client = await getCalendarClientForUser(userId);
  if (!client) return false;
  try {
    const res = await client.calendar.events.get({ calendarId: "primary", eventId });
    return res.data.status !== "cancelled";
  } catch (error) {
    if (googleCode(error) === 404 || googleCode(error) === 410) return false;
    throw error;
  }
}

/** Calendario donde se guardan las copias de esta persona: el de destino que eligió o, si no, el principal. */
export async function userCopyCalendarId(userId: string): Promise<string | null> {
  const account = await prisma.googleCalendarAccount.findUnique({ where: { userId }, select: { destinationCalendarId: true } });
  return account ? account.destinationCalendarId || "primary" : null;
}

/** Crea o corrige la copia con un id fijo: nunca se duplica, y si alguien la borró se vuelve a poner. */
export async function saveUserCopy(userId: string, calendarId: string, eventId: string, body: calendar_v3.Schema$Event): Promise<void> {
  const client = await getCalendarClientForUser(userId);
  if (!client) throw new Error("Este usuario no tiene Google Calendar conectado.");
  const { calendar } = client;
  try {
    await calendar.events.patch({ calendarId, eventId, sendUpdates: "none", requestBody: body });
    return;
  } catch (error) {
    if (googleCode(error) !== 404 && googleCode(error) !== 410) throw error;
  }
  try {
    await calendar.events.insert({ calendarId, sendUpdates: "none", requestBody: { ...body, id: eventId } });
  } catch (error) {
    if (googleCode(error) !== 409) throw error;
    // El id existió y se borró: Google no deja reutilizarlo con insert, pero sí restaurarlo con update.
    await calendar.events.update({ calendarId, eventId, sendUpdates: "none", requestBody: body });
  }
}

export async function deleteUserCopy(userId: string, calendarId: string, eventId: string): Promise<void> {
  const client = await getCalendarClientForUser(userId);
  if (!client) return; // sin conexión ya no se puede tocar su calendario
  await client.calendar.events.delete({ calendarId, eventId, sendUpdates: "none" }).catch((error) => {
    if (googleCode(error) !== 404 && googleCode(error) !== 410) throw error;
  });
}

export async function disconnectGoogleCalendar(userId: string): Promise<void> {
  // Antes de perder el acceso se quitan de su calendario las copias de reuniones que puso el CRM.
  const copies = await prisma.meetingMemberCopy.findMany({ where: { userId, eventId: { not: null } } }).catch(() => []);
  for (const copy of copies) {
    await deleteUserCopy(userId, copy.calendarId as string, copy.eventId as string).catch(() => {});
  }
  await prisma.meetingMemberCopy.deleteMany({ where: { userId } }).catch(() => {});
  await stopWatch(userId).catch(() => {});
  await prisma.googleCalendarAccount.delete({ where: { userId } }).catch(() => {});
}

/** Usado por el job de sync (Google → CRM) -- ver jobs/handlers/google-calendar-sync.ts. */
export async function getCalendarForSync(userId: string) {
  return getCalendarClientForUser(userId);
}

/**
 * Los canales de `calendar.events.watch` vencen solos -- en vez de un job
 * que se reprograma a sí mismo (el mismo patrón que se rompió en
 * `vexa_bot_poll`: reprogramarse con la misma uniqueKey se pisa con el DONE
 * posterior), esto se cuelga del cron de un minuto que ya existe
 * (api/cron/tick) -- un chequeo barato, nada que encolar.
 */
export async function renewExpiringGoogleCalendarWatches(): Promise<void> {
  const soon = new Date(Date.now() + 48 * 60 * 60 * 1000);
  const expiring = await prisma.googleCalendarAccount.findMany({
    where: { OR: [{ watchExpiresAt: { lte: soon } }, { watchExpiresAt: null }] },
    select: { userId: true },
  });
  for (const { userId } of expiring) {
    await startWatch(userId).catch((error) => {
      console.warn(`[google-calendar-user] No se pudo renovar la suscripción de ${userId}:`, error);
    });
  }
}
