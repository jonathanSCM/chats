# Plan: agendamiento conjunto (dos o más personas a la vez)

Historia: el CRM ofrece al lead solo los horarios en que las personas obligatorias están libres a la vez, y registra la cita en
el calendario de destino de quien organiza, con los demás y el lead como invitados.

## Decisiones (propuestas, pendientes de confirmar)

1. Se activa **por número de WhatsApp** (hay uno de Perú y otro de Bolivia).
2. El bot **pide el correo** del lead; si no lo da, se agenda sin invitarlo y se le manda el enlace de Meet por WhatsApp.
3. `freeBusy` sobre todos los calendarios de cada persona, con opción de excluir alguno.
4. Horarios cada `duración + descanso` (30 + 15 = cada 45 min) desde el inicio de la franja.
5. Avisos (desconexión, pocos horarios) en el CRM y por correo, como máximo uno al día.
6. Nada fijo en el código: un «equipo de reunión» define quiénes son obligatorios y quién organiza.

Quien no use agendamiento conjunto sigue como hoy.

## Fases

| # | Fase | Criterios | Estado |
|---|---|---|---|
| 1 | Permisos de Google y calendario de destino | A1, A2 | Hecha |
| 2 | Perfil: zona horaria, franjas semanales, fechas bloqueadas; parámetros y equipo | B | Hecha |
| 3 | Motor de horarios: franjas ∩ franjas − ocupado (`freeBusy`), con vista previa en Organización > Ventas | C7, C8, motor de C10 | Hecha |
| 4 | Bot y creación de la cita (bloqueo, reverificación, Meet, invitados, ficha); impedir agendar sin calendario de destino | A3, C9, D11, D12 | Hecha |
| 5 | Línea de tiempo (aviso en el chat), reprogramar/cancelar contra Google, avisos al equipo (correo y notificación, máx. uno al día por motivo) | C10, D13, D14 | Hecha |
| 6 | Prueba real con las dos cuentas | Todos | Pendiente |

## Notas para las fases siguientes

- Reprogramar desde el CRM no comprueba la disponibilidad conjunta de la hora nueva: la elige quien edita.
- Fase 3: se consultan TODOS los calendarios. Si no responde uno propio (principal, destino o con permiso de escritura) no se
  ofrece ningún horario; si es uno ajeno de solo lectura, se omite y se avisa en la vista previa. Ese aviso solo se ve en la vista previa.
- Permisos de Google: se sigue pidiendo `calendar` completo + `userinfo.email`, igual que antes. **No hay que cambiar nada en
  Google Cloud ni reconectar.** La nota técnica de la historia proponía permisos más acotados; se descartó para no repetir la
  declaración y verificación.
- Al cambiar de calendario de destino, las reuniones ya creadas se pueden editar y cancelar desde el CRM, pero sus cambios
  hechos en Google dejan de sincronizarse (hay una sola suscripción por persona).
