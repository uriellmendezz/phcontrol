/**
 * gcal-sync · Pasa la agenda de Pulcro Piletas a Google Calendar (una sola vía: la app manda).
 *
 * Cada turno de la tabla `agenda` es un evento en el calendario GCAL_CALENDAR_ID. El id del evento
 * sale del id del turno, así que nunca se duplica. La tabla `gcal_eventos` guarda un resumen (hash)
 * de lo último que se mandó: solo se llama a Google cuando algo cambió.
 *
 * Quién la llama (ver supabase/gcal.sql):
 *  * los triggers de agenda, clientes y config, con { ids }, { clientes } o { todo: true };
 *  * pg_cron cada 30 minutos con { todo: true } (repara lo que se haya perdido);
 *  * la app, desde Ajustes, con { todo: true } o { todo: true, forzar: true } (vuelve a mandar todo).
 *
 * Secretos (Supabase → Edge Functions → Secrets, o `supabase secrets set`):
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, GCAL_CALENDAR_ID, GCAL_WEBHOOK_SECRET
 *   APP_URL (opcional: dirección de la app, para poner en cada evento un enlace al turno)
 * SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los pone Supabase solo.
 *
 * Se publica SIN verificación de JWT (--no-verify-jwt): la función revisa ella misma que quien llama
 * tenga el secreto del webhook o una sesión válida de la app.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

const TZ = 'America/Argentina/Cordoba';
const DIAS_ATRAS = 60; // turnos más viejos que esto no se crean en el calendario (los que ya están se mantienen)
const LIMITE_MS = 110_000; // corta antes del límite de la función; lo que falte lo termina la próxima pasada
const TIPOS: Record<string, { label: string; color?: string }> = {
  '': { label: 'Mantenimiento', color: '7' }, // turquesa
  vaciado: { label: 'Vaciado', color: '9' }, // azul
  agua_verde: { label: 'Agua verde', color: '2' }, // verde
  inspeccion: { label: 'Inspección', color: '5' }, // amarillo
  quimicos: { label: 'Químicos', color: '6' } // naranja
};

const env = (k: string) => Deno.env.get(k) || '';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-gcal-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

// ---------------------------------------------------------------- Google
let token: { value: string; exp: number } | null = null;

async function accessToken(): Promise<string> {
  if (token && token.exp > Date.now() + 60_000) return token.value;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env('GOOGLE_CLIENT_ID'),
      client_secret: env('GOOGLE_CLIENT_SECRET'),
      refresh_token: env('GOOGLE_REFRESH_TOKEN'),
      grant_type: 'refresh_token'
    })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error(d.error === 'invalid_grant'
      ? 'Google rechazó el permiso (invalid_grant): volvé a correr scripts/google-calendar-token.mjs y actualizá GOOGLE_REFRESH_TOKEN.'
      : `No se pudo obtener el token de Google: ${d.error_description || d.error || r.status}`);
  }
  token = { value: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 };
  return token.value;
}

/** Llama a la API de Calendar; reintenta si Google pide ir más despacio. */
async function gapi(method: string, path: string, body?: unknown): Promise<Response> {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(env('GCAL_CALENDAR_ID'))}/events`;
  for (let intento = 0; ; intento++) {
    const r = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${await accessToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const lento = r.status === 429 || (r.status === 403 && /rateLimit|userRateLimit/i.test(await r.clone().text()));
    if (!lento || intento >= 4) return r;
    await new Promise((res) => setTimeout(res, 500 * 2 ** intento + Math.random() * 300));
  }
}

async function gerror(r: Response) {
  const t = await r.text().catch(() => '');
  try { return `${r.status} ${JSON.parse(t).error?.message || t}`; } catch { return `${r.status} ${t}`; }
}

/** El id de un evento de Google admite solo 0-9 y a-v: se usa el id del turno en hexadecimal. */
const eventId = (agendaId: string) =>
  'phc' + Array.from(new TextEncoder().encode(agendaId), (b) => b.toString(16).padStart(2, '0')).join('');

async function upsertEvent(agendaId: string, ev: Record<string, unknown>): Promise<'creado' | 'actualizado'> {
  const id = eventId(agendaId);
  let r = await gapi('PUT', `/${id}`, ev);
  if (r.ok) return 'actualizado';
  if (r.status !== 404) throw new Error(await gerror(r));
  r = await gapi('POST', '', { ...ev, id });
  if (r.ok) return 'creado';
  if (r.status === 409) { // ya existía (lo creó otra pasada al mismo tiempo)
    r = await gapi('PUT', `/${id}`, ev);
    if (r.ok) return 'actualizado';
  }
  throw new Error(await gerror(r));
}

async function deleteEvent(agendaId: string) {
  const r = await gapi('DELETE', `/${eventId(agendaId)}`);
  if (!r.ok && r.status !== 404 && r.status !== 410) throw new Error(await gerror(r));
}

// ---------------------------------------------------------------- Armado del evento
type Row = Record<string, any>;

const addDay = (fecha: string, n: number) => {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Suma minutos a una fecha y hora "de pared" (sin zona): devuelve AAAA-MM-DDTHH:MM:00. */
const plusMin = (fecha: string, hora: string, min: number) =>
  new Date(Date.parse(`${fecha}T${hora}:00Z`) + min * 60_000).toISOString().slice(0, 19);

function hoyCordoba() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function recordatorios(cfg: Row): number[] {
  const v = cfg?.gcal?.recordatorios;
  const lista = Array.isArray(v) ? v : [60];
  return [...new Set(lista.map(Number).filter((m) => Number.isInteger(m) && m >= 0 && m <= 40320))].slice(0, 5);
}

/** El evento que tendría que existir para este turno, o null si no tiene que estar en el calendario. */
function buildEvent(a: Row, cli: Row | undefined, pil: Row | undefined, cfg: Row): Record<string, unknown> | null {
  if (a.eliminado || !a.fecha || !cli || cli.eliminado) return null;
  const estado = a.estado || 'pendiente';
  if (estado === 'cancelada') return null;
  const hecha = estado === 'hecha';
  if (hecha && cfg?.gcal?.mostrar_hechas === false) return null;

  const tipo = TIPOS[a.tipo] || TIPOS[''];
  const nombre = [cli.nombre, cli.apellido].filter(Boolean).join(' ').trim() || 'Cliente';
  const hora = /^\d{2}:\d{2}/.test(a.hora || '') ? String(a.hora).slice(0, 5) : '';
  const dur = Number(a.duracion) > 0 ? Number(a.duracion) : 45;
  const appUrl = env('APP_URL').replace(/\/+$/, '');

  const desc = [
    cli.telefono && `Tel: ${cli.telefono}`,
    pil?.nombre && `Pileta: ${pil.nombre}`,
    estado === 'reprogramada' && 'Reprogramada',
    a.notas && `\n${a.notas}`,
    cli.maps_url && `\nMapa: ${cli.maps_url}`,
    appUrl && `Abrir en la app: ${appUrl}/#/agenda/${a.id}`
  ].filter(Boolean).join('\n');

  return {
    summary: `${hecha ? '✓ ' : ''}${tipo.label} · ${nombre}`,
    location: [cli.direccion, cli.barrio].filter(Boolean).join(', '),
    description: desc,
    start: hora ? { dateTime: `${a.fecha}T${hora}:00`, timeZone: TZ } : { date: a.fecha },
    end: hora ? { dateTime: plusMin(a.fecha, hora, dur), timeZone: TZ } : { date: addDay(a.fecha, 1) },
    reminders: { useDefault: false, overrides: hecha ? [] : recordatorios(cfg).map((minutes) => ({ method: 'popup', minutes })) },
    ...(tipo.color ? { colorId: tipo.color } : {}),
    status: 'confirmed',
    transparency: hecha ? 'transparent' : 'opaque',
    extendedProperties: { private: { phc_id: a.id } }
  };
}

async function sha(obj: unknown) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(obj)));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- Lectura de la base
async function selectAll(table: string, cols: string, apply: (q: any) => any): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await apply(admin.from(table).select(cols)).order(table === 'gcal_eventos' ? 'agenda_id' : 'id').range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

const chunks = <T>(arr: T[], n = 200) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function byIds(table: string, cols: string, field: string, ids: string[]): Promise<Row[]> {
  const out: Row[] = [];
  for (const part of chunks([...new Set(ids.filter(Boolean))])) out.push(...await selectAll(table, cols, (q) => q.in(field, part)));
  return out;
}

const AGENDA_COLS = 'id, eliminado, cliente_id, pileta_id, tipo, fecha, hora, duracion, estado, notas';

async function candidatos(body: Row): Promise<Row[]> {
  if (Array.isArray(body.ids)) return byIds('agenda', AGENDA_COLS, 'id', body.ids.map(String));
  const desde = addDay(hoyCordoba(), -DIAS_ATRAS);
  if (Array.isArray(body.clientes)) {
    const filas = await byIds('agenda', AGENDA_COLS, 'cliente_id', body.clientes.map(String));
    const enCal = new Set((await byIds('gcal_eventos', 'agenda_id', 'agenda_id', filas.map((f) => f.id))).map((f) => f.agenda_id));
    return filas.filter((f) => (f.fecha && f.fecha >= desde) || enCal.has(f.id));
  }
  // todo: los turnos recientes y futuros, más cualquiera que ya tenga evento.
  const recientes = await selectAll('agenda', AGENDA_COLS, (q) => q.gte('fecha', desde));
  const vistos = new Set(recientes.map((f) => f.id));
  const enCal = (await selectAll('gcal_eventos', 'agenda_id', (q) => q)).map((f) => f.agenda_id).filter((id) => !vistos.has(id));
  return [...recientes, ...await byIds('agenda', AGENDA_COLS, 'id', enCal)];
}

// ---------------------------------------------------------------- Sincronización
async function sincronizar(body: Row) {
  const t0 = Date.now();
  const filas = await candidatos(body);
  const res = { ok: true, revisados: filas.length, creados: 0, actualizados: 0, borrados: 0, sin_cambios: 0, parcial: false, errores: [] as string[] };
  if (!filas.length) return res;

  const [clientes, piletas, guardados, cfgRow] = await Promise.all([
    byIds('clientes', 'id, eliminado, nombre, apellido, telefono, direccion, barrio, maps_url', 'id', filas.map((f) => f.cliente_id)),
    byIds('piletas', 'id, nombre', 'id', filas.map((f) => f.pileta_id)),
    byIds('gcal_eventos', 'agenda_id, hash', 'agenda_id', filas.map((f) => f.id)),
    admin.from('config').select('valor').eq('id', 'app').maybeSingle()
  ]);
  const cfg = cfgRow.data?.valor || {};
  const cli = new Map(clientes.map((c) => [c.id, c]));
  const pil = new Map(piletas.map((p) => [p.id, p]));
  const hash = new Map(guardados.map((g) => [g.agenda_id, g.hash]));

  for (const a of filas) {
    if (Date.now() - t0 > LIMITE_MS) { res.parcial = true; break; }
    try {
      const ev = buildEvent(a, cli.get(a.cliente_id), pil.get(a.pileta_id), cfg);
      const previo = hash.get(a.id);
      if (!ev) {
        if (previo === undefined && !body.forzar) { res.sin_cambios++; continue; }
        await deleteEvent(a.id);
        await admin.from('gcal_eventos').delete().eq('agenda_id', a.id);
        if (previo !== undefined) res.borrados++; else res.sin_cambios++;
        continue;
      }
      const h = await sha(ev);
      if (h === previo && !body.forzar) { res.sin_cambios++; continue; }
      res[await upsertEvent(a.id, ev) === 'creado' ? 'creados' : 'actualizados']++;
      const { error } = await admin.from('gcal_eventos').upsert({ agenda_id: a.id, hash: h, sincronizado_en: new Date().toISOString() });
      if (error) throw new Error(`gcal_eventos: ${error.message}`);
    } catch (e) {
      res.errores.push(`${a.id}: ${(e as Error).message}`);
      if (/invalid_grant|token de Google/.test((e as Error).message)) break; // sin permiso no tiene sentido seguir
    }
  }
  res.ok = res.errores.length === 0;
  if (res.errores.length > 10) res.errores = [...res.errores.slice(0, 10), `…y ${res.errores.length - 10} más`];
  return res;
}

// ---------------------------------------------------------------- Entrada
async function autorizado(req: Request) {
  const secreto = env('GCAL_WEBHOOK_SECRET');
  if (secreto && req.headers.get('x-gcal-secret') === secreto) return true;
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return false;
  const { data } = await admin.auth.getUser(jwt);
  return !!data?.user;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, error: 'Usá POST.' }, 405);
  if (!(await autorizado(req))) return json({ ok: false, error: 'No autorizado.' }, 401);

  const faltan = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GCAL_CALENDAR_ID'].filter((k) => !env(k));
  if (faltan.length) return json({ ok: false, error: `Falta configurar en Supabase: ${faltan.join(', ')}.` });

  const body = await req.json().catch(() => ({}));
  try {
    return json(await sincronizar(body));
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: (e as Error).message }, 500);
  }
});
