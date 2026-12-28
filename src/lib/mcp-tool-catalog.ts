/**
 * Herramientas del servidor MCP del CRM, para mostrarlas en Organización → Integraciones.
 * Las descripciones deben coincidir con las que se registran en src/server/mcp (crm.ts, consultas.ts, acciones.ts).
 */
export type McpToolInfo = { name: string; description: string; action: boolean };

export const MCP_TOOLS: McpToolInfo[] = [
  // Lectura: disponibles con cualquier conexión.
  { name: "listar_organizaciones", description: "Lista las organizaciones a las que tiene acceso esta conexión, con su nombre y su ID. Usa ese ID en organizacionId cuando la cuenta tenga varias.", action: false },
  { name: "listar_oportunidades", description: "Lista oportunidades activas del CRM. Usa nextCursor para continuar.", action: false },
  { name: "buscar_oportunidades", description: "Busca oportunidades activas por título, cliente o empresa, con etapa opcional.", action: false },
  { name: "obtener_ficha_cliente", description: "Consulta una oportunidad y su cliente por el ID de oportunidad, con los anuncios de Meta por los que llegó.", action: false },
  { name: "listar_reuniones", description: "Lista reuniones, opcionalmente de una oportunidad. Usa nextCursor para continuar.", action: false },
  { name: "obtener_resumen_reunion", description: "Consulta el resumen guardado de una reunión.", action: false },
  { name: "proponer_actualizacion_decisor", description: "Compara el decisor del resumen con la ficha. Solo propone, no modifica la oportunidad.", action: false },
  { name: "listar_contactos", description: "Lista contactos y los anuncios de Meta por los que llegaron, con búsqueda opcional por nombre, teléfono, correo, empresa o RUC/NIT.", action: false },
  { name: "obtener_contacto", description: "Consulta los datos de un contacto por su ID de contacto, con los anuncios de Meta por los que llegó.", action: false },
  { name: "listar_conversaciones", description: "Lista conversaciones de WhatsApp, la memoria acumulada del bot y el anuncio de Meta del que vino cada una. Con soloAnuncios trae solo las que llegaron por un anuncio.", action: false },
  { name: "listar_mensajes", description: "Consulta el historial de una conversación por ID, en orden cronológico.", action: false },
  { name: "listar_actividades", description: "Lista tareas, llamadas y seguimientos, con filtros opcionales por oportunidad y estado.", action: false },
  { name: "obtener_actividad", description: "Consulta una actividad por su ID.", action: false },
  { name: "buscar_base_conocimiento", description: "Busca contenido comercial activo en la base de conocimiento por título o texto.", action: false },
  { name: "consultar_agenda", description: "Consulta reuniones programadas en un intervalo de fechas ISO, incluidas las canceladas.", action: false },
  // Acciones: solo si se marcó «Permitir acciones» al conectar. Cada una se propone y se confirma antes de ejecutarse.
  { name: "proponer_cancelar_cita", description: "Prepara la cancelación de una reunión. No cambia nada: devuelve un resumen para que la persona confirme y luego se usa confirmar_accion.", action: true },
  { name: "proponer_reprogramar_cita", description: "Prepara el cambio de fecha de una reunión. No cambia nada: devuelve un resumen para que la persona confirme y luego se usa confirmar_accion.", action: true },
  { name: "proponer_enviar_mensaje", description: "Prepara el envío de un mensaje de WhatsApp a un cliente. No envía nada: devuelve el texto exacto para que la persona lo apruebe. Solo funciona dentro de 24 horas desde el último mensaje del cliente.", action: true },
  { name: "proponer_calificar_lead", description: "Prepara la calificación con IA de una oportunidad. No cambia la oportunidad, pero consume créditos de IA. Requiere confirmación.", action: true },
  { name: "proponer_generar_resumen", description: "Prepara un resumen nuevo de una reunión con su transcripción. Consume créditos de IA y requiere confirmación.", action: true },
  { name: "confirmar_accion", description: "Ejecuta una acción propuesta con proponer_*. Úsala solo después de que la persona confirme el resumen.", action: true },
];
