#!/usr/bin/env node
/**
 * Usuarios de la app (Supabase Auth). Se corre en tu PC: usa SUPABASE_URL y SUPABASE_SERVICE_KEY del .env.
 * El "nombre" es el que la app muestra en "Agendado por …", en Actividad y en el saludo de Inicio
 * (se guarda en user_metadata.nombre).
 *
 * Uso:
 *   node scripts/usuario.mjs listar
 *   node scripts/usuario.mjs crear <email> <nombre> [contraseña]   (sin contraseña, se genera una al azar)
 *   node scripts/usuario.mjs nombre <email> <nombre>               (cambia el nombre de un usuario que ya existe)
 *   node scripts/usuario.mjs clave <email> [contraseña]            (cambia la contraseña; sin dar una, se genera)
 *
 * Después de cambiar un nombre, en la app se ve al renovarse la sesión (en menos de una hora) o al volver a ingresar.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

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
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY']) {
  if (!env[k]) { console.error(`Falta ${k} en el .env de la raíz del proyecto.`); process.exit(1); }
}
const SB = env.SUPABASE_URL.replace(/\/+$/, '');
const H = { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`, 'Content-Type': 'application/json' };

async function admin(method, p, body) {
  const r = await fetch(`${SB}/auth/v1/admin${p}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.msg || out.message || out.error_description || `Supabase respondió ${r.status}`);
  return out;
}

async function usuarios() {
  const out = await admin('GET', '/users?per_page=1000');
  return out.users || [];
}
async function buscar(email) {
  const u = (await usuarios()).find((x) => String(x.email).toLowerCase() === email.toLowerCase());
  if (!u) throw new Error(`No hay ningún usuario con el email ${email}.`);
  return u;
}
// Sin caracteres que se confundan (0/O, 1/l/I) para poder dictarla.
function claveAlAzar() {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.randomBytes(14), (b) => abc[b % abc.length]).join('');
}

const [cmd, email, ...resto] = process.argv.slice(2);
try {
  if (cmd === 'listar') {
    for (const u of await usuarios()) console.log(`${u.email}  ·  nombre: ${u.user_metadata?.nombre || '(sin nombre)'}  ·  último ingreso: ${u.last_sign_in_at || 'nunca'}`);
  } else if (cmd === 'crear' && email && resto[0]) {
    const [nombre, dada] = resto;
    const password = dada || claveAlAzar();
    await admin('POST', '/users', { email, password, email_confirm: true, user_metadata: { nombre } });
    console.log(`Listo: se creó el usuario ${email} (${nombre}).`);
    if (!dada) console.log(`Contraseña: ${password}\nPasásela por un medio seguro; no queda guardada en ningún otro lado.`);
  } else if (cmd === 'nombre' && email && resto[0]) {
    const u = await buscar(email);
    await admin('PUT', `/users/${u.id}`, { user_metadata: { ...(u.user_metadata || {}), nombre: resto.join(' ') } });
    console.log(`Listo: ${email} ahora se muestra como "${resto.join(' ')}".`);
  } else if (cmd === 'clave' && email) {
    const u = await buscar(email);
    const password = resto[0] || claveAlAzar();
    await admin('PUT', `/users/${u.id}`, { password });
    console.log(`Listo: se cambió la contraseña de ${email}.${resto[0] ? '' : `\nContraseña nueva: ${password}`}`);
  } else {
    console.log('Uso:\n  node scripts/usuario.mjs listar\n  node scripts/usuario.mjs crear <email> <nombre> [contraseña]\n  node scripts/usuario.mjs nombre <email> <nombre>\n  node scripts/usuario.mjs clave <email> [contraseña]');
    process.exit(cmd ? 1 : 0);
  }
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}
