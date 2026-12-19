# Validación antes de desplegar

## Preparar una copia

1. Obtener un respaldo completo de PostgreSQL con la herramienta habitual del servidor. Conservarlo en un lugar privado y comprobar que se puede restaurar.
2. Restaurarlo en una base aislada de pruebas. Usar una instancia de la aplicación apuntando exclusivamente a esa base.
3. Mantener desactivados los procesos programados y las integraciones externas en la copia hasta disponer de cuentas de prueba. La copia contiene conversaciones y datos personales reales.
4. Ejecutar `prisma/validation/baseline.sql` en la copia antes de aplicar migraciones y guardar el resultado.
5. Ejecutar `npx prisma migrate deploy` sobre la base de pruebas. Repetir la consulta de referencia y comparar los conteos. Con tráfico detenido deben mantenerse iguales.

## Comprobar el comportamiento

- Abrir conversaciones existentes y comprobar mensajes, contactos y oportunidades de varias organizaciones.
- Confirmar que las conexiones existentes siguen figurando en la aplicación. Evitar reconectarlas durante la comparación.
- Con una cuenta de Meta de prueba, ejecutar la sincronización. El histórico se asocia solo cuando el inventario confirma el identificador del anuncio. Revisar el apartado «Histórico sin cuenta confirmada» para los registros restantes.
- Comparar el gasto con Meta usando el mismo período y moneda. Revisar que cambiar de cuenta no mezcle registros.
- Con calendarios de prueba, comprobar la creación de copias, su actualización y la eliminación de copias al cancelar. La sincronización puede escribir en calendarios conectados.
- Probar un nuevo agendamiento y verificar que se respeten las ocupaciones existentes.

## Despliegue

Guardar un respaldo reciente antes del despliegue. El contenedor ejecuta `prisma migrate deploy` al arrancar. Si falla, revisar el estado de las migraciones y los registros antes de reintentar. No ejecutar `prisma migrate reset` en producción. Si se requiere volver atrás, coordinar la versión de la aplicación con el estado de la base y el respaldo disponible.
