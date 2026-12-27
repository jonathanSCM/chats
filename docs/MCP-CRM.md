# MCP de CRM ProShop

El servidor está integrado en la aplicación Next.js. Su ruta es `/api/mcp` y utiliza Streamable HTTP con respuestas JSON. Cada petición usa la organización de la integración existente.

## Herramientas disponibles

| Herramienta | Resultado |
| --- | --- |
| `listar_oportunidades` | Oportunidades activas, con paginación mediante `nextCursor`. |
| `obtener_ficha_cliente` | Datos de la oportunidad, del cliente (con su RUC / NIT), decisor registrado y anuncios por los que llegó. Recibe el ID de oportunidad. |
| `listar_reuniones` | Reuniones, con filtro opcional por oportunidad y paginación. |
| `obtener_resumen_reunion` | Resumen guardado de una reunión. |
| `proponer_actualizacion_decisor` | Compara el decisor del resumen con el registrado. No guarda cambios. |
| `buscar_oportunidades` | Busca por título, cliente o empresa. Permite filtrar por nombre de etapa. |
| `listar_contactos` | Lista contactos, con su RUC / NIT y los anuncios por los que llegaron. Permite buscar por nombre, teléfono, correo, empresa o RUC / NIT. |
| `obtener_contacto` | Consulta un contacto por su ID, con los mismos datos. |
| `listar_conversaciones` | Lista conversaciones, memoria del bot y anuncio del que vino cada una. Permite filtrar por contacto, estado y solo las que llegaron por un anuncio (`soloAnuncios`). |
| `listar_mensajes` | Consulta el historial cronológico de una conversación por ID. |
| `listar_actividades` | Lista actividades, con filtros opcionales por oportunidad y estado. |
| `obtener_actividad` | Consulta una actividad por ID. |
| `buscar_base_conocimiento` | Busca contenido comercial activo por título o texto. |
| `consultar_agenda` | Consulta reuniones entre `desde` y `hasta` en formato ISO con zona horaria. El límite final es exclusivo. |

Las listas y búsquedas aceptan `limit` de 1 a 50 y `cursor` opcional. Para continuar, enviar el `nextCursor` recibido con los mismos filtros. Los detalles reciben `id`. La propuesta se aplica desde la ficha o desde la revisión del resumen en el CRM.

Por ejemplo, `buscar_oportunidades` acepta `{"busqueda":"Acme","etapa":"En negociación"}`. `consultar_agenda` acepta `{"desde":"2026-12-18T00:00:00-03:00","hasta":"2026-12-19T00:00:00-03:00"}`.

## Validación

Ejecutar `npx vitest run src/server/mcp/crm.test.ts` para probar la conversación MCP por HTTP en memoria. La prueba usa datos simulados.

Una vez desplegada la versión, la URL prevista es `https://chats.proshop.lat/api/mcp`. Los clientes deben poder utilizar la integración existente del CRM. La compatibilidad de inicio de sesión con cada cliente de Claude o ChatGPT requiere una prueba real. No se incluye un flujo de inicio de sesión OAuth específico para MCP.

El servidor ofrece consultas y, si se autorizan, acciones sobre citas. No envía mensajes ni modifica oportunidades.

## Acceso por OAuth (clientes MCP)

Los clientes MCP se conectan con OAuth 2.1 (código + PKCE), sin copiar claves:

1. **URL del servidor:** `https://chats.proshop.lat/api/mcp`. El cliente la prueba, recibe un 401 con la dirección de descubrimiento y sigue el flujo solo.
2. **Registro:** el cliente se registra solo en `/api/mcp/oauth/register` (sin secreto). Sus direcciones de retorno deben ser https, o localhost para pruebas.
3. **Consentimiento:** la persona inicia sesión y ve la pantalla `/mcp/oauth/authorize`. Ahí elige **qué organizaciones de las que es dueña** puede consultar el cliente. Solo aparecen organizaciones donde la persona es **dueña** (rol OWNER) y no están suspendidas.
4. **Token:** dura 30 días y se guarda solo como hash. Cada llamada vuelve a comprobar que la persona siga siendo dueña de cada organización; si la quitaron de una, esa deja de estar disponible de inmediato.
5. **Uso:** cada herramienta acepta `organizacionId`. Si la conexión tiene una sola organización, puede omitirse. Si tiene varias, es obligatorio, y una organización no autorizada se rechaza.

La conexión anterior con clave de integración sigue funcionando, con una sola organización.

**Pendiente:** no hay pantalla para revocar una conexión. Hoy se puede cortar quitando la propiedad de la organización o borrando el token de la base de datos.

## Prueba local realizada

Se probó en local con un cliente de prueba: registro, consentimiento, canje del código, intento de reutilizarlo (rechazado), código falso (rechazado), lectura en la organización autorizada, rechazo de una organización ajena y 401 sin token.

## Acciones (opcional, con permiso aparte)

Al conectar, la pantalla de consentimiento tiene la casilla **Permitir acciones**. Sin ella, el cliente solo puede leer.

Con la casilla marcada aparecen tres herramientas:

- `proponer_cancelar_cita` y `proponer_reprogramar_cita`: preparan la acción y devuelven un resumen. **No cambian nada.**
- `confirmar_accion`: ejecuta la acción propuesta. Solo sirve para quien la propuso, una sola vez y antes de 5 minutos.

Las acciones usan la misma lógica que el CRM: se quita o mueve el evento de Google y se registra en la auditoría con el nombre del cliente que la pidió. Las herramientas están marcadas como destructivas, para que el cliente pida confirmación a la persona.

Herramientas de acciones, todas en dos pasos (proponer y luego confirmar_accion):

- `proponer_enviar_mensaje`: envía un WhatsApp con el texto exacto. Solo dentro de 24 horas desde el último mensaje del cliente. El mensaje queda marcado como **enviado por el asistente IA** en el chat.
- `proponer_calificar_lead`: califica una oportunidad con IA (consume créditos).
- `proponer_generar_resumen`: genera un resumen nuevo de una reunión (consume créditos).

Al cancelar una reunión se avisa al vendedor asignado con una notificación push, si la tiene activada.
