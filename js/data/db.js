/** Envoltorio mínimo de IndexedDB con promesas. */
import { ENTITIES } from './schema.js';

// Nombre histórico: no cambiarlo, o la app dejaría de encontrar los datos ya guardados en el teléfono.
const DB_NAME = 'phcontrol';
let dbPromise;

const STORES = [
  ...Object.keys(ENTITIES).map((name) => [name, { keyPath: 'id' }]),
  ['cola', { keyPath: 'seq', autoIncrement: true }],
  ['fotos', { keyPath: 'id' }],
  ['kv', { keyPath: 'k' }]
];

/** Abre la versión indicada (o la que ya exista) y crea los almacenes que falten si hay actualización. */
function openVersion(version) {
  return new Promise((resolve, reject) => {
    const req = version ? indexedDB.open(DB_NAME, version) : indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, options] of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, options);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('La base local está bloqueada por otra pestaña abierta.'));
  });
}

/**
 * La versión de la base no se fija a mano: si el esquema tiene un almacén que todavía no existe,
 * se sube una versión para crearlo. Así tampoco falla el código que encuentra una base más nueva.
 */
async function openComplete() {
  let db = await openVersion();
  if (STORES.some(([name]) => !db.objectStoreNames.contains(name))) {
    const next = db.version + 1;
    db.close();
    db = await openVersion(next);
  }
  // Otra pestaña actualizó la base: se cierra y la próxima operación la vuelve a abrir.
  db.onversionchange = () => { db.close(); dbPromise = null; };
  return db;
}

export function openDB() {
  dbPromise ||= openComplete();
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(stores, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; }, reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transacción abortada'));
  });
}

export const idb = {
  get: (store, key) => tx([store], 'readonly', (t) => wrap(t.objectStore(store).get(key))),
  getAll: (store) => tx([store], 'readonly', (t) => wrap(t.objectStore(store).getAll())),
  put: (store, value) => tx([store], 'readwrite', (t) => wrap(t.objectStore(store).put(value))),
  putMany: (store, values) => tx([store], 'readwrite', (t) => { const s = t.objectStore(store); values.forEach((v) => s.put(v)); }),
  del: (store, key) => tx([store], 'readwrite', (t) => wrap(t.objectStore(store).delete(key))),
  delMany: (store, keys) => tx([store], 'readwrite', (t) => { const s = t.objectStore(store); keys.forEach((k) => s.delete(k)); }),
  clear: (store) => tx([store], 'readwrite', (t) => wrap(t.objectStore(store).clear())),
  count: (store) => tx([store], 'readonly', (t) => wrap(t.objectStore(store).count())),
  /** Escribe un registro y su entrada de cola en UNA transacción: nunca queda uno sin el otro. */
  putWithQueue: (store, value, queueEntry) => tx([store, 'cola'], 'readwrite', (t) => {
    t.objectStore(store).put(value);
    t.objectStore('cola').add(queueEntry);
  }),
  kvGet: async (k, def = null) => { const r = await idb.get('kv', k); return r ? r.v : def; },
  kvSet: (k, v) => idb.put('kv', { k, v }),
  kvDel: (k) => idb.del('kv', k)
};

/** Pide almacenamiento persistente (en iOS reduce el riesgo de que se borre). */
export async function requestPersistence() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch { /* opcional */ }
}
