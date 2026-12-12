#!/usr/bin/env node
/**
 * Migra los datos de Google Sheets (vía el Apps Script actual) a Supabase.
 * Se corre UNA vez en tu PC, antes de publicar la app nueva. Es seguro repetirlo:
 * el trigger de la base ignora lo que ya está igual o más nuevo.
 *
 * Qué hace:
 *   1) Ingresa al Apps Script con USUARIO y PASSWORD de tu .env y baja todas las filas.
 *   2) Las sube a Supabase (upsert), conservando id, creado_en, actualizado_en y eliminado.
 *   3) Baja cada foto de Drive (por el Apps Script) y la sube al bucket "fotos" con el mismo nombre
 *      que ya tiene guardado el registro, así los registros no hace falta tocarlos.
 *   4) Compara cantidades (hoja vs. Supabase) y avisa de lo que falte.
 *
 * Requisitos: Node 22.12 o más nuevo. En el .env de la raíz (que NO se sube al repo), además de
 * USUARIO y PASSWORD:
 *   SUPABASE_URL=https://xxxx.supabase.co
 *   SUPABASE_SERVICE_KEY=...   (Project Settings → API → service_role. Es secreta: nunca en el código)
 *
 * Uso:   node scripts/migrar-desde-sheets.mjs            (migra datos y fotos)
 *        node scripts/migrar-desde-sheets.mjs --sin-fotos
 *        node scripts/migrar-desde-sheets.mjs --solo-contar   (no escribe nada: compara cantidades)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENTITIES, SHEET_TO_ENTITY, normalize, toRow } from '../js/data/schema.js';

// La URL del Web App del Apps Script de siempre (no es secreta: sin usuario y contraseña no devuelve datos).
const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbxnpYCD7w_1gLhDp_EdZUnUHw9M8FG9d0QFQ0FtYZv9CWRrx_PxcBvI0NHFcQbAO3RlVQ/exec';
const PHOTO_FIELDS = { visitas: ['foto_antes', 'foto_despues'], piletas: ['foto'], clientes: ['enchufe_foto'] };
const BATCH = 200;

const args = new Set(process.argv.slice(2));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv() {
  const env = { ...process.env };
  const file = path.join(root, '.env');
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return env;
}
const env = loadEnv();
for (const k of ['USUARIO', 'PASSWORD', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY']) {
  if (!env[k]) { console.error(`Falta ${k} en el .env de la raíz del proyecto.`); process.exit(1); }
}
const SB = env.SUPABASE_URL.replace(/\/+$/, '');
const KEY = env.SUPABASE_SERVICE_KEY;

async function apps(action, payload = {}, token = '') {
  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token, action, ...payload }),
    redirect: 'follow'
  });
  const data = JSON.parse(await res.text());
  if (!data.ok) throw new Error(`Apps Script (${action}): ${data.error}`);
  return data;
}

async function sbFetch(url, init = {}) {
  return fetch(`${SB}${url}`, { ...init, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, ...(init.headers || {}) } });
}

async function contar(table) {
  const res = await sbFetch(`/rest/v1/${table}?select=id`, { method: 'HEAD', headers: { Prefer: 'count=exact', Range: '0-0' } });
  if (!res.ok) throw new Error(`No se pudo contar ${table}: HTTP ${res.status}. ¿Ejecutaste supabase/schema.sql?`);
  return Number((res.headers.get('content-range') || '').split('/')[1]);
}

async function upsert(table, rows) {
  const res = await sbFetch(`/rest/v1/${table}?on_conflict=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(rows)
  });
  if (!res.ok) throw new Error(`${table}: HTTP ${res.status} ${await res.text()}`);
}

/** Si el lote falla, se prueba de a una fila para saber cuál es la que la base rechaza. */
async function upsertConDiagnostico(table, rows, rechazadas) {
  try { await upsert(table, rows); return; } catch (e) {
    if (rows.length === 1) { rechazadas.push({ table, id: rows[0].id, error: e.message }); return; }
  }
  for (const r of rows) await upsertConDiagnostico(table, [r], rechazadas);
}

console.log('Ingresando al Apps Script…');
const { token } = await apps('login', { usuario: env.USUARIO, password: env.PASSWORD, dispositivo: 'migracion a Supabase' });
console.log('Bajando todas las hojas…');
const { data } = await apps('pull', { since: '' }, token);

const porEntidad = {};
for (const [sheet, rows] of Object.entries(data)) {
  const entity = SHEET_TO_ENTITY[sheet];
  if (!entity) { console.log(`  (hoja ignorada: ${sheet})`); continue; }
  porEntidad[entity] = rows.filter((r) => r.id).map((r) => normalize(entity, r));
}

/**
 * Coordenadas a las que Sheets les sacó el punto decimal (-31.366915 quedó -31366915).
 * Solo se tocan las que están fuera de rango, y se les vuelve a poner el punto después de
 * los dos primeros dígitos (así son las de Argentina: -31.x, -64.x). Se avisa de cada una.
 */
const reparadas = [];
for (const c of porEntidad.clientes || []) {
  for (const [campo, max] of [['lat', 90], ['lng', 180]]) {
    const v = c[campo];
    if (v === '' || Math.abs(v) <= max) continue;
    const digitos = String(Math.trunc(Math.abs(v))).length;
    const arreglado = v / 10 ** (digitos - 2);
    if (Math.abs(arreglado) <= max) {
      reparadas.push(`${c.nombre} ${c.apellido} (${c.id}): ${campo} ${v} → ${arreglado}`);
      c[campo] = arreglado;
    }
  }
}
if (reparadas.length) {
  console.log('Coordenadas reparadas (les faltaba el punto decimal), revisalas en el mapa:');
  reparadas.forEach((r) => console.log(`  - ${r}`));
}

const rechazadas = [];
if (!args.has('--solo-contar')) {
  for (const [entity, recs] of Object.entries(porEntidad)) {
    const rows = recs.map((r) => toRow(entity, r));
    for (let i = 0; i < rows.length; i += BATCH) await upsertConDiagnostico(entity, rows.slice(i, i + BATCH), rechazadas);
    console.log(`  ${entity}: ${rows.length} fila(s) enviadas`);
  }
}

// Fotos
const fotos = { ok: 0, faltan: [], saltadas: 0 };
if (!args.has('--sin-fotos') && !args.has('--solo-contar')) {
  const refs = new Set();
  for (const [entity, fields] of Object.entries(PHOTO_FIELDS)) {
    for (const r of porEntidad[entity] || []) for (const f of fields) if (r[f] && !String(r[f]).startsWith('loc:')) refs.add(r[f]);
  }
  console.log(`Migrando ${refs.size} foto(s)…`);
  let n = 0;
  for (const fileId of refs) {
    n++;
    try {
      const head = await sbFetch(`/storage/v1/object/info/fotos/${encodeURIComponent(fileId)}`);
      if (head.ok) { fotos.saltadas++; continue; } // ya está subida
      const p = await apps('getPhoto', { fileId }, token);
      const up = await sbFetch(`/storage/v1/object/fotos/${encodeURIComponent(fileId)}`, {
        method: 'POST',
        headers: { 'Content-Type': p.mime || 'image/jpeg', 'x-upsert': 'true' },
        body: Buffer.from(p.data, 'base64')
      });
      if (!up.ok) throw new Error(`HTTP ${up.status} ${await up.text()}`);
      fotos.ok++;
    } catch (e) { fotos.faltan.push(`${fileId}: ${e.message}`); }
    if (n % 10 === 0) console.log(`  ${n}/${refs.size}`);
  }
}

// Informe
console.log('\nComparación de cantidades (hoja → Supabase):');
let distinto = false;
for (const entity of Object.keys(ENTITIES)) {
  const hoja = (porEntidad[entity] || []).length;
  const base = await contar(entity);
  // Solo es un problema si falta algo en Supabase. Que haya de más es normal: son registros
  // creados desde la app (por ejemplo en un teléfono) que nunca llegaron a la hoja.
  const marca = base < hoja ? 'FALTAN' : base > hoja ? `OK (+${base - hoja} creados desde la app)` : 'OK';
  if (base < hoja) distinto = true;
  console.log(`  ${entity.padEnd(9)} ${String(hoja).padStart(5)} → ${String(base).padStart(5)}  ${marca}`);
}
if (!args.has('--sin-fotos') && !args.has('--solo-contar')) {
  console.log(`\nFotos: ${fotos.ok} subidas, ${fotos.saltadas} ya estaban, ${fotos.faltan.length} con problemas.`);
  fotos.faltan.forEach((f) => console.log(`  - ${f}`));
}
if (rechazadas.length) {
  console.log(`\n${rechazadas.length} fila(s) rechazadas por la base de datos:`);
  rechazadas.forEach((r) => console.log(`  - ${r.table} ${r.id}: ${r.error}`));
}
try { await apps('logout', {}, token); } catch { /* da igual */ }
console.log(distinto || rechazadas.length || fotos.faltan.length ? '\nTerminó CON diferencias: revisá lo de arriba.' : '\nListo: todo coincide.');
process.exit(distinto || rechazadas.length ? 2 : 0);
