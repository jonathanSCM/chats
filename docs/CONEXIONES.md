# CRM ProShop — Todas las conexiones externas

Guía de qué se conecta con qué, qué hay que crear en cada plataforma, qué permisos pedir y dónde cargar cada dato.

- Producción: `https://chats.proshop.lat`
- Fecha: 27 de noviembre de 2026
- Lo que describe el comportamiento del CRM sale **del código**. Lo que describe requisitos de Meta o Google marcado con ⚠️ **hay que confirmarlo en sus paneles**, porque cambian seguido.
- Este documento no contiene claves. Nunca las pegues aquí ni en el repositorio.

---

## 1. Mapa general

| Conexión | Para qué | ¿Obligatoria? |
|---|---|---|
| Meta · WhatsApp Cloud API | Recibir y enviar mensajes, plantillas, Coexistence | **Sí** |
| Meta · Conversions API | Avisar a Meta qué leads calificaron o compraron | No |
| Meta · Ads (`ads_read`) | Ver gasto y rendimiento de anuncios | No (apagada por defecto) |
| Google Calendar (por persona) | Citas, Meet, ocupado/libre, reuniones conjuntas | Para agendar con calendario personal |
| Google Calendar (cuenta compartida) | Calendario de la organización y links de Meet | No |
| OpenAI | Asesor IA, bot de calificación, resúmenes, transcripción | No (sin ella no hay IA) |
| Resend | Correos (contraseña, invitaciones, avisos) | Recomendada |
| Web Push (VAPID) | Notificaciones en celular y escritorio | Recomendada |
| Almacenamiento S3 | Fotos, audios, videos y documentos | Recomendada en producción |
| Vexa / bot de reuniones | Un asistente entra al Meet y transcribe | No |
| Extensión de Chrome | Graba subtítulos y audio de Meet | No |
| API de integración v1 | Otros sistemas leen datos y crean tareas | No |
| Sentry | Monitoreo de errores | No |

---

## 2. Base del servidor (antes de conectar nada)

| Variable | Qué es | Cómo se obtiene |
|---|---|---|
| `DATABASE_URL` | Postgres | Cadena interna del servicio en Coolify |
| `NEXTAUTH_URL` | URL pública, sin barra final | `https://chats.proshop.lat` |
| `AUTH_SECRET` | Firma de sesiones | `npx auth secret` |
| `APP_ENCRYPTION_KEY` | Cifra credenciales guardadas (32 bytes en base64) | `openssl rand -base64 32` |
| `CRON_SECRET` | Protege la tarea programada | `openssl rand -base64 32` |

> **No cambies `APP_ENCRYPTION_KEY`** una vez en uso: los tokens ya guardados dejarían de poder leerse.

**Tarea programada obligatoria** (Coolify → Scheduled Tasks, `* * * * *`):

```bash
curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://chats.proshop.lat/api/cron/tick
```

Sin ella no corren reintentos, el plazo de 15 minutos del correo en reuniones conjuntas, los avisos al equipo ni la renovación de la sincronización con Google.

---

## 3. Meta (WhatsApp)

### 3.1 Qué necesitas tener en Meta

1. Un **portafolio comercial** (Business Manager) de tu empresa.
2. **Verificación del negocio** completada. ⚠️ Es requisito previo para la revisión de la app.
3. Una **app** en [developers.facebook.com](https://developers.facebook.com/) con:
   - Producto **WhatsApp**.
   - **Facebook Login for Business** (para Embedded Signup y para Meta Ads).
4. Para conectar números de **otros negocios** (clientes del CRM): ser **Tech Provider** con acceso avanzado. ⚠️
5. Un **método de pago** en la cuenta de WhatsApp Business para los mensajes que se cobran. ⚠️

### 3.2 Permisos

| Permiso | Para qué lo usa el CRM | Nivel |
|---|---|---|
| `whatsapp_business_messaging` | Enviar y recibir mensajes y archivos | Avanzado ⚠️ |
| `whatsapp_business_management` | Conectar la cuenta, números, suscribir webhooks, perfil y plantillas | Avanzado ⚠️ |
| `whatsapp_business_manage_events` | Conversions API (lead calificado y venta) | Avanzado ⚠️ |
| `ads_read` | Leer gasto y métricas de anuncios (solo lectura) | Avanzado ⚠️ |

El CRM usa la **Graph API v23.0**.

### 3.3 Webhook (WhatsApp → Configuración → Webhooks)

| Campo | Valor |
|---|---|
| URL de devolución | `https://chats.proshop.lat/api/webhooks/whatsapp` |
| Token de verificación | Una frase que inventas tú; la misma que cargas en el CRM |
| Firma | El CRM valida `x-hub-signature-256` con el **App Secret** |

**Campos a suscribir:**

| Campo | Qué trae |
|---|---|
| `messages` | Mensajes entrantes, reacciones y estados (enviado, entregado, leído, fallido) |
| `smb_message_echoes` | Coexistence: lo que se responde desde el celular |
| `history` | Coexistence: importación de conversaciones anteriores |
| `smb_app_state_sync` | Coexistence: contactos del negocio |
| `account_update` | Desconexiones y reconexiones del número |

Además, el CRM suscribe la app a cada cuenta de WhatsApp Business al conectarla.

> En producción, si falta el App Secret, el webhook **rechaza todo**. Si dejan de llegar mensajes, revisa esto primero.

### 3.4 Embedded Signup con Coexistence

Coexistence permite usar el número en el celular (WhatsApp Business) y en el CRM a la vez.

1. En la app de Meta → WhatsApp → **Embedded Signup**, crea una **configuración**.
2. Activa la opción para **vincular números que ya usan la app de WhatsApp Business**.
3. Copia el **Configuration ID**.
4. En la configuración de la app y de Facebook Login, agrega `chats.proshop.lat` a los dominios permitidos y orígenes del SDK de JavaScript.

El CRM abre el diálogo con `featureType: whatsapp_business_app_onboarding` y `sessionInfoVersion: 3`, recibe un código, lo canjea en el servidor y guarda el token cifrado. Luego pide los contactos y, a los 3 minutos, el historial.

- El historial solo se puede pedir **una vez** por conexión.
- Desconectar desde el CRM no corta el vínculo en el celular: se hace en WhatsApp Business → Ajustes → Cuenta → Plataforma empresarial.

También se puede conectar un número **a mano** con credenciales de la Cloud API (sin Coexistence).

### 3.5 Dónde cargar los datos de Meta

En **`/admin/settings`** (solo superadmin). Se guarda cifrado y aplica en unos 30 segundos, sin redesplegar.

| En la pantalla | Variable de respaldo |
|---|---|
| App ID | `WHATSAPP_APP_ID` |
| App Secret | `WHATSAPP_APP_SECRET` |
| Configuration ID (Embedded Signup) | `WHATSAPP_CONFIG_ID` |
| Token de verificación | `WHATSAPP_VERIFY_TOKEN` |
| Config ID de Meta Ads | `META_ADS_CONFIG_ID` |

Lo cargado en la pantalla gana sobre las variables.

### 3.6 Qué subir a la revisión de la app

**Datos de la app**

- [ ] Política de privacidad: `https://chats.proshop.lat/privacy`
- [ ] Condiciones del servicio: `https://chats.proshop.lat/terms`
- [ ] Eliminación de datos: `https://chats.proshop.lat/data-deletion`
- [ ] Icono, categoría, correo de contacto y dominio de la app
- [ ] Verificación del negocio aprobada

**Para los permisos de WhatsApp** ⚠️

- [ ] Video 1: un mensaje **enviado desde el CRM** y **recibido** en WhatsApp.
- [ ] Video 2: **creación de una plantilla** desde el CRM (Conexión WhatsApp). Queda «pendiente» hasta que Meta la aprueba.
- [ ] Texto que explica el uso de cada permiso.
- [ ] Cuenta de prueba para el revisor, con rol Dueño y un número conectado.

**Para `ads_read`:** el guion del video y el texto para el formulario ya están en [META-REVISION-ads_read.md](META-REVISION-ads_read.md). Puntos clave:

- Inicio de sesión de Meta **completo**, sin cortes, mostrando la pantalla del permiso.
- Interfaz en inglés y subtítulos.
- Uso real de los datos (panel de Marketing y panel de la conversación).
- La función **encendida** (`MARKETING_ENABLED=true`) mientras dure la revisión.

**Consejos:** graba en 1080p, con el cursor visible y sin datos personales ajenos. Las notas deben coincidir con lo que se ve en el video. Crea una cuenta solo para la revisión y cambia su contraseña después.

### 3.7 Plantillas y ventana de 24 horas

- Texto libre solo dentro de las **24 horas** desde el último mensaje del cliente.
- Fuera de ese plazo hace falta una **plantilla aprobada** por Meta.
- La ventana gratuita de 72 horas de anuncios es de **facturación**; no permite texto libre pasadas las 24 horas.

### 3.8 Conversions API

Cuando una oportunidad pasa a calificada o ganada, y vino de un anuncio de «clic a WhatsApp», el CRM envía `QualifiedLead` o `Purchase` al conjunto de datos de la cuenta de WhatsApp (lo crea solo).

- Requiere `whatsapp_business_manage_events`.
- Para probar sin contar como tráfico real: `META_CONVERSIONS_TEST_EVENT_CODE`. Dejarlo **vacío** en producción.

> **Pendiente detectado en logs del 17/11:** los envíos fallaban con el error `#270` («la app está en nivel de acceso de desarrollo»). Hay que solicitar el acceso avanzado correspondiente.

### 3.9 Meta Ads

1. Crea una configuración de **Facebook Login for Business** que pida **solo `ads_read`** y copia su Config ID.
2. Cárgalo en `/admin/settings`.
3. Enciende la función con `MARKETING_ENABLED=true`.
4. El dueño entra a **Organización → Integraciones → Meta Ads → Conectar con Facebook** y elige la cuenta publicitaria.

El token dura unos 60 días; hay que reconectar cuando venza. El gasto se sincroniza cada pocas horas.

---

## 4. Google

Hay **dos conexiones distintas**, con credenciales separadas. En ambas, activa la **Google Calendar API** en [console.cloud.google.com](https://console.cloud.google.com/).

### 4.1 Calendario de cada persona

| Dato | Valor |
|---|---|
| Tipo de cliente OAuth | **Aplicación web** |
| URI de redirección | `https://chats.proshop.lat/api/oauth/google-calendar/callback` |
| Permisos | `.../auth/calendar` y `.../auth/userinfo.email` |
| Variables | `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` |
| Avisos de cambios (Google → CRM) | `https://chats.proshop.lat/api/webhooks/google-calendar` (se registra solo) |

Uso: crear, mover y cancelar citas con Meet e invitados; listar calendarios; consultar ocupado/libre; sincronizar cambios.

Cada persona lo conecta en **Ajustes → Google Calendar** y puede elegir su **calendario de destino**.

**Pantalla de consentimiento** ⚠️

- En modo **Pruebas** solo entran los usuarios de prueba y las conexiones **caducan a los 7 días**.
- Para uso real, publícala. El permiso de Calendar puede exigir **verificación de Google** (dominio verificado, política de privacidad y video).

### 4.2 Cuenta compartida (opcional)

| Dato | Valor |
|---|---|
| Tipo de cliente OAuth | **Aplicación de escritorio** |
| Permiso | `.../auth/calendar` |
| Variables | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_BOT_REFRESH_TOKEN` |

El refresh token se obtiene una vez, iniciando sesión con la cuenta que usará el CRM:

```bash
npx tsx --env-file=.env scripts/get-google-refresh-token.ts
```

### 4.3 Reuniones conjuntas

Ver el manual `docs/Manual - Reuniones conjuntas.pdf`. Usa la conexión 4.1; no pide permisos nuevos.

---

## 5. OpenAI

| Variable | Para qué |
|---|---|
| `OPENAI_API_KEY` | Clave de la plataforma (una organización puede cargar la suya) |
| `OPENAI_MODEL_FAST`, `OPENAI_MODEL_ANALYSIS`, `OPENAI_MODEL_EXECUTIVE` | Modelos |
| `OPENAI_PRICE_INPUT_PER_M`, `OPENAI_PRICE_OUTPUT_PER_M`, `OPENAI_PRICE_CACHED_INPUT_PER_M` | Estimación de gasto |
| `AI_DAILY_BUDGET_USD` | Tope diario |
| `AI_ENABLED` | Interruptor general |
| `AUDIO_TRANSCRIPTION_MODEL`, `AUDIO_TRANSCRIPTION_LANGUAGE` | Transcripción de audio |

Se necesita saldo en la cuenta de OpenAI; si se acaba, el panel de administración lo avisa.

---

## 6. Correo, notificaciones y archivos

**Resend** (correo): `RESEND_API_KEY` y `MAIL_FROM`. Verifica tu dominio en Resend (registros DNS) para enviar desde tu correo. Sin la clave, los correos **solo se escriben en el log**.

**Web Push:**

```bash
npx web-push generate-vapid-keys
```

Variables: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. Cada persona activa los avisos en su dispositivo. En iPhone hay que instalar la app en la pantalla de inicio.

**Archivos (S3 compatible: MinIO, R2, Spaces, AWS):** `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. Sin esto se guardan en disco local y **se pierden al redesplegar** si no hay volumen persistente.

---

## 7. Grabación de reuniones

### 7.1 Vexa / bot que entra al Meet

| Variable | Para qué |
|---|---|
| `VEXA_API_URL`, `VEXA_API_KEY` | Servidor Vexa que envía el asistente y transcribe |
| `BOT_SERVICE_URL`, `BOT_SERVICE_SECRET` | Servicio propio de bot (carpeta `meeting-bot/`) |
| `MEETING_BOT_WEBHOOK_SECRET` | Autentica los avisos que llegan a `/api/webhooks/meeting-bot` |

Detalles en [VEXA-OTRO-PROYECTO.md](VEXA-OTRO-PROYECTO.md).

### 7.2 Extensión de Chrome

| Permiso | Para qué |
|---|---|
| `storage` | Guardar sesión, ajustes y copia de recuperación |
| `activeTab`, `tabCapture` | Capturar el audio de la pestaña de Meet |
| `offscreen` | Grabar en segundo plano |
| `sidePanel` | Panel lateral |
| `desktopCapture` (opcional) | Elegir la pestaña a mano |
| `meet.google.com` | Leer subtítulos |
| `chats.proshop.lat` | Iniciar sesión y enviar la grabación |

- Se conecta desde el panel con **Iniciar sesión**, autorizando en el CRM.
- El micrófono se pide una sola vez, en la pestaña «Activar micrófono». Con «Grabar audio» apagado no se pide.
- Se descarga desde **Ajustes** o se publica en la **Chrome Web Store** (textos en `meet-captions-extension/STORE-LISTING.md`).

---

## 8. API de integración v1 (otros sistemas)

- Base: `https://chats.proshop.lat/api/integrations/v1`
- La clave (`pk_live_…`) se crea en **Organización → Integraciones**. Se muestra **una sola vez**.
- Alcances: `read` y `write:activities`.
- Recursos: `me`, `users`, `contacts`, `conversations`, `messages`, `opportunities`, `activities`, `meetings`, `knowledge`, `changes`, `events`.
- Avisos salientes: `message.created`, `conversation.assigned`, `meeting.transcript_ready`, `meeting.summary_ready`, `opportunity.stage_changed`, `opportunity.next_action_changed`, `activity.created`, `activity.completed`, `document.received`.
- Contrato completo: [openapi/integrations-v1.yaml](openapi/integrations-v1.yaml).

---

## 9. Sentry (opcional)

`SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` y, para mapas de código, `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN`.

---

## 10. Orden recomendado para montar todo desde cero

1. Base de datos, variables del punto 2 y despliegue.
2. Tarea programada de cada minuto.
3. Almacenamiento S3 y copias de seguridad de la base.
4. App de Meta: productos, verificación del negocio y permisos.
5. Cargar datos en `/admin/settings` y configurar el webhook.
6. Embedded Signup y conectar el primer número. Probar enviar y recibir.
7. Revisión de la app (punto 3.6).
8. Resend y notificaciones.
9. Google Calendar y pantalla de consentimiento.
10. OpenAI.
11. Lo opcional: Meta Ads, Conversions API, grabación, integraciones, Sentry.

---

## 11. Si algo falla

| Síntoma | Revisar |
|---|---|
| No llegan mensajes | App Secret, webhook verificado, campo `messages` suscrito |
| Meta no verifica el webhook | Que el token de verificación coincida |
| No se ven las respuestas del celular | Campo `smb_message_echoes` |
| No se importó el historial | Campo `history`; si falló, desconectar y volver a conectar |
| Error al enviar fuera de 24 h | Usar una plantilla aprobada |
| Plantillas o perfil fallan | Permiso `whatsapp_business_management` |
| Error `#270` en conversiones o anuncios | Nivel de acceso de la app en Meta |
| Google se desconecta cada semana | Pantalla de consentimiento en modo Pruebas |
| Error al volver de Google | URI de redirección exacta |
| No salen correos | `RESEND_API_KEY` y dominio verificado |
| Trabajos atrasados | Tarea programada y `CRON_SECRET` |

---

## 12. Pendientes conocidos

- Los tokens de Google Calendar por persona se guardan **sin cifrar**, aunque la política de privacidad dice que se almacenan cifrados. Hay que corregirlo.
- `.env.example` no incluye `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET`, `VEXA_API_URL`, `VEXA_API_KEY`, `META_ADS_CONFIG_ID` ni `MARKETING_ENABLED`.
