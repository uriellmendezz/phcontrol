# Pulcro Piletas

PWA de gestión para el mantenimiento de piletas (zona norte de Córdoba). Funciona sin conexión,
guarda todo primero en el dispositivo y sincroniza con Supabase (Postgres) entre todos tus dispositivos.

- **Costo cero:** HTML + CSS + JavaScript (ES modules), sin build. Hosting en GitHub Pages.
- **Datos:** Supabase: Postgres (con RLS), Auth (email y contraseña), Storage (fotos, bucket privado) y Realtime. Antes: Google Sheets + Apps Script (ver sección 2.8).
- **Clima:** Open-Meteo (sin API key).
- **Librerías:** Chart.js 4.4.1 y html-to-image 1.11.11 desde jsDelivr (versión fija; el Service Worker las deja offline).

---

## 1. Estructura

```
phcontrol/
├── index.html                 Shell de la app (meta iOS, splash, header, tabbar)
├── manifest.webmanifest       PWA (start_url y scope relativos → funciona en /phcontrol/)
├── sw.js                      Service Worker (precache + offline). Subí VERSION en cada deploy
├── .nojekyll                  Evita que GitHub Pages procese el sitio con Jekyll
├── .gitignore                 Excluye tu material privado del repo público
├── supabase/
│   ├── schema.sql             Tablas, trigger "el último gana", RLS, Realtime y bucket de fotos (pegar en el SQL Editor)
│   ├── gcal.sql               (opcional) Triggers y tarea cada 30 min para Google Calendar (sección 2.9)
│   └── functions/             Edge Functions: gcal-sync (agenda → Google Calendar) y mejorar-texto (IA, Groq)
├── scripts/
│   ├── migrar-desde-sheets.mjs  Migración única de Google Sheets → Supabase (corre en tu PC)
│   └── google-calendar-token.mjs  Permiso de Google y creación del calendario (una vez)
├── apps-script/               (retirado) backend anterior sobre Google Sheets, solo como respaldo
├── assets/
│   ├── logo/                  main-logo.png, logo-white/azul.png (horizontal), logo-vertical-*.png, isotipo-*.png
│   ├── icons/                 180, 192, 512 y maskable (isotipo sobre azul)
│   ├── splash/                Pantallas de inicio iOS
│   ├── img/ondas.svg          Patrón de agua (inicio y tarjeta exportable)
│   └── fonts/                 Petrov Sans / Hurme (números) / Outfit (ver assets/fonts/LEEME.md)
├── css/
│   ├── tokens.css             ← Marca: colores, tipografía, espaciados (cambiar paleta acá)
│   ├── base.css               Reset, layout, header, tabbar, safe areas
│   ├── components.css         Botones, tarjetas, formularios, hojas, skeletons…
│   └── views.css              Estilos por pantalla y tarjeta exportable
├── data/teorico.json          ← Contenido del Teórico (editable sin tocar código)
└── js/
    ├── app.js                 Arranque
    ├── router.js              Hash routing (#/inicio, #/clientes/:id…)
    ├── data/                  IndexedDB, cola de sync, API, fotos, ajustes, borradores
    ├── domain/                Química, agenda, estadísticas, clima, alertas
    ├── ui/                    Plantillas seguras, íconos, modales, toasts, gráficos, tarjeta
    ├── util/                  Formatos AR, geolocalización, CSV, markdown, carga de librerías
    └── views/                 Una pantalla por archivo
```

---

## 2. Configurar Supabase — paso a paso

### 2.1 Crear el proyecto
1. Entrá a https://supabase.com, creá una cuenta y **New project** (plan Free). Región: **South America (São Paulo)**.
2. Elegí una contraseña de base de datos y guardala en tu gestor de contraseñas.

### 2.2 Crear las tablas
1. **SQL Editor → New query**, pegá **todo** `supabase/schema.sql` y **Run**.
2. Crea una tabla por entidad (clientes, piletas, visitas, agenda, trabajos, stock, ventas, compras, config), el trigger
   "el último en escribir gana", la seguridad por filas (RLS: solo un usuario con sesión lee o escribe), Realtime y el bucket privado `fotos`.
3. Se puede correr más de una vez sin perder datos.

### 2.3 Crear tu usuario
1. **Authentication → Users → Add user → Create new user**: tu email y una contraseña (marcá *Auto Confirm User*).
2. **Authentication → Sign In / Providers → Email** (o *Settings*): desactivá **Allow new users to sign up**. Así nadie más puede crear cuentas.

**Más de una persona.** Cada uno tiene su usuario y la app registra quién crea y quién edita cada cosa
(columnas `creado_por` y `actualizado_por`, se ven en cada turno, visita o trabajo y en **Más → Actividad**).
El nombre que se muestra sale del usuario de Supabase (`user_metadata.nombre`). Con el `.env` cargado:
```
node scripts/usuario.mjs crear email@ejemplo.com Franco     # crea el usuario y muestra una contraseña al azar
node scripts/usuario.mjs nombre tu@email.com Uriel          # le pone nombre a un usuario que ya existe
node scripts/usuario.mjs listar
```
Antes de publicar la versión con usuarios, corré de nuevo `supabase/schema.sql` (agrega esas columnas).

### 2.4 Conectar la app
1. **Project Settings → API**: copiá **Project URL** y la clave **anon / public**.
2. Pegalas en `js/config.js` (`SUPABASE_URL`, `SUPABASE_ANON_KEY`). No son secretas: los datos los protege RLS.
3. **Nunca** pegues la clave `service_role` en el código: ignora RLS.

### 2.5 Migrar lo que ya tenés en Google Sheets (una sola vez)
1. Abrí la app vieja en cada dispositivo y esperá a que diga *Sincronizado* (cola vacía).
2. Agregá al `.env` de la raíz (ya está ignorado por git) estas dos líneas, junto a `USUARIO` y `PASSWORD`:
   `SUPABASE_URL=https://xxxx.supabase.co` y `SUPABASE_SERVICE_KEY=` (la `service_role`, Project Settings → API).
3. `node scripts/migrar-desde-sheets.mjs` (Node 22.12+). Sube todas las filas, pasa las fotos de Drive a Storage y compara cantidades.
   `--solo-contar` no escribe nada; `--sin-fotos` omite las fotos. Se puede repetir sin duplicar.
4. Publicá la app nueva (sección 5) e ingresá en cada dispositivo con tu email y contraseña: lo que hubiera quedado sin subir en
   un dispositivo se sube solo, y el resto se baja.

### 2.6 Cómo viaja cada dato
- **Entidades**: tabla con el mismo nombre; columnas = `ENTITIES` de `js/data/schema.js`. `''` en número, fecha y hora se guarda como `NULL`.
  Si agregás un campo a la app, agregalo también a la tabla (`alter table … add column …`) antes de publicar.
- **Fotos**: se comprimen en el teléfono (máx. 1280 px, JPEG 0,7), se guardan en IndexedDB y al sincronizar se suben al bucket
  privado `fotos`. En el registro solo queda el nombre del archivo; las fotos migradas de Drive conservan su ID como nombre.
- **Edición manual** en el Table Editor: poné también en `actualizado_en` la fecha y hora de ahora (ISO), o el trigger ignora el cambio.

### 2.7 Seguridad
- Sin sesión no se lee ni se escribe nada (RLS). La anon key sola no da acceso a los datos.
- Las sesiones se renuevan solas; si perdés un dispositivo: Authentication → Users → tu usuario → *Sign out*, o cambiá la contraseña.

### 2.8 Apps Script y la hoja (retirados)
La app ya no usa `apps-script/`. Queda como respaldo histórico: dejá la hoja como está y no la compartas. Cuando confirmes que
todo está bien en Supabase podés borrar la carpeta `apps-script/` del repositorio.

### 2.9 Google Calendar (opcional)
Cada visita agendada aparece como evento en un calendario **"Pulcro Piletas"** de tu cuenta de Google, con aviso en el
teléfono. Va **en una sola vía**: la app manda. Lo que cambies en Google se pisa en la próxima actualización.

Cómo funciona: cuando un turno llega a Supabase (desde cualquier dispositivo, también lo cargado sin señal), un trigger avisa a la
Edge Function `gcal-sync`, que crea, actualiza o borra el evento. Cada 30 minutos repasa todo por si algún aviso se perdió.
Turnos cancelados o borrados, y los de clientes eliminados, se borran del calendario. Los hechos quedan con ✓ (se puede desactivar
en Ajustes). Los avisos (1 día, 2 h, 1 h, 30 o 15 minutos antes) se eligen en **Ajustes → Google Calendar**.

**1. Google Cloud (una vez)**
1. https://console.cloud.google.com → creá un proyecto (por ejemplo "Pulcro Piletas").
2. **APIs y servicios → Biblioteca** → habilitá **Google Calendar API**.
3. **Pantalla de consentimiento de OAuth** (Google Auth Platform): tipo **Externo**, completá nombre y email, agregá tu email como
   usuario de prueba y después **Publicar la app** (*In production*). **Importante:** en modo *Testing* el permiso vence a los 7 días.
   No hace falta verificarla: al dar el permiso Google muestra "app no verificada" → *Configuración avanzada → Ir a…*.
4. **Credenciales → Crear credenciales → ID de cliente de OAuth** → tipo **App de escritorio**. Copiá el ID y el secreto al `.env`:
   ```
   GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=xxxx
   APP_URL=https://TU-USUARIO.github.io/TU-REPO      (opcional: enlace al turno dentro de cada evento)
   ```

**2. Dar el permiso y crear el calendario**
```
node scripts/google-calendar-token.mjs
```
Abre el navegador, pide permiso (solo para calendarios que crea la app: no ve tus otros calendarios), crea el calendario y guarda
`GOOGLE_REFRESH_TOKEN`, `GCAL_CALENDAR_ID` y `GCAL_WEBHOOK_SECRET` en el `.env`, más un `.env.gcal` con lo que necesita la función.
Los dos archivos quedan fuera del repo.

**3. Publicar la función y cargar los secretos** (necesita iniciar sesión una vez con `npx supabase login`)
```
npx supabase functions deploy gcal-sync --no-verify-jwt --project-ref TU-PROYECTO
npx supabase secrets set --env-file .env.gcal --project-ref TU-PROYECTO
```
(Sin la CLI: **Edge Functions → Deploy a new function → Via Editor**, nombre `gcal-sync`, pegá `supabase/functions/gcal-sync/index.ts`,
desactivá *Verify JWT*, y cargá cada valor de `.env.gcal` en **Edge Functions → Secrets**.)

**4. Conectar la base**: en el SQL Editor corré las dos líneas `vault.create_secret(...)` que te mostró el script y después
todo `supabase/gcal.sql`.

**5. Probar**: Ajustes → Google Calendar → **Actualizar ahora**. Tus visitas aparecen en Google Calendar (en el teléfono, activá
el calendario "Pulcro Piletas" en la app de Google Calendar si no se ve).

Si algo falla: Supabase → Edge Functions → `gcal-sync` → *Logs*. Si dice `invalid_grant`, el permiso venció (¿quedó la app en
*Testing*?): volvé a correr el paso 2 y el `secrets set`.


### 2.10 Mejorar observaciones con IA (opcional)
En **Registrar visita → Observaciones**, el botón **Mejorar con IA** reescribe lo que anotaste: mejor redactado, sin errores de
ortografía y con 400 caracteres como máximo, sin inventar datos. Se puede **Deshacer**. Necesita conexión.

Usa el plan gratis de [Groq](https://console.groq.com) (modelo `qwen/qwen3.8-27b`; si no está o se agota el límite, prueba con
`openai/gpt-oss-120b` y `openai/gpt-oss-20b`). La clave nunca está en la app: la usa la Edge Function `mejorar-texto`, que solo responde con tu sesión.
1. En https://console.groq.com/keys creá una API key.
2. Publicá la función y cargá la clave:
   ```
   npx supabase functions deploy mejorar-texto --no-verify-jwt --project-ref TU-PROYECTO
   npx supabase secrets set GROQ_API_KEY=gsk_... --project-ref TU-PROYECTO
   ```
   (Opcional: `GROQ_MODEL` para usar otro modelo de Groq.)
---

## 3. Sincronización, offline y conflictos

- **Toda escritura** va primero a IndexedDB y a una **cola** (en la misma transacción). La cola se procesa al guardar,
  al volver la conexión y al volver a la app; con errores reintenta con espera creciente (30 s → 5 min).
- **Entre dispositivos**: **Supabase Realtime** avisa al instante cuando otro dispositivo guarda algo y la app baja ese registro.
  Como red de seguridad también se buscan cambios al abrir, al volver a la app, al reconectar Realtime y cada 5 min a la vista.
  Si algo no aparece, usá Ajustes → *Sincronizar todo de nuevo* (compara todo y vuelve a subir lo que falte).
- **Indicador** en el header: *Sincronizado / Pendiente (N) / Sin conexión / Error / Sin conectar*. Tocalo para sincronizar o ver el detalle.
- **Conflictos: gana el último en escribir**, comparando `actualizado_en`. El trigger de la base descarta un registro más viejo
  (o igual) que el guardado; el dispositivo baja el del servidor; al bajar cambios, un registro remoto nunca pisa uno local que todavía está en la cola.
- **Borrados**: son lógicos (`eliminado = TRUE`) para que viajen al servidor y a otros dispositivos. Un cliente eliminado
  deja de verse en la agenda y se puede restaurar desde Clientes → Eliminados (vuelven sus piletas y turnos).
- **Borradores**: los formularios (visita, cliente, pileta, agenda) se guardan mientras escribís y se recuperan si se cierra la app.
- **iOS** puede borrar el almacenamiento de una PWA poco usada: la app pide almacenamiento persistente, avisa antes de cerrar
  con cambios pendientes y en Ajustes muestra la cola. Lo sincronizado vive en Supabase.

---

## 4. Probar localmente

Necesitás un servidor estático (los ES modules no funcionan con `file://`). Desde la carpeta del proyecto:

```bash
python -m http.server 8080
```

Abrí http://localhost:8080. En `localhost` el Service Worker **no se registra** (para no cachear código mientras editás).
Para probar el modo offline agregá `?sw=1`: http://localhost:8080/?sw=1 — después apagá el servidor y recargá.

Para probar en el iPhone dentro de tu Wi-Fi: `python -m http.server 8080 --bind 0.0.0.0` y abrí `http://IP-de-tu-PC:8080`
(sin HTTPS no hay cámara/geolocalización completas ni instalación: para eso usá GitHub Pages).

---

## 5. Publicar en GitHub Pages

1. Creá un repositorio llamado **phcontrol** en GitHub (puede ser público; el `.gitignore` deja afuera tu material de trabajo).
2. Desde la carpeta del proyecto:

```bash
git init -b main
```

```bash
git add .
```

```bash
git commit -m "Pulcro Piletas v1"
```

```bash
git remote add origin https://github.com/TU-USUARIO/phcontrol.git
```

```bash
git push -u origin main
```

3. En GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: main / (root) → Save**.
4. En 1–2 minutos queda en `https://TU-USUARIO.github.io/phcontrol/`.
5. **Cada vez que publiques cambios**, subí `VERSION` en `sw.js` (por ejemplo `v1.0.1`). La app muestra "Hay una versión nueva → Actualizar".

Antes del primer push, revisá con `git status` que **no** aparezcan `Entregas/`, `fuentes_contexto/`, `imagenes pileteas/`, `.af`, etc.

---

## 6. Checklist de pruebas en iPhone

**Instalación**
- [ ] Safari → `https://TU-USUARIO.github.io/phcontrol/` → Compartir → **Añadir a pantalla de inicio**.
- [ ] El ícono es el logo sobre azul `#018EE4` y el nombre "Pulcro Piletas".
- [ ] Al abrir se ve la pantalla de inicio azul con el logo y luego la app a pantalla completa (sin barra de Safari).

**Safe areas y layout**
- [ ] El header no queda debajo de la Dynamic Island / notch; la barra inferior no tapa el indicador de inicio.
- [ ] Girar no rompe nada (la app está pensada en vertical). No hay scroll horizontal en ninguna pantalla.
- [ ] Modo oscuro del iPhone → la app cambia a fondo Navy.

**Teclado**
- [ ] En "Registrar visita", tocar pH/cloro/monto abre teclado numérico, **sin zoom** automático.
- [ ] El campo enfocado queda visible; la barra inferior se esconde con el teclado abierto.

**Cámara y fotos**
- [ ] "Foto antes / después" abre la cámara trasera; la vista previa aparece al instante.
- [ ] Guardar con señal: el indicador pasa por "Sincronizando…" y la foto aparece en Supabase → Storage → fotos.

**Offline**
- [ ] Modo avión → abrir la app desde el ícono: abre y navega todas las secciones (incluido Teórico).
- [ ] Registrar una visita con fotos en modo avión: el indicador dice "Sin conexión · 1".
- [ ] Quitar modo avión: en segundos pasa a "Sincronizado" y la fila aparece en la hoja.

**Compartir por WhatsApp**
- [ ] En una visita → **Enviar reporte** → aparece la tarjeta → **Compartir** → WhatsApp → elegir contacto. Llega como imagen.
- [ ] "Texto" abre WhatsApp con el resumen escrito para el número del cliente.

**Ubicación y mapas**
- [ ] En un cliente: "Usar mi ubicación actual" pide permiso y guarda coordenadas.
- [ ] "Ir" abre Google Maps con la ruta; "Llamar" abre el teléfono; "WhatsApp" abre el chat.

**Calendario**
- [ ] Deslizar a izquierda/derecha cambia de semana/día/mes de forma fluida. Tocar un horario vacío agenda.

---

## 7. Supuestos que tomé

- **Teléfonos**: se guardan como "351 1234567"; para WhatsApp se convierten a `549` + área + número (se quita 0 y 15).
- **"Cliente sin visitar"**: por defecto, más de **8 días** sin visita y sin turno futuro (editable en Ajustes).
- **Lluvia**: aviso desde **60 %** de probabilidad (editable). Pronóstico de 7 días, cacheado 1 h.
- **Temporada**: 1/10 al 31/3. El selector "Temporada" del Inicio compara con la temporada anterior.
- **Ingresos**: se cuenta lo **cobrado** (visitas "pagado" y ventas no pendientes). Las deudas se muestran aparte.
- **Abono mensual**: un cliente con abono registra visitas como "Sin cargo / abono"; el cobro del abono se puede cargar como una visita con monto. (No hay facturación automática mensual.)
- **Recurrencia**: las visitas recurrentes se guardan como filas concretas (una por fecha) con `serie_id`, hasta la fecha que elijas (por defecto 12 semanas o fin de temporada).
- **Tipos de trabajo**: mantenimiento, inspección y aplicación de químicos se cobran por visita. El vaciado tiene un
  precio único por trabajo (pestaña `Trabajos`), puede llevar varios días y se cobra en un solo pago: cuenta como
  ingreso el día que se cobra y como deuda cuando está terminado y sin cobrar.
- **Pestaña extra `Compras`**: registra las reposiciones de stock (fecha, producto, cantidad, costo).
- **Calculadora**: el único dato fijo es la equivalencia de unidades **1 ppm = 1 g/m³**. Con productos líquidos y concentración en "%", se interpreta % p/v (g cada 100 mL). El objetivo por defecto es el punto medio del rango. El cloro objetivo del shock y las esperas quedan vacíos hasta que los cargues.
- **Productos sugeridos**: se crean en Stock solo si tocás "Cargar productos sugeridos", con cantidad 0 y sin concentraciones.
- **Lista de compras**: sugiere reponer hasta el doble del umbral mínimo.
- **Teórico**: contenido cualitativo (síntomas, causas, pasos, precauciones). No incluye dosis: remite a la calculadora con tus etiquetas. Los únicos números son los rangos de la sección 6.7.

## 8. Limitaciones conocidas

- **No probé contra tu proyecto de Supabase** (necesita tu cuenta). Sí probé la app completa en local: alta de cliente con pileta y coordenadas, agenda semanal con detección de solapamiento, calculadora, registro desde la calculadora con descuento de stock, borrado con devolución de stock, tarjeta exportable (1080 px) y apertura offline con el servidor apagado.
- **Compartir archivos** (`navigator.share` con imagen) funciona en Safari iOS 15+; en navegadores de escritorio que no lo soportan aparece solo "Descargar".
- **Enlaces cortos de Maps** (`maps.app.goo.gl`) se guardan tal cual y "Ir" los abre, pero el navegador no puede sacarles las coordenadas: ese cliente no aparece en el mapa de la app ni tiene clima propio. Para eso usá "Usar mi ubicación actual" o un enlace largo.
- El plan gratuito de Supabase pausa el proyecto tras 1 semana sin actividad (se reactiva con un clic en el panel) y tiene 1 GB de Storage; para uso diario no se pausa.
- El borrado de una visita devuelve los productos al stock; editar un producto de Stock no recalcula visitas pasadas.
- Si editás una fila a mano en Supabase, respetá los formatos (fechas `AAAA-MM-DD`, horas `HH:MM`) y actualizá `actualizado_en` (ver 2.6).

## 9. Próximos pasos opcionales

- Generar el reporte también en PDF.
- Cobro de abonos mensuales automático (una fila por mes y cliente).
- Ruta optimizada del día (orden de visitas por cercanía).
- Recordatorio por WhatsApp al cliente el día anterior (enlace prellenado desde la agenda).
- Exportar el backup como un único archivo `.zip`.
