# Gestor de Garantías · Ferre Don Nico

App para registrar las garantías de los clientes, imprimir su ticket en la Epson TM-T88 (80 mm) y dar seguimiento hasta que se entregan.
Los datos viven en una hoja de Google Sheets y la app se conecta **directo** a ella con un Apps Script (sin SheetDB).

## Qué hace

- **Registro:** captura la garantía e imprime el ticket (con logo) con el botón Imprimir; ya no se descarga solo. El folio `GAR-0001` lo asigna la hoja al guardar, así nunca se repite aunque dos cajas registren al mismo tiempo.
- **Embarque:** busca el folio y lo marca como enviado al proveedor.
- **Consulta:** busca el folio, lo marca como *En tienda*, *Nota de crédito* o *Entregada*, y permite **reimprimir el ticket**.
- El folio se puede buscar como `GAR-0015`, `gar-15` o solo `15`.
- Muestra cuántos días lleva abierta cada garantía (en rojo después de 30 días).
- **Avisos al cliente:** en Consulta, *Avisar por WhatsApp* manda el mensaje según el estatus (En tienda / Nota de crédito) y cuenta el aviso; *Registrar llamada* cuenta avisos por teléfono. Calendario: 1º al llegar a tienda, 2º a los 6 días, 3º a los 15 días.
- **Revisión de los lunes (Reporte):** avisos que tocan (2º y 3º), garantías con 3 avisos, más de 30 días (sin nota de crédito) y nota de crédito; PDF para la revisión del Jefe de Operaciones con el Gerente.
- **Asistente de dudas:** botón *¿Dudas?* con las preguntas frecuentes del manual (se editan en `src/lib/faq.ts`).
- **Ticket en dos copias** (cliente y tienda) con firma del cliente y nombre y firma de quien recibe en ambas; envío del comprobante por **WhatsApp**.

### Estatus

| En la hoja | En la app | Significa |
|---|---|---|
| Sin Enviar | Sin enviar | Recibida en tienda, falta mandarla al proveedor |
| En proceso | Con proveedor | Ya se embarcó |
| En Tienda | En tienda | Regresó del proveedor, espera al cliente |
| Nota de Crédito | Nota de crédito | El proveedor la resolvió con nota de crédito |
| Listo | Entregada | Ya se entregó al cliente (queda cerrada) |

Si se intenta entregar una garantía que aún no regresa del proveedor, la app pide confirmar.

## Configuración (una sola vez)

### 1. Apps Script en la hoja

1. Abre la hoja de Google Sheets de garantías y entra a **Extensiones > Apps Script**.
2. Borra lo que haya y pega el contenido de [`apps-script/Code.gs`](apps-script/Code.gs).
3. En **Configuración del proyecto (engrane) > Propiedades del script** agrega `API_KEY` con una clave propia (ej. una frase larga sin espacios). Si tu clave estaba escrita en el código viejo, cópiala aquí **antes** de pegar el código nuevo: el archivo ya no la trae y, sin la propiedad, la app marcará "Falta configurar API_KEY".
4. Si las garantías no están en la primera pestaña, escribe su nombre en `SHEET_GARANTIAS`.
5. Guarda y ejecuta la función `probarConexion` (autoriza los permisos). En el registro debe salir cuántas garantías hay y el siguiente folio.
6. **Implementar > Nueva implementación** > tipo **Aplicación web**:
   - Ejecutar como: **Yo**
   - Quién tiene acceso: **Cualquier usuario**
7. Copia la URL que termina en `/exec`.

> Cada vez que se actualice `Code.gs` (por ejemplo, al agregar el contador de avisos) hay que pegar el código nuevo y publicar una **Nueva versión**; si no, la app marcará "Acción no válida".

> Si después cambias el código del script: **Implementar > Administrar implementaciones > Editar > Nueva versión**. Así la URL no cambia.

### 2. Variables de la app

En Vercel (Settings > Environment Variables), en AI Studio (Secrets) o en un archivo `.env.local`:

```
VITE_SHEETS_API_URL=https://script.google.com/macros/s/XXXX/exec
VITE_SHEETS_API_KEY=la-misma-clave-del-paso-3
```

Después de guardarlas hay que volver a publicar (redeploy) para que la app las tome.

## Avisos automáticos por WhatsApp

El Apps Script manda los mensajes por la API oficial de WhatsApp (Meta). La app nunca ve la clave.

| Momento | Plantilla | Cuenta como aviso |
|---|---|---|
| Al registrar (a cualquier hora) | `garantia_recibida` | No |
| Al marcar *En tienda* / *Nota de crédito* | `garantia_en_tienda` / `garantia_cambio_autorizado` | Sí, el 1º |
| Revisión diaria: 6 días después del 1º | `garantia_recordatorio` (2 de 3) | Sí |
| Revisión diaria: 9 días después del 2º (día 15) | `garantia_recordatorio` (3 de 3) | Sí |
| 3 avisos y 30 días desde que quedó lista | `garantia_sin_recoger` (a gerencia) | No |

- Solo a clientes que aceptaron (casilla en Registro) y con teléfono de 10 dígitos. Los demás se avisan como antes (llamada o WhatsApp a mano).
- Los avisos automáticos salen solo de 9:00 a 19:00. Si se marca *En tienda* después de las 19:00, el 1er aviso sale en la revisión del día siguiente.
- Un error de WhatsApp nunca frena el registro, el cambio de estatus ni la impresión del ticket: queda anotado en la columna `waError` y sale en el Reporte (*WhatsApp que fallaron*).
- Si Meta avisa que un mensaje no se entregó, la revisión diaria lo resta del contador y lo anota en observaciones ("avisar por llamada"). Ese aviso ya no se repite solo. Al registrar la llamada en Consulta, el error se limpia.
- Máximo un aviso por garantía al día, también con el botón. Si la garantía regresa otra vez del proveedor (Con proveedor → En tienda), los avisos empiezan de nuevo.
- El aviso a gerencia solo aplica a garantías que pasaron a En tienda / Nota de crédito con esta versión (las anteriores no tienen fecha de "lista").

### Propiedades del script

En el editor de Apps Script: **Configuración del proyecto (engrane) > Propiedades del script > Agregar propiedad**.

| Propiedad | Valor |
|---|---|
| `API_KEY` | La misma clave que `VITE_SHEETS_API_KEY` de la app. Antes estaba escrita en el código; ahora va aquí. |
| `WHATSAPP_TOKEN` | La clave de acceso de WhatsApp (Meta). **Nunca** en el código, en el repo ni en variables `VITE_*`. |
| `AVISO_GERENCIA` | Quién recibe el aviso interno: `Nombre:521XXXXXXXXXX,Nombre:521XXXXXXXXXX` |
| `WHATSAPP_MODO_PRUEBA` | `true` mientras pruebas: solo se avisa a garantías cuyo cliente empieza con "PRUEBA", y todo llega al número de prueba con "[PRUEBA]" en el nombre. Los clientes reales siguen como antes. Cámbialo a `false` para salir a producción. |
| `WHATSAPP_NUMERO_PRUEBA` | El número que recibe todo en modo prueba, con `521` + 10 dígitos. |

En la misma pantalla, la **zona horaria** del proyecto debe ser *(GMT-06:00) Ciudad de México*.

### Activador diario

Ejecuta `instalarActivador` una sola vez desde el editor (menú de funciones > `instalarActivador` > Ejecutar). Programa `revisarAvisosDiarios` todos los días entre 10:00 y 11:00. Para revisarlo: menú izquierdo **Activadores** (reloj). Volver a ejecutarlo no duplica el activador.

`revisarAvisosDiarios` también lee la hoja *Respuestas WhatsApp - Avisos Ferretería* para saber si cada mensaje se entregó, se leyó o falló. La cuenta que es dueña del script necesita poder abrir esa hoja.

### Al cambiar `Code.gs`

**Implementar > Administrar implementaciones > Editar (lápiz) > Versión: Nueva versión**. No uses *Nueva implementación*: cambiaría la URL y la app dejaría de conectarse.

### Pruebas desde el editor

- `probarConexion`: confirma la hoja, el modo prueba y que la clave esté puesta (no la muestra).
- `probarWhatsApp`: manda una plantilla de ejemplo al número de prueba.
- `pruebaCompleta`: registra una garantía "PRUEBA", la marca En tienda y simula el aviso 2 (3 mensajes a tu número). La deja cerrada al final.
- Si un envío marca el error `132001`, esa plantilla todavía no está aprobada en Meta: el aviso queda pendiente y se reintenta en la siguiente revisión diaria.

## Desarrollo local

```
npm install
npm run dev
```

## Seguridad

- La clave va dentro de la app publicada, así que es una protección básica: evita que alguien use la hoja sin conocer la URL y la clave. No compartas la URL del script.
- El script solo permite **agregar** garantías y **cambiar** estatus, fechas y observaciones. No permite borrar ni modificar los datos del cliente.
- La URL anterior de SheetDB quedó en el historial público del repositorio: **desactívala o bórrala en sheetdb.io** en cuanto la nueva conexión funcione.
