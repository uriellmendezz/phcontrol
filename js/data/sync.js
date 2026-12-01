/**
 * Sincronización con Google Sheets.
 *
 * 1) PUSH: se recorre la cola (IndexedDB). Por cada registro pendiente se suben primero sus
 *    fotos locales a Drive, luego se manda el registro completo (el más reciente).
 * 2) PULL: se piden los cambios del servidor desde el último cursor (`servidor_en`).
 *
 * Se sincroniza al abrir, al volver a la app, al guardar y cada minuto mientras está a la vista,
 * para recibir lo que se cargó en otros dispositivos.
 *
 * Conflictos: "el último en escribir gana" según `actualizado_en`. El servidor descarta un
 * registro más viejo que el suyo y devuelve el suyo; acá se aplica. En el pull, un registro
 * remoto no pisa a uno local con cambios todavía en la cola.
 */
import { idb } from './db.js';
import { call, isConfigured, isAuthError } from './api.js';
import { ENTITIES, SHEET_TO_ENTITY, normalize, serialize } from './schema.js';
import { emit, applyRemote, putLocal, getRaw, allRaw, requeue, setWriteHook } from './store.js';
import { upload, isLocalRef } from './photos.js';

const PHOTO_FIELDS = { visitas: ['foto_antes', 'foto_despues'], piletas: ['foto'] };
const BATCH = 80;
const CADA_MS = 60000;
/**
 * Cada bajada vuelve a pedir los últimos minutos: cubre lo que otro dispositivo estaba subiendo
 * justo durante la bajada anterior, que si no quedaba salteado para siempre.
 */
const SOLAPE_MS = 5 * 60000;

const status = { state: 'ok', pending: 0, error: '', lastSync: null, failed: [] };
let running = null;
let again = false; // hubo un pedido mientras se sincronizaba: hay que repetir
let timer = null;
let backoff = 0;
let lastRun = 0;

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
export function schedule(delay = 600) {
  clearTimeout(timer);
  refreshPending();
  timer = setTimeout(() => syncNow().catch(() => {}), delay);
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
  let changed = 0; // registros que llegaron de la hoja: solo entonces se redibujan las pantallas
  try {
    let failed = [];
    let pushError = null;
    try {
      const sent = await push();
      failed = sent.failed;
      changed += sent.changed;
    } catch (e) { pushError = e; }
    // Aunque la subida falle, igual se bajan los cambios de los otros dispositivos.
    changed += await pull();
    if (pushError) throw pushError;
    backoff = 0;
    const lastSync = new Date().toISOString();
    await idb.kvSet('lastSync', lastSync);
    setStatus({ state: failed.length ? 'error' : 'ok', lastSync, failed, error: failed.length ? `${failed.length} registro(s) rechazados por la hoja` : '' });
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

async function push() {
  const queue = await idb.getAll('cola');
  if (!queue.length) return { failed: [], changed: 0 };
  // Agrupa por registro: se manda una sola vez la versión actual.
  const byKey = new Map();
  for (const q of queue) {
    const k = `${q.entity}|${q.id}`;
    const prev = byKey.get(k);
    byKey.set(k, { entity: q.entity, id: q.id, seqs: [...(prev?.seqs || []), q.seq] });
  }
  const items = [...byKey.values()];
  const failed = [];
  let changed = 0;
  for (let i = 0; i < items.length; i += BATCH) {
    const chunk = items.slice(i, i + BATCH);
    const ops = [];
    const sent = [];
    for (const it of chunk) {
      let rec = getRaw(it.entity, it.id) || await idb.get(it.entity, it.id);
      if (!rec) { await idb.delMany('cola', it.seqs); continue; }
      try {
        rec = await uploadPhotosOf(it.entity, rec);
      } catch (e) {
        // Una foto que no sube no puede trabar al resto: queda en la cola y se reintenta.
        if (isAuthError(e)) throw e;
        failed.push({ entity: it.entity, id: it.id, error: `No se pudo subir la foto: ${e.message || e}` });
        continue;
      }
      ops.push({ entity: ENTITIES[it.entity].sheet, record: serialize(it.entity, rec) });
      sent.push(it);
    }
    if (!ops.length) continue;
    const res = await call('push', { ops }, { timeout: 90000 });
    for (let j = 0; j < sent.length; j++) {
      const r = res.results[j];
      const it = sent[j];
      const sinColumna = r?.ok && camposPerdidos(ops[j].record, r.record);
      if (sinColumna) {
        // Queda en la cola: se reintenta solo y llega a la hoja cuando se actualice el script.
        failed.push({ entity: it.entity, id: it.id, error: sinColumna });
      } else if (r?.ok) {
        await idb.delMany('cola', it.seqs);
        if (r.record) {
          const local = getRaw(it.entity, it.id);
          const remote = normalize(it.entity, r.record);
          // Si el servidor tenía algo más nuevo, gana el servidor.
          if (r.skipped || !local || remote.actualizado_en >= local.actualizado_en) {
            if (!(await hasNewerQueue(it))) {
              await applyRemote(it.entity, { ...local, ...remote });
              if (r.skipped) changed++;
            }
          }
        }
      } else {
        const error = r?.error || 'Error desconocido';
        failed.push({ entity: it.entity, id: it.id, error: /Entidad desconocida/.test(error) ? FALTA_SCRIPT : error });
      }
    }
  }
  return { failed, changed };
}

/**
 * Un Apps Script desactualizado descarta sin avisar las columnas que no conoce. Si pasara con un
 * dato cargado, el registro no se puede dar por sincronizado: el pull siguiente lo borraría.
 */
const CAMPOS_NUEVOS = ['maps_url', 'tipo', 'trabajo_id'];
const FALTA_SCRIPT = 'Falta actualizar el Apps Script. No descartes este cambio: se sube solo al actualizarlo.';
function camposPerdidos(sent, received) {
  const falta = received && CAMPOS_NUEVOS.some((f) => sent[f] && received[f] === undefined);
  return falta ? FALTA_SCRIPT : '';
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

async function pull() {
  const lastPull = await idb.kvGet('lastPull', '');
  const since = lastPull ? new Date(Date.parse(lastPull) - SOLAPE_MS).toISOString() : '';
  const res = await call('pull', { since }, { timeout: 90000 });
  const queue = await idb.getAll('cola');
  const pendingKeys = new Set(queue.map((q) => `${q.entity}|${q.id}`));
  let changed = 0;
  for (const [sheet, rows] of Object.entries(res.data || {})) {
    const entity = SHEET_TO_ENTITY[sheet];
    if (!entity) continue;
    for (const row of rows) {
      if (!row.id || pendingKeys.has(`${entity}|${row.id}`)) continue;
      const remote = normalize(entity, row);
      const local = getRaw(entity, row.id);
      // Lo que ya se había recibido vuelve a llegar por el margen: no se reescribe.
      if (since && local && local.actualizado_en === remote.actualizado_en && local.servidor_en === remote.servidor_en) continue;
      if (!local || String(remote.actualizado_en) >= String(local.actualizado_en)) {
        await applyRemote(entity, remote);
        changed++;
      }
    }
  }
  if (!since && await reconcile(res.data || {}, pendingKeys)) again = true;
  await idb.kvSet('lastPull', res.now);
  return changed;
}

/**
 * Después de bajar TODO: lo que este dispositivo tiene y en la hoja falta (o está más viejo)
 * vuelve a la cola. Recupera registros que se habían perdido en el camino.
 */
async function reconcile(data, pendingKeys) {
  let n = 0;
  for (const [sheet, rows] of Object.entries(data)) {
    const entity = SHEET_TO_ENTITY[sheet];
    if (!entity) continue;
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

/** Descarta de la cola los registros rechazados (para destrabar la sincronización). */
export async function discardFailed() {
  const queue = await idb.getAll('cola');
  const bad = new Set(status.failed.map((f) => `${f.entity}|${f.id}`));
  await idb.delMany('cola', queue.filter((q) => bad.has(`${q.entity}|${q.id}`)).map((q) => q.seq));
  setStatus({ failed: [], state: 'ok', error: '' });
  await refreshPending();
}

/** Baja todo desde cero y vuelve a subir lo que falte en la hoja. */
export async function fullResync() {
  if (running) await running; // la que está en curso volvería a guardar el cursor
  await idb.kvDel('lastPull');
  return syncNow();
}

export async function getQueue() { return idb.getAll('cola'); }

/** Sube cuando cambia cómo se interpretan los datos: obliga a bajar todo de nuevo una vez. */
const SYNC_VERSION = 4;

export async function initSync() {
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
  // Aunque no haya nada para subir, a la vista se buscan los cambios de otros dispositivos.
  setInterval(() => {
    if (!navigator.onLine || running || (document.visibilityState !== 'visible' && !status.pending)) return;
    syncNow({ quiet: !status.pending && status.state === 'ok' }).catch(() => {});
  }, CADA_MS);
  idb.kvGet('lastSync').then((t) => setStatus({ lastSync: t }));
  refreshPending();
  schedule(1200);
}
