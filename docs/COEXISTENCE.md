# Conexión Coexistence — CRM ProShop

Coexistence permite que un negocio conecte al CRM **el mismo número que usa en la app de WhatsApp Business** y siga usando los dos: lo que se responde desde el celular aparece en el CRM.

- Fecha: 27 de noviembre de 2026
- Fuentes: [Onboard WhatsApp Business app users](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/), [Tech Providers](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers), [App Review](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review.md) y el código del CRM.
- Meta cambia estas reglas seguido: confirma en su documentación antes de enviar una revisión.

---

## ⚠️ Revisar primero: versión de Embedded Signup

La documentación de Meta dice que **Embedded Signup v2 y v3 se retiran el 15 de octubre de 2026** y pide migrar a v4. Esa fecha ya pasó (la página aún lo escribe en futuro).

El CRM envía `featureType: "whatsapp_business_app_onboarding"` y `sessionInfoVersion: "3"`. Según la misma página, en **v5** Coexistence viene activado por defecto y `featureType` ya no hace falta.

**Qué hacer:** en tu app de Meta, mira qué versión usa la configuración de Embedded Signup. Luego conecta un número de prueba y comprueba que el diálogo ofrece **«conectar una cuenta de WhatsApp Business existente»**. Si no aparece, hay que actualizar la configuración o el código.

---

## 1. Requisitos en Meta (una sola vez)

| # | Requisito | Detalle |
|---|---|---|
| 1 | Portafolio comercial **verificado** | La verificación va antes de la revisión de la app |
| 2 | App de Meta con el caso de uso **WhatsApp**, ligada al portafolio | En developers.facebook.com |
| 3 | Ser **Tech Provider** o Solution Partner | Obligatorio para Coexistence |
| 4 | Permisos con **acceso avanzado** | Ver la sección 2 |
| 5 | Configuración de **Embedded Signup** | Facebook Login for Business; da el Configuration ID |
| 6 | Dominio permitido | `chats.proshop.lat` en la app y en el SDK de JavaScript |
| 7 | Webhook funcionando | Ver la sección 3 |

## 2. Permisos

| Permiso | Para qué | ¿Necesario para Coexistence? |
|---|---|---|
| `whatsapp_business_management` | Acceder a las cuentas de WhatsApp de tus clientes, números, webhooks y plantillas | **Sí** |
| `whatsapp_business_messaging` | Enviar y recibir mensajes | **Sí** |
| `whatsapp_business_manage_events` | Conversions API | No (opcional) |

Sin acceso avanzado, las llamadas sobre cuentas que no son de tu negocio devuelven error 200.

---

## 3. Webhook

**App de Meta → WhatsApp → Configuración**

| Dato | Valor |
|---|---|
| URL | `https://chats.proshop.lat/api/webhooks/whatsapp` |
| Token de verificación | El mismo que cargas en el CRM |
| Firma | Se valida con el App Secret |

### Campos a suscribir

| Campo | Qué trae | Qué hace el CRM |
|---|---|---|
| `messages` | Mensajes entrantes, estados, ediciones y borrados | Guarda mensajes, estados y reacciones. **No aplica ediciones ni borrados** |
| `smb_message_echoes` | Lo que el negocio envía desde el celular | Lo muestra en el chat (texto, foto, video, audio, documento) |
| `history` | Conversaciones anteriores | Importa **solo texto** |
| `smb_app_state_sync` | Contactos del negocio | Pone el nombre a los chats |
| `account_update` | Desconexiones y reconexiones | Marca el número como desconectado y muestra el motivo |

---

## 4. Cargar los datos en el CRM

En **`/admin/settings`** (superadmin):

- App ID
- App Secret
- Config ID (Embedded Signup)
- Verify token del webhook

Se guardan cifrados y aplican en unos 30 segundos.

---

## 5. Qué subir a la revisión de la app

- [ ] Negocio verificado.
- [ ] Política de privacidad: `https://chats.proshop.lat/privacy`
- [ ] Condiciones: `https://chats.proshop.lat/terms`
- [ ] Eliminación de datos: `https://chats.proshop.lat/data-deletion`
- [ ] **Un video por cada permiso** (Meta pide no juntar varios en uno):
  - [ ] `whatsapp_business_messaging`: un mensaje enviado desde el CRM y **recibido en WhatsApp**.
  - [ ] `whatsapp_business_management`: **creación de una plantilla** desde el CRM.
- [ ] Una explicación escrita de cada permiso.
- [ ] Cuenta de prueba para el revisor.

Meta indica un tiempo medio de revisión de unas 24 horas. Las solicitudes en borrador no se revisan.

Además, cada cliente debe **agregar una tarjeta** a su cuenta de la plataforma de WhatsApp Business.

---

## 6. Conectar un número (lo que hace el cliente)

### Antes de empezar

- [ ] App de WhatsApp Business **versión 2.24.17 o superior**.
- [ ] El celular a mano y la app abierta.
- [ ] Una cuenta de Facebook con acceso al negocio.
- [ ] Saber que **se desvinculan los dispositivos conectados** (WhatsApp Web, escritorio). Los compatibles se pueden volver a vincular, hasta cuatro. WhatsApp para Windows y para WearOS no son compatibles.
- [ ] Sin bloqueador de anuncios en el navegador (bloquea la ventana de Facebook).

### Pasos

1. En el CRM: **Conexión WhatsApp → Conectar con Coexistence**.
2. Iniciar sesión en Facebook.
3. Elegir **conectar la cuenta de WhatsApp Business existente** y escribir el número.
4. WhatsApp muestra un **código de verificación**: copiarlo.
5. En el celular llega un mensaje de la cuenta oficial de Facebook Business: tocar **Connect**.
6. Tocar **Connect to the Business Platform**.
7. Tocar **Confirm** para **compartir el historial** (opcional).
8. Pegar el código y terminar el flujo.
9. Dejar la app abierta mientras sincroniza.

---

## 7. Qué hace el CRM por detrás

| Orden | Acción |
|---|---|
| 1 | Recibe el código y el ID de la cuenta, y canjea el código por un token en el servidor (el código dura 30 segundos) |
| 2 | Si Meta no envió el ID del número, lo busca en la cuenta (falla si hay varios números) |
| 3 | Verifica el número y suscribe la app a la cuenta |
| 4 | Guarda la conexión con el token cifrado |
| 5 | Pide los **contactos** de inmediato (`smb_app_data`, `smb_app_state_sync`) |
| 6 | A los **3 minutos** pide el **historial** (`smb_app_data`, `history`) |

El paso 6 depende de la **tarea programada de cada minuto** del servidor.

### Reglas de sincronización

- Hay **24 horas** desde la conexión para sincronizar; pasado el plazo hay que desconectar y repetir.
- Contactos e historial se pueden pedir **una sola vez** cada uno.
- Historial: hasta los **últimos 6 meses**. Los grupos no se sincronizan.
- Si el negocio no compartió el historial, Meta responde el error `2593109`.
- Los clientes pueden llegar identificados con un ID de usuario en lugar del teléfono.

---

## 8. Limitaciones que conviene explicarle al cliente

| En los chats individuales | Estado |
|---|---|
| Mensajes y su reflejo en ambos lados | Funciona |
| Editar y eliminar mensajes | Meta lo permite; **el CRM todavía no refleja esos cambios** |
| Grupos | No se sincronizan |
| Mensajes temporales | Se desactivan |
| Ver una sola vez | Se desactiva |
| Ubicación en tiempo real | Se desactiva |
| Listas de difusión | No se pueden crear; las existentes quedan de solo lectura |

Meta además marca como **no compatibles** en Coexistence: llamadas, herramientas del negocio (catálogo, pedidos, estados), mensajes de marketing, saludo y ausencia, respuestas rápidas, etiquetas, perfil de negocio y canales. Confirma en su tabla cómo te afecta cada una.

**Otros límites**

- Velocidad fija de **20 mensajes por segundo**.
- La **ventana de 24 horas** solo se abre cuando el cliente escribe después de conectar. Lo enviado desde el celular no la abre ni la alarga.
- Costos: lo enviado **desde la app es gratis**; lo enviado **desde el CRM** se cobra según las tarifas de la Cloud API.
- La documentación no dice nada sobre cómo se ven en el celular las confirmaciones de entrega y lectura de lo enviado desde el CRM.

### Puntos pendientes en el CRM

1. Las **ediciones y eliminaciones** no se aplican (en los logs aparecen como «edit no soportado» y «revoke sin manejar»).
2. Desde el celular, los stickers, ubicaciones, contactos y plantillas **no aparecen** en el CRM.
3. El historial importa **solo texto**: faltan fotos, audios y documentos.
4. Los nombres de contactos solo se aplican a chats que ya existen. Como el historial llega después, **algunos chats importados pueden quedar sin nombre**.

---

## 9. Desconexión

| Causa | Detalle |
|---|---|
| El negocio la desconecta | WhatsApp Business → **Ajustes → Cuenta → Plataforma empresarial → Desconectar** |
| **Inactividad del celular** | Unos **14 días** sin usarlo |
| Inactividad de un dispositivo vinculado | Unos 30 días |
| Otras | Cambiar de número, volver a registrarse o pasar a WhatsApp normal |

- El CRM recibe `PARTNER_REMOVED`, deja de enviar y muestra el motivo.
- Un cambio de celular o reinstalación (`ACCOUNT_OFFBOARDED`) Meta lo recupera solo.
- Desconectar **desde el CRM** no corta el vínculo del celular.

> **Recomendación al cliente:** abrir WhatsApp Business en el celular con frecuencia. Si pasa dos semanas sin usarlo, la conexión se cae.

---

## 10. Cómo comprobar que quedó bien

- [ ] La conexión aparece verificada en el CRM.
- [ ] Un mensaje al número aparece en el CRM.
- [ ] Una respuesta desde el CRM llega al cliente.
- [ ] Una respuesta desde el celular aparece en el CRM.
- [ ] El aviso «Importando historial…» desaparece.
- [ ] En la Graph API, el número muestra `is_on_biz_app: true` y `platform_type: CLOUD_API`.

## 11. Si algo falla

| Síntoma | Revisar |
|---|---|
| «Faltan WHATSAPP_APP_ID / CONFIG_ID» | `/admin/settings` |
| No se abre la ventana de Facebook | Bloqueador de anuncios; dominio permitido |
| No ofrece conectar la cuenta existente | Versión y configuración de Embedded Signup |
| «Meta no mandó el waba_id» | No se terminó el flujo, o la configuración no es la correcta |
| «La cuenta tiene varios números» | Meta no indicó cuál; hoy hay que resolverlo a mano |
| No se importó el historial | No se compartió o falló: desconectar en el celular y repetir |
| No aparecen respuestas del celular | Campo `smb_message_echoes` |
| No llega nada | Webhook, App Secret y campo `messages` |
| Se desconectó solo | Inactividad del celular |
