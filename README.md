# Espacios Con Piscina

Plataforma de reservas para villas, fincas y espacios de eventos en República Dominicana,
con bot de WhatsApp (Meta Cloud API), sitio público y panel de operaciones.

Tres superficies sobre una sola base de datos:

| Superficie | Qué es | Dónde vive |
|---|---|---|
| Sitio público | Catálogo, disponibilidad en vivo, CTA a WhatsApp | `apps/web` |
| Panel de operaciones | Reservas de la semana, leads, proveedores | `apps/web/src/app/admin` |
| Bot de WhatsApp + API | Webhook, máquina de estados, disponibilidad | `apps/api` |

No se procesan pagos en línea. Todo camino termina en un asesor por WhatsApp; el pago se
registra manualmente cuando se cobra fuera del sistema.

---

## Stack

- **Next.js 16** (App Router, Turbopack, Tailwind v4) — sitio público + panel
- **NestJS 11** — API REST versionada (`/api/v1`), webhook de WhatsApp, workers
- **PostgreSQL 16 + Prisma 6** — datos relacionales; `btree_gist` para el constraint anti-solapamiento
- **Redis + BullMQ** — cola del webhook y descargas de media
- **Zod** — validación en el borde de la API
- **S3 / MinIO** — fotos de propiedades y media recibida por WhatsApp

## Estructura

```
apps/
  api/          NestJS: auth, propiedades, disponibilidad, reservas, leads, proveedores, whatsapp
  web/          Next.js: sitio público + panel de operaciones
packages/
  db/           Prisma schema, migraciones y seed
```

## Arranque local

```bash
npm install
cp .env.example .env          # ya está copiado si clonaste con .env
npm run db:up                 # postgres :5433, redis :6380, minio :9000
npm run db:migrate            # aplica migraciones
npm run db:seed               # 3 propiedades, 1 proveedor, 1 reserva, catálogo

npm run dev:api               # http://localhost:3333/api/v1  (docs en /docs)
npm run dev:web               # http://localhost:3000
```

Login del panel tras el seed: `admin@espaciosconpiscina.com` / `changeme123`.

### Puertos

Postgres y Redis corren en `5433` / `6380` para no chocar con instalaciones locales
en los puertos por defecto.

## Pruebas

```bash
cd apps/api
npx jest --config ./test/jest-e2e.json --runInBand   # webhook: firma, idempotencia, handoff
npm test                                             # parsers de texto en español
```

Las pruebas e2e usan la base de datos de desarrollo y limpian lo que crean.

---

## Decisiones que conviene conocer antes de tocar el código

### Doble reserva imposible a nivel de base de datos

`bookings_no_overlap` es un `EXCLUDE USING gist` sobre
`(propertyId, type, daterange(checkIn, checkOut, '[)'))` limitado a reservas
`CONFIRMED` / `PAID_OFFLINE`. Un bug de aplicación, un reintento de webhook o dos
administradores confirmando a la vez fallan aquí en lugar de duplicar una fecha.
El bloqueo optimista y el `SELECT … FOR UPDATE` del servicio son la primera línea;
esto es la red.

Un `LEAD` **no** consume inventario: es una intención, no una reserva.

Por eso el bot, cuando ya tiene propiedad, fechas y cantidad de personas, crea la
reserva en estado `LEAD` y la enlaza al lead. Quien verifica la ve en el grid de la
semana — propiedad, fechas, personas, total cotizado — en vez de leerla dentro de una
oración. Y como `LEAD` está fuera del constraint y de todas las consultas de
disponibilidad, esa fila no le dice "ocupado" al próximo huésped.

Dos detalles que el código fija con pruebas: si el mismo huésped vuelve a preguntar por
la misma estadía no se crea una segunda reserva, y el lead repetido **no** reclama la
reserva existente — `Lead.bookingId` es único, y un segundo reclamo tumbaría el handoff
entero. Si la creación de la reserva falla, el lead se crea igual: al huésped ya se le
prometió un asesor.

### Las fechas son días de calendario, no instantes

Todas las columnas de calendario son `DATE`, y las consultas SQL reciben strings
`'YYYY-MM-DD'`, nunca objetos `Date`. Convertir un instante a `::date` lo resuelve en
la zona horaria de la sesión (`America/Santo_Domingo`), lo que corre cada límite un día
hacia atrás y hace que estadías adyacentes parezcan solaparse.

`checkIn` es inclusivo y `checkOut` exclusivo, igual que `daterange '[)'`.

### La ventana de 24 horas de Meta

Fuera de las 24h desde el último mensaje del huésped solo se pueden enviar
**plantillas aprobadas**. `WhatsappConversation.expiresAt` registra ese límite;
cualquier seguimiento posterior debe usar `sendTemplate`, no `sendText`.

### El webhook responde primero y trabaja después

`POST /whatsapp/webhook` verifica la firma `X-Hub-Signature-256`, encola y devuelve
`200` de inmediato. Todo lo demás ocurre en el worker de BullMQ. Meta reintenta si
tardamos, y `WhatsappMessage.waMessageId` es único: un reintento no crea un segundo lead.

### El handoff es un estado

Cuando se crea un lead, la conversación queda `assignedToHuman` y el bot deja de
responder en ese hilo para no hablar por encima del personal.

Ese handoff se completa desde el panel: *Responder* en la bandeja de leads escribe por
WhatsApp al huésped, guarda el mensaje en el hilo y sella `firstRespondedAt` — el mismo
campo que alimenta el filtro *sin respuesta > 4h*, así que dejarlo a un click aparte
haría que un lead ya contestado siguiera saliendo como ignorado. La caja solo aparece
si la ventana de 24h está abierta; fuera de ella Meta únicamente acepta plantillas
aprobadas, y ofrecer un cuadro de texto que descarta el mensaje en silencio es peor que
no ofrecer ninguno.

### Alcance de proveedores

Un proveedor solo ve y modifica filas de sus propias propiedades. Eso se aplica en la
capa de consulta (`scopeFor()` en cada servicio), no escondiendo botones en la UI.

### Errores legibles por máquina

Toda respuesta de error tiene la forma `{ error_code, message, field? }`. El bot ramifica
sobre `DATE_UNAVAILABLE` vs `CAPACITY_EXCEEDED`; nunca sobre el texto del mensaje.

### El catálogo se manda con fotos, no como lista

La opción 7 del menú (*Ver todas nuestras propiedades*) ignora la disponibilidad a
propósito: quien pregunta "¿qué tienen?" todavía no dio fechas, y filtrar por
disponibilidad le esconde la mayor parte del negocio — en silencio, además. Se manda
**una foto por propiedad**, con el número en el pie del mensaje: el pie es lo único que
se lee de una imagen en WhatsApp, así que el número con el que hay que responder tiene
que vivir ahí y no en una lista aparte que se scrollea de largo. Una propiedad sin foto
sale igual, como texto, porque saltarla correría todos los números siguientes.

Navegar el catálogo **no** crea lead: mirar no es preguntar, y un lead por cada toque de
curiosidad entierra los que sí significan algo. Cuando el huésped elige una y da fechas,
el flujo respeta esa elección — si está libre la confirma, y si no lo dice con nombre
antes de ofrecer alternativas. Cambiar de propiedad en silencio es cómo alguien termina
reservando el lugar equivocado.

### Códigos de referencia para redes sociales

Cada propiedad puede tener un `refCode` (`REF-VP1`). Poniéndolo en el enlace de la bio
(`wa.me/<phone>?text=REF-VP1`), el bot identifica la propiedad al primer mensaje y se
salta la pregunta "¿cuál publicación viste?", además de dar atribución real por post.

---

## Integración con Meta (pendiente de credenciales)

1. Crear la app en Meta for Developers y añadir el producto WhatsApp.
2. Configurar en `.env`: `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`,
   `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`.
3. Exponer el webhook (`ngrok http 3333` en desarrollo) y registrarlo como
   `https://<host>/api/v1/whatsapp/webhook` con el mismo verify token.
4. Suscribirse al campo `messages`.

Sin credenciales la API funciona en modo *dry-run*: registra lo que habría enviado, de
modo que toda la máquina de estados es probable sin conexión.

> La verificación del negocio en Meta tiene tiempo de espera. Conviene iniciarla antes
> de escribir código de bot, no después.

## Probar el bot antes de tener Meta

El acceso a la Cloud API depende de una cuenta de Meta sin restricciones. Mientras
eso llega, hay dos caminos que ejercitan la **misma** máquina de estados.

### Transporte Twilio (WhatsApp real en tu teléfono)

`WHATSAPP_TRANSPORT=twilio` cambia por dónde salen las respuestas. La entrada se
traduce en el borde: `POST /whatsapp/twilio/webhook` convierte el formulario de
Twilio al mismo sobre que manda Meta y lo encola en la misma cola, así que el
procesador, la idempotencia y el bot no saben cuál proveedor los llamó. Lo único
que cambia río abajo es que las referencias de media son URLs y no ids.

Diferencias que el sandbox **no** puede ocultar:

- **No hay listas ni botones interactivos.** Degradan a texto numerado. El parser
  ya acepta "1"/"2"/"3", así que la conversación sigue siendo contestable.
- **No hay plantillas equivalentes.** Fuera de la ventana de 24h, `sendTemplate`
  falla a propósito en vez de mandar texto libre — que es justo la violación de
  política que las plantillas existen para evitar.
- **Solo escribe a números que se unieron al sandbox** mandando `join <dos-palabras>`
  al número de Twilio, y ese enlace caduca cada 72h.

Puesta en marcha:

```bash
# 1. Túnel público hacia la API local
cloudflared tunnel --url http://localhost:3333     # o: ngrok http 3333

# 2. .env — credenciales desde la consola de Twilio
WHATSAPP_TRANSPORT="twilio"
TWILIO_ACCOUNT_SID="AC…"
TWILIO_AUTH_TOKEN="…"
TWILIO_WHATSAPP_FROM="whatsapp:+14155238886"
TWILIO_WEBHOOK_URL="https://<tunel>/api/v1/whatsapp/twilio/webhook"

# 3. En Twilio → WhatsApp Sandbox Settings, registra esa misma URL en
#    "When a message comes in" (POST).
```

`TWILIO_WEBHOOK_URL` tiene que ser idéntica a la registrada: Twilio firma la URL
que llamó, no la que ve Express detrás del túnel. Si no coinciden, todo entra
como firma inválida y parece un token equivocado.

### Cuando la cuenta de Twilio es trial: sondeo en vez de webhook

Una cuenta trial no tiene dónde registrar el webhook de entrada — el ajuste vive
detrás de la consola de pago — así que el bot quedaría escribiendo sin poder oír.
`TWILIO_POLL_MS="3000"` levanta un sondeo del recurso `Messages` que traduce lo que
encuentra con la **misma** función que usa el webhook y lo pone en la **misma** cola.
Lo único que queda sin ejercitar frente a un despliegue real es el mecanismo de
entrega.

Detalles que importan:

- Solo desarrollo. En producción se ignora y lo dice en el log; ahí el webhook
  existe y es lo correcto.
- La marca de agua se fija al arrancar: los mensajes anteriores al arranque son
  historia (el `join`, las pruebas de ayer) y volver a procesarlos en cada
  reinicio crearía leads de conversaciones que ya pasaron.
- Deduplica contra `waMessageId` antes de encolar, además del control que ya hace
  el procesador.
- Es un temporizador en memoria, a diferencia del barrido de calendarios, que usa
  un *repeatable job* justamente para que dos instancias no disparen dos veces.
  Aquí es aceptable porque "una máquina de desarrollo" es todo el despliegue que
  soporta.

### Simulador en el panel (sin teléfono)

`POST /admin/whatsapp-sim/send` inyecta un mensaje entrante y devuelve el hilo
completo con el estado de la conversación; `POST /admin/whatsapp-sim/reset` borra el
hilo, los leads y las reservas `LEAD` que produjo — esas últimas aparecen en el grid
de la semana y en *requiere atención*, así que dejarlas convertiría cada ensayo en
una estadía falsa que el equipo tiene que aprender a ignorar. En el panel, la pestaña
*Simulador* es un chat contra el bot real, con el estado de la conversación a la vista
(el silencio tras un handoff es intencional, y sin verlo parece un bug) y el catálogo
al lado, marcando qué propiedades están `ACTIVE` — el bot solo ofrece esas.

Los teléfonos simulados empiezan con `0`: ningún E.164 real lo hace, y ambos
transportes se niegan a enviar a esa franja aunque haya credenciales, así que un hilo
de prueba no puede convertirse en un mensaje real. En producción los endpoints
responden 404.

## Calendarios de propietarios

Tres caminos, en orden de preferencia:

1. **Enlace iCal** — el propietario copia la URL de exportación desde su propio panel de
   Airbnb/VRBO/Booking. Estable y sancionado; sobrevive rediseños. La guía que se le manda
   por WhatsApp está en `/ayuda/calendario`.
2. **Anuncio de Airbnb** — lee la disponibilidad pública del anuncio, para propietarios que
   no pueden conseguir ese enlace. Ver advertencias abajo.
3. **Pintar a mano** — el equipo mira el calendario del propietario y arrastra sobre los días
   ocupados. Se guarda el mes completo de una vez, así que volver a guardar lo mismo no
   cambia nada.

Los tres conviven en la misma tabla y no se pisan: los días importados llevan `externalUid`
y solo la sincronización los toca; los bloqueos manuales no lo llevan y sobreviven a
cualquier resync. En el panel se ven en colores distintos y los importados no son editables.

### Sobre la fuente Airbnb

Es una **alternativa**, no la opción por defecto, por razones estructurales:

- El endpoint es una *persisted query* de GraphQL cuyo hash está atado a un build del
  frontend de Airbnb. Rota sin aviso. Por eso vive en `AIRBNB_PDP_QUERY_HASH`: cuando se
  rompe es un cambio de configuración, no un redeploy. El síntoma es
  `"Airbnb rechazó la consulta persistida"`.
- El acceso automatizado a ese endpoint queda fuera de los términos de uso de Airbnb. Es
  decisión del operador; es la razón por la que iCal se prefiere siempre que se pueda.
- `available: false` **no significa "reservado"**. Mezcla reserva real, bloqueo del
  propietario, tiempo de preparación y ventana de antelación. Sirve para "¿está libre?",
  no para saber por qué.
- **No hay reintentos con otra identidad, ni rotación de proxies o user-agents.** Si la
  solicitud es bloqueada o el formato cambia, la sincronización **falla y lo dice**, y el
  equipo usa el calendario manual. Un calendario que deja de actualizarse en silencio es
  idéntico a uno vacío, y así es como se duplica una reserva.

Ninguna de las dos fuentes descarga fotos ni contenido del anuncio.

### Sincronización programada

El barrido corre por cron (`CALENDAR_SYNC_CRON`, por defecto `17 * * * *`) usando un
*repeatable job* de BullMQ, no un temporizador en memoria: si algún día corren dos
instancias de la API, un temporizador dispararía en ambas y duplicaría las peticiones
contra los mismos hosts. En Redis solo hay una entrada y solo un worker toma cada
ocurrencia.

Detalles que importan:

- Corre a los **:17** y no en punto, para no sumarse a la multitud que golpea estos
  servicios a la hora exacta.
- El barrido es secuencial con pausa entre propiedades, y el worker tiene
  `concurrency: 1`, así que una corrida lenta nunca se solapa con la siguiente.
- Vaciar `CALENDAR_SYNC_CRON` desactiva la programación; el disparo manual y la
  sincronización por propiedad siguen funcionando.
- Un cron inválido se registra como error y **no** tumba la API al arrancar.
- `POST /admin/calendar-sync/run` **encola** el barrido en vez de ejecutarlo en la
  petición, que tardaría minutos.

`GET /admin/calendar-sync/health` (y el desplegable *Estado de la sincronización
automática* en el panel) resume el estado de toda la flota. Es lo que delata las dos
fallas silenciosas: un hash de Airbnb caducado tumba todas las propiedades AIRBNB a la
vez, y `staleCount` detecta el caso más callado — que el barrido dejó de correr, algo que
ningún error por propiedad revelaría.

## Prospectos

Propiedades que queremos representar pero aún no. Guarda el enlace del anuncio como
referencia para quien hace la llamada — no publica nada ni copia fotos. Al cerrar el
trato, *Convertir* crea el Provider y el anuncio se arma con lo que envíe el propietario.

## Pendiente

- Boards de eventos (vendors) y cocina (chefs) — el modelo está, falta la UI
- UI de chat para el simulador de WhatsApp — hoy solo se usa por HTTP
- Plantillas de WhatsApp aprobadas para seguimiento fuera de la ventana de 24h
- Subida de fotos desde el panel (hoy las fotos entran por seed o por el bot)
