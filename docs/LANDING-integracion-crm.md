# Landing → CRM: lo que hay que cambiar en la landing

- Landing: `https://landing-software.proshop.lat/`
- CRM: `https://chats.proshop.lat`
- Organización que recibe: **A MEDIDA - PE**
- WhatsApp: **+51 900 534 161**
- Fecha: 28 de noviembre de 2026

## Objetivo

Que en el CRM se vea **de qué campaña y palabra clave de Google Ads** viene cada conversación, y si terminó en cotización o venta.

> **El punto de recepción ya está programado y probado en local, pero aún no está desplegado.** Puedes hacer los cambios ya: si el envío falla, la landing debe seguir funcionando igual. La clave del sitio (`siteKey`) te la entregamos cuando el CRM esté desplegado.

---

## Estado actual (revisado el 27/11/2026)

| Qué | Estado |
|---|---|
| Tag Manager `GTM-PMRBWJ8D` con Consent Mode v2 | Instalado |
| Etiqueta `AW-18588674303` | No aparece en la página; el contenedor publicado (versión 1) no tiene etiquetas |
| Captura de `gclid`, `gbraid`, `wbraid`, `fbclid`, `utm_*` | Funciona, pero solo se guarda en `sessionStorage` |
| Formulario | Abre WhatsApp con `Ref:` y a veces `Origen:`. No envía nada a un servidor |
| Botones directos de WhatsApp (`data-wa`) | Sin `Ref` |

---

## Tareas

### 1. Activar la etiqueta de Google (en Tag Manager)

- [ ] Agregar la **etiqueta de Google** con ID `AW-18588674303`, en todas las páginas.
- [ ] Agregar **Vinculador de conversiones** (Conversion Linker), en todas las páginas.
- [ ] Agregar la **conversión de Google Ads** disparada por el evento personalizado `generate_lead`. La etiqueta de conversión (*conversion label*) se saca de Google Ads, en la acción de conversión.
- [ ] `whatsapp_click` es solo intención: si se mide, que sea conversión **secundaria**.
- [ ] **Publicar** el contenedor.
- [ ] Comprobar con Tag Assistant, aceptando y rechazando las cookies.

### 2. Capturar más datos y conservarlos

- [ ] Agregar a `KEYS`: `gads_campaignid`, `gads_adgroupid`, `gads_matchtype`.
- [ ] Guardar la atribución **90 días** en `localStorage` si el visitante aceptó cookies; si no, dejarla en `sessionStorage` como ahora.
- [ ] Si la URL trae alguno de esos parámetros, **reemplazar todo el bloque** guardado. Así no se mezcla el `gclid` nuevo con una campaña vieja. `landing_url` y `referrer` van dentro del mismo bloque.
- [ ] Si el visitante acepta las cookies después de entrar, pasar el bloque a `localStorage` en ese momento.

### 3. Un solo código `Ref` por visita

- [ ] Generar un código de **8 caracteres** (`a-z`, `0-9`) al cargar la página y guardarlo en `sessionStorage`.
- [ ] Usar ese mismo código en el formulario y en los botones de WhatsApp.
- [ ] **Todo** mensaje de WhatsApp termina con una línea exacta: `Ref: xxxxxxxx`.
- [ ] En los botones directos, agregarla al texto: `CONFIG.waText + '\n\nRef: ' + ref`.

El CRM busca esa línea para unir la conversación con el anuncio. No cambies el formato.

### 4. Enviar los datos al CRM

**Dirección**

```
POST https://chats.proshop.lat/api/public/landing/v1/leads
```

**Cuándo**

| `type` | Momento |
|---|---|
| `form` | Al enviar el formulario ya validado, antes de abrir WhatsApp |
| `whatsapp_click` | Al pulsar un botón directo de WhatsApp |

**Cuerpo (JSON)**

```json
{
  "siteKey": "PENDIENTE",
  "type": "form",
  "ref": "a1b2c3d4",
  "landing": "software-a-medida",
  "attribution": {
    "gclid": "", "gbraid": "", "wbraid": "", "fbclid": "",
    "utm_source": "", "utm_medium": "", "utm_campaign": "", "utm_content": "", "utm_term": "",
    "gads_campaignid": "", "gads_adgroupid": "", "gads_matchtype": "",
    "landing_url": "", "referrer": ""
  },
  "lead": {
    "name": "", "company": "", "activity": "",
    "phone": "+51999999999", "email": "", "need": ""
  },
  "consent": { "dataProcessing": true, "ads": "granted" },
  "website": ""
}
```

| Campo | Regla |
|---|---|
| `siteKey`, `type`, `ref` | Obligatorios |
| `lead` | Solo en `form`. En `whatsapp_click` no se envía |
| `attribution` | Mandar lo que haya; omitir o dejar vacío lo demás |
| `consent.ads` | `granted` o `denied`, según el aviso de cookies (`denied` si no respondió) |
| `consent.dataProcessing` | La casilla del formulario. En `whatsapp_click`, `false` |
| `website` | El campo trampa contra bots: se envía tal cual |
| Tamaño | Máximo 10 000 caracteres en total. Los textos largos se recortan: `need` a 1000, las URL a 2000 y el resto entre 20 y 500 |

**Código sugerido**

```js
const CRM = { url: 'https://chats.proshop.lat/api/public/landing/v1/leads', siteKey: 'PENDIENTE' };

function sendToCrm(type, extra) {
  try {
    fetch(CRM.url, {
      method: 'POST',
      keepalive: true,                                    // sigue aunque la página navegue a WhatsApp
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, // evita la consulta previa de CORS
      body: JSON.stringify(Object.assign({
        siteKey: CRM.siteKey, type, ref, landing: CONFIG.landing, attribution: attr,
      }, extra))
    }).catch(() => {});
  } catch (e) { /* el CRM nunca debe bloquear la landing */ }
}

// Formulario (d = datos validados)
sendToCrm('form', {
  lead: { name: d.nombre.trim(), company: d.empresa.trim(), activity: d.actividad.trim(),
          phone: tel, email: d.email.trim(), need: nec },
  consent: { dataProcessing: true, ads: getConsent() === 'granted' ? 'granted' : 'denied' },
  website: d.website || ''
});

// Botones directos
sendToCrm('whatsapp_click', {
  consent: { dataProcessing: false, ads: getConsent() === 'granted' ? 'granted' : 'denied' }
});
```

**Respuestas**

| Código | Significado |
|---|---|
| `202` | Recibido. Repetir el mismo `ref` y `type` no crea duplicados |
| `400` | Datos incorrectos |
| `403` | Clave o dominio no autorizado, o recepción desactivada |
| `429` | Demasiados envíos |

No muestres errores al visitante ni esperes la respuesta para abrir WhatsApp.

La `siteKey` es pública (se ve en el código): solo permite **enviar** leads desde los dominios autorizados. No pongas ninguna otra clave en la landing.

### 5. Privacidad

- [ ] El aviso de privacidad debe decir que los datos del formulario y de la campaña se guardan en el CRM de ProShop.

---

## En Google Ads (quien administre las campañas)

- [ ] Activar el **etiquetado automático** (así llega el `gclid`).
- [ ] Poner este **sufijo de URL final** en cada campaña, cambiando el nombre:

```
utm_source=google&utm_medium=cpc&utm_campaign=NOMBRE_CAMPANA&utm_term={keyword}&utm_content={creative}&gads_campaignid={campaignid}&gads_adgroupid={adgroupid}&gads_matchtype={matchtype}
```

El nombre de la campaña se escribe a mano, sin espacios. Algunos tipos de campaña, como Máximo rendimiento, no tienen palabra clave.

---

## Pruebas antes de dar por terminado

Abrir la landing así:

```
https://landing-software.proshop.lat/?gclid=PRUEBA123&utm_source=google&utm_medium=cpc&utm_campaign=prueba&utm_term=software+a+medida&gads_campaignid=111
```

- [ ] En la pestaña Red, el formulario envía un `POST` con esos valores.
- [ ] Cada botón de WhatsApp envía `whatsapp_click` y el texto lleva el `Ref`.
- [ ] El `Ref` del mensaje es el mismo del envío.
- [ ] Con el CRM caído (o la URL cambiada), WhatsApp se abre igual.
- [ ] Al volver a entrar sin parámetros, la atribución sigue ahí (con cookies aceptadas).
- [ ] Tag Assistant muestra la etiqueta `AW-18588674303` y la conversión en `generate_lead`.

## Qué entregar

1. La landing publicada con estos cambios.
2. Los dominios exactos desde los que enviará (por ejemplo, si hay uno de pruebas).
3. Captura de Tag Assistant.
