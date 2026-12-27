/**
 * Sincronización con Supabase.
 *
 * 1) PUSH: se recorre la cola (IndexedDB). Por cada registro pendiente se suben primero sus
 *    fotos locales a Storage, luego se hace upsert del registro completo (el más reciente).
 * 2) PULL: se piden los cambios del servidor desde el último cursor (`servidor_en`).
 * 3) REALTIME: Supabase avisa al instante cuando otro dispositivo guarda algo; se baja ese registro.
 *    El pull al abrir, al volver a la app y cada tanto queda como red de seguridad.
 *
 * Conflictos: "el último en escribir gana" según `actualizado_en`. El trigger de la base ignora
 * un registro más viejo que el guardado; acá se baja el del servidor y se aplica. En el pull, un
 * registro remoto no pisa a uno local con cambios todavía en la cola.
 */
import { idb } from './db.js';
import { isConfigured, isAuthError } from './api.js';
import { getClient } from './supabase.js';
import { ENTITIES, fromRow, toRow } from './schema.js';
import { bus, emit, applyRemote, putLocal, getRaw, allRaw, requeue, setWriteHook } from './store.js';
import { upload, isLocalRef } from './photos.js';

const PHOTO_FIELDS = { visitas: ['foto_antes', 'foto_despues'], piletas: ['foto'], clientes: ['enchufe_foto', 'casa_foto'] };
const BATCH = 80;
const PAGE = 1000; // PostgREST devuelve como mucho 1000 filas por pedido
/** Con Realtime alcanza con una vuelta de control de vez en cuando. */
const CADA_MS = 5 * 60000;
/**
 * Cada bajada vuelve a pedir los últimos minutos: cubre lo que otro dispositivo estaba guardando
 * justo durante la bajada anterior (las transacciones pueden confirmarse fuera de orden).
 */
const SOLAPE_MS = 5 * 60000;

const status = { state: 'ok', pending: 0, error: '', lastSync: null, failed: [] };
let running = null;
let again = false; // hubo un pedido mientras se sincronizaba: hay que repetir
let timer = null;
let backoff = 0;
let lastRun = 0;
let rt = null; // canal de Realtime

export const getStatus = () => ({ ...status });

function setStatus(patch) {
  Object.assign(status, patch);
  emit('sync', getStatus());
}

export async function refreshPending() {
  const n = await idb.count('cola');
  const state = !isConfigured() ? 'sin_configurar'
    : !navigator.onLine ? 'offline'
      : status.state === 'sincronizando' ? 'sincronizando'
        : status.state === 'error' ? 'error'
          : n ? 'pendiente' : 'ok';
  setStatus({ pending: n, state });
  return n;
}

/** Programa una sincronización pronto (agrupa escrituras seguidas). */
export function schedule(delay = 600, quiet = false) {
  clearTimeout(timer);
  refreshPending();
  timer = setTimeout(() => syncNow({ quiet }).catch(() => {}), delay);
}
setWriteHook(() => schedule());

/** Con `quiet` (búsqueda periódica) no se muestra "Sincronizando…". */
export function syncNow({ quiet = false } = {}) {
  if (running) {
    if (!quiet) again = true;
    return running;
  }
  running = doSync(quiet).finally(() => {
    running = null;
    if (again) { again = false; schedule(300); }
  });
  return running;
}

async function doSync(quiet) {
  if (!isConfigured()) { await refreshPending(); return; }
  if (!navigator.onLine) { await refreshPending(); return; }
  lastRun = Date.now();
  if (!quiet) setStatus({ state: 'sincronizando', error: '' });
  let changed = 0; // registros que llegaron de la base: solo entonces se redibujan las pantallas
  try {
    const sb = await getClient();
    ensureRealtime(sb);
    let failed = [];
    let pushError = null;
    try {
      const sent = await push(sb);
      failed = sent.failed;
      changed += sent.changed;
    } catch (e) { pushError = e; }
    // Aunque la subida falle, igual se bajan los cambios de los otros dispositivos.
    changed += await pull(sb);
    if (pushError) throw pushError;
    backoff = 0;
    const lastSync = new Date().toISOString();
    await idb.kvSet('lastSync', lastSync);
    setStatus({ state: failed.length ? 'error' : 'ok', lastSync, failed, error: failed.length ? `${failed.length} registro(s) rechazados por la base de datos` : '' });
    await refreshPending();
  } catch (e) {
    if (isAuthError(e)) emit('auth-expired', {});
    setStatus({ state: 'error', error: e.message || String(e) });
    await refreshPending();
    backoff = Math.min(backoff ? backoff * 2 : 30000, 5 * 60000);
    clearTimeout(timer);
    timer = setTimeout(() => syncNow().catch(() => {}), backoff);
  } finally {
    if (changed) emit('change', { entity: '*' });
  }
}

/** Convierte el error de Supabase en una excepción; marca las de sesión y las de conexión. */
function fail(error, status) {
  const e = new Error(error.message || 'Error de Supabase');
  e.code = error.code;
  e.status = status;
  e.network = status === 0 || /failed to fetch|network|load failed/i.test(error.message || '');
  if (status === 401 || /JWT/i.test(error.message || '')) e.message = 'Sesión vencida';
  return e;
}

async function push(sb) {
  const queue = await idb.getAll('cola');
  if (!queue.length) return { failed: [], changed: 0 };
  // Agrupa por registro: se manda una sola vez la versión actual.
  const byKey = new Map();
  for (const q of queue) {
    const k = `${q.entity}|${q.id}`;
    const prev = byKey.get(k);
    byKey.set(k, { entity: q.entity, id: q.id, seqs: [...(prev?.seqs || []), q.seq] });
  }
  const failed = [];
  let changed = 0;
  const porEntidad = {};
  for (const it of byKey.values()) (porEntidad[it.entity] ||= []).push(it);

  for (const [entity, items] of Object.entries(porEntidad)) {
    for (let i = 0; i < items.length; i += BATCH) {
      const ready = []; // { it, rec }
      for (const it of items.slice(i, i + BATCH)) {
        let rec = getRaw(entity, it.id) || await idb.get(entity, it.id);
        if (!rec) { await idb.delMany('cola', it.seqs); continue; }
        try {
          rec = await uploadPhotosOf(entity, rec);
        } catch (e) {
          // Una foto que no sube no puede trabar al resto: queda en la cola y se reintenta.
          if (isAuthError(e)) throw e;
          failed.push({ entity, id: it.id, error: `No se pudo subir la foto: ${e.message || e}` });
          continue;
        }
        ready.push({ it, rec });
      }
      if (!ready.length) continue;
      changed += await pushBatch(sb, entity, ready, failed);
    }
  }
  return { failed, changed };
}

/** Sube un lote. Si la base rechaza el lote entero por un dato inválido, reintenta de a uno para saber cuál. */
async function pushBatch(sb, entity, ready, failed) {
  const rows = ready.map(({ rec }) => toRow(entity, rec));
  const { data, error, status: st } = await sb.from(entity).upsert(rows, { onConflict: 'id' }).select('id,actualizado_en,servidor_en');
  if (error) {
    const e = fail(error, st);
    if (e.network || isAuthError(e) || ready.length === 1) {
      if (e.network || isAuthError(e)) throw e;
      failed.push({ entity, id: ready[0].it.id, error: e.message });
      return 0;
    }
    let changed = 0;
    for (const r of ready) changed += await pushBatch(sb, entity, [r], failed);
    return changed;
  }
  // Las filas que faltan en la respuesta las ignoró el trigger: el servidor tenía algo igual o más nuevo.
  const guardadas = new Map((data || []).map((r) => [r.id, r]));
  const ignoradas = ready.filter(({ it }) => !guardadas.has(it.id));
  let changed = 0;
  const remotas = new Map();
  if (ignoradas.length) {
    const res = await sb.from(entity).select('*').in('id', ignoradas.map(({ it }) => it.id));
    if (res.error) throw fail(res.error, res.status);
    for (const r of res.data || []) remotas.set(r.id, r);
  }
  for (const { it } of ready) {
    await idb.delMany('cola', it.seqs);
    const local = getRaw(entity, it.id);
    if (await hasNewerQueue(it)) continue; // se editó otra vez mientras subía: esa versión sube después
    const ok = guardadas.get(it.id);
    if (ok) {
      if (local) await applyRemote(entity, { ...local, servidor_en: new Date(ok.servidor_en).toISOString() });
    } else {
      const remota = remotas.get(it.id);
      if (remota) {
        const remote = fromRow(entity, remota);
        if (!local || String(remote.actualizado_en) > String(local.actualizado_en)) changed++;
        await applyRemote(entity, { ...local, ...remote });
      }
    }
  }
  return changed;
}

async function hasNewerQueue(it) {
  const queue = await idb.getAll('cola');
  return queue.some((q) => q.entity === it.entity && q.id === it.id && !it.seqs.includes(q.seq));
}

async function uploadPhotosOf(entity, rec) {
  const fields = PHOTO_FIELDS[entity];
  if (!fields) return rec;
  const next = { ...rec };
  for (const f of fields) {
    if (isLocalRef(next[f])) {
      const fileId = await upload(next[f]);
      next[f] = fileId || '';
      await putLocal(entity, { ...next }); // si falla la foto siguiente, esta no se vuelve a subir
    }
  }
  return next;
}

/** Aplica filas del servidor al dispositivo. Devuelve cuántos registros cambiaron. */
async function applyRows(entity, rows, pendingKeys, since) {
  let changed = 0;
  for (const row of rows) {
    if (!row.id || pendingKeys.has(`${entity}|${row.id}`)) continue;
    const remote = fromRow(entity, row);
    const local = getRaw(entity, row.id);
    // Lo que ya se había recibido vuelve a llegar por el margen: no se reescribe.
    if (since && local && local.actualizado_en === remote.actualizado_en && local.servidor_en === remote.servidor_en) continue;
    if (!local || String(remote.actualizado_en) >= String(local.actualizado_en)) {
      await applyRemote(entity, remote);
      changed++;
    }
  }
  return changed;
}

const pendingKeysNow = async () => new Set((await idb.getAll('cola')).map((q) => `${q.entity}|${q.id}`));

async function pull(sb) {
  const lastPull = await idb.kvGet('lastPull', '');
  const since = lastPull ? new Date(Date.parse(lastPull) - SOLAPE_MS).toISOString() : '';
  const pendingKeys = await pendingKeysNow();
  const data = {};
  let changed = 0;
  let cursor = lastPull;
  for (const entity of Object.keys(ENTITIES)) {
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      let q = sb.from(entity).select('*').order('servidor_en', { ascending: true }).order('id', { ascending: true }).range(from, from + PAGE - 1);
      if (since) q = q.gt('servidor_en', since);
      const { data: page, error, status: st } = await q;
      if (error) throw fail(error, st);
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    data[entity] = rows;
    for (const r of rows) {
      const t = new Date(r.servidor_en).toISOString();
      if (t > cursor) cursor = t;
    }
    changed += await applyRows(entity, rows, pendingKeys, since);
  }
  if (!since && await reconcile(data, pendingKeys)) again = true;
  // El cursor es lo más nuevo que se recibió del servidor (no la hora de este teléfono: puede estar corrida).
  if (cursor) await idb.kvSet('lastPull', cursor);
  return changed;
}

/**
 * Después de bajar TODO: lo que este dispositivo tiene y en el servidor falta (o está más viejo)
 * vuelve a la cola. Recupera registros que se habían perdido en el camino.
 */
async function reconcile(data, pendingKeys) {
  let n = 0;
  for (const [entity, rows] of Object.entries(data)) {
    const remotes = new Map(rows.map((r) => [r.id, r]));
    for (const local of allRaw(entity)) {
      if (pendingKeys.has(`${entity}|${local.id}`)) continue;
      const remote = remotes.get(local.id);
      const falta = remote ? String(local.actualizado_en) > String(remote.actualizado_en) : !local.eliminado;
      if (falta) { await requeue(entity, local); n++; }
    }
  }
  return n;
}

/* ---------- Realtime: los cambios de otros dispositivos llegan al instante ---------- */

const rtIds = {}; // entidad → Set de ids por bajar
let rtTimer = null;

function ensureRealtime(sb) {
  if (rt) return;
  rt = sb.channel('phc-datos');
  for (const entity of Object.keys(ENTITIES)) {
    rt.on('postgres_changes', { event: '*', schema: 'public', table: entity }, (p) => onRealtime(entity, p.new));
  }
  rt.subscribe((st) => {
    // Al (re)conectar se pone al día todo lo que pasó mientras no había conexión con el canal.
    if (st === 'SUBSCRIBED') schedule(300, true);
  });
}

bus.addEventListener('signed-out', () => {
  if (rt) { rt.unsubscribe(); rt = null; }
});

function onRealtime(entity, row) {
  if (!row?.id) return;
  const local = getRaw(entity, row.id);
  // Es el eco de lo que acabo de guardar (o algo más viejo): no hace falta bajarlo.
  if (local && String(local.actualizado_en) >= String(row.actualizado_en)) return;
  (rtIds[entity] ||= new Set()).add(row.id);
  clearTimeout(rtTimer);
  rtTimer = setTimeout(() => flushRealtime().catch(() => {}), 200);
}

/** Baja los registros avisados. Se vuelve a pedir la fila entera: el aviso puede venir sin los campos largos. */
async function flushRealtime() {
  if (!isConfigured()) return;
  const sb = await getClient();
  const pendingKeys = await pendingKeysNow();
  let changed = 0;
  for (const [entity, set] of Object.entries(rtIds)) {
    const ids = [...set];
    delete rtIds[entity];
    if (!ids.length) continue;
    const { data, error } = await sb.from(entity).select('*').in('id', ids);
    if (error) { schedule(2000, true); return; } // el pull de respaldo lo recupera
    changed += await applyRows(entity, data || [], pendingKeys, '');
  }
  if (changed) emit('change', { entity: '*' });
}

/** Descarta de la cola los registros rechazados (para destrabar la sincronización). */
export async function discardFailed() {
  const queue = await idb.getAll('cola');
  const bad = new Set(status.failed.map((f) => `${f.entity}|${f.id}`));
  await idb.delMany('cola', queue.filter((q) => bad.has(`${q.entity}|${q.id}`)).map((q) => q.seq));
  setStatus({ failed: [], state: 'ok', error: '' });
  await refreshPending();
}

/** Baja todo desde cero y vuelve a subir lo que falte en el servidor. */
export async function fullResync() {
  if (running) await running; // la que está en curso volvería a guardar el cursor
  await idb.kvDel('lastPull');
  return syncNow();
}

export async function getQueue() { return idb.getAll('cola'); }

/** Sube cuando cambia cómo se interpretan los datos: obliga a bajar todo de nuevo una vez. */
const SYNC_VERSION = 5; // 5: pasó de Google Sheets a Supabase

let started = false;
export async function initSync() {
  if (started) return;
  started = true;
  if ((await idb.kvGet('syncVersion', 1)) < SYNC_VERSION) {
    await idb.kvDel('lastPull');
    await idb.kvSet('syncVersion', SYNC_VERSION);
  }
  window.addEventListener('online', () => { refreshPending(); schedule(500); });
  window.addEventListener('offline', () => refreshPending());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule(300);
    else if (status.pending) syncNow().catch(() => {}); // intenta subir antes de que el sistema pause la app
  });
  // En la PC se puede volver a la ventana sin que cambie la visibilidad.
  const alVolver = () => { if (Date.now() - lastRun > 10000) schedule(300); };
  window.addEventListener('focus', alVolver);
  window.addEventListener('pageshow', alVolver);
  // Red de seguridad: aunque Realtime esté caído, a la vista se buscan los cambios cada tanto.
  setInterval(() => {
    if (!navigator.onLine || running || (document.visibilityState !== 'visible' && !status.pending)) return;
    syncNow({ quiet: !status.pending && status.state === 'ok' }).catch(() => {});
  }, CADA_MS);
  idb.kvGet('lastSync').then((t) => setStatus({ lastSync: t }));
  refreshPending();
  schedule(1200);
}
