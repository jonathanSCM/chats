# Meta Ads y ProShop

## Activación

1. Desplegar la migración de Prisma junto con la versión de la aplicación.
2. En Organización → Integraciones → Meta Ads, conectar y seleccionar `grafi` (`1478812223213391`). Confirmar en Meta el portafolio `1369240384738014`, la página `172199083713724` y la moneda PEN.
3. Confirmar en Meta qué WABA corresponde al dataset `957732886823406`. Guardar ambos IDs en **Destino de conversiones**. El formulario guarda la selección indicada por el operador y no verifica por sí mismo la relación en Meta.
4. Sincronizar ahora. La primera sincronización de la cuenta recupera la ventana inicial configurada. Para períodos anteriores, utilizar la opción de reprocesamiento histórico disponible en el trabajo de sincronización.
5. Comparar el período y la atribución con Ads Manager. Probar una conversación originada por un anuncio y comprobar la recepción en Events Manager antes de habilitar su uso para optimización.

Cambiar de cuenta conserva las filas anteriores. El panel muestra la cuenta activa. La sincronización asocia registros antiguos cuando el inventario de Meta confirma que el anuncio pertenece a la cuenta. Los registros restantes pueden consultarse por separado en «Histórico sin cuenta confirmada». La atribución pendiente se completa cuando el anuncio coincide con el inventario de la cuenta sincronizada.

Al cambiar de cuenta se borra la selección del destino de conversiones. Los eventos de esa organización requieren guardar el destino y coincidir con el WABA de la conversación. Las organizaciones que no cambien su configuración conservan el comportamiento anterior de conversiones.

## Reversión

Seleccionar la cuenta anterior y volver a guardar su destino confirmado. Los históricos se conservan. Las conexiones de WhatsApp no se modifican al cambiar la cuenta publicitaria.

## Uso diario

- **Marketing → Meta Ads** muestra gasto, métricas, costos por etapa comercial y el último estado de campañas, conjuntos y anuncios. El inventario incluye activos sin gasto. Un estado vacío indica que Meta no devolvió el activo en la última sincronización.
- En **Resultados informados por Meta** se elige el tipo de acción. El costo se calcula dividiendo el gasto del período entre la cantidad informada para esa acción. La definición de resultados de Ads Manager puede variar según el objetivo de campaña.
- `LeadSubmitted` se encola al vincular una oportunidad registrada con una conversación atribuida a la cuenta activa. Se usa la fecha de creación de la oportunidad y se omiten registros de más de siete días.
- `QualifiedLead` conserva el criterio existente de cambio de etapa. Revisar que las etapas configuradas reflejen el criterio comercial deseado.
- Para `Purchase`, marcar la oportunidad como ganada y abrir su ficha en **Seguimiento**. Confirmar canal, importe real, moneda y fecha de venta. Solo se reporta a este flujo si se confirma WhatsApp y la venta ocurrió en los últimos siete días. La confirmación queda registrada y no se edita desde el formulario.

Los eventos requieren una atribución a la cuenta activa y coincidencia del WABA configurado. Los trabajos fallidos se reintentan mediante la cola. La recepción y la elegibilidad de optimización se comprueban en Meta.

## Pendientes de validación

Confirmar los activos, la recepción de eventos y la coincidencia de métricas en la cuenta real. Para comparar, usar el mismo período, zona horaria y configuración de atribución.
