#!/usr/bin/env node
/**
 * Conecta tu cuenta de Google con la agenda de Pulcro Piletas. Se corre UNA vez en tu PC.
 *
 * Qué hace:
 *   1) Abre el navegador para que le des permiso a tu app de Google Cloud (solo puede manejar
 *      calendarios que ella misma cree: no ve ni toca tus otros calendarios).
 *   2) Crea el calendario "Pulcro Piletas" en tu cuenta (o usa el de GCAL_CALENDAR_ID si ya existe).
 *   3) Guarda en el .env GOOGLE_REFRESH_TOKEN, GCAL_CALENDAR_ID y GCAL_WEBHOOK_SECRET, y te muestra
 *      el comando para cargarlos como secretos de Supabase y el SQL del Vault.
 *
 * Requisitos: en el .env de la raíz (que NO se sube al repo):
 *   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
 *   GOOGLE_CLIENT_SECRET=...
 * (Google Cloud → APIs y servicios → Credenciales → ID de cliente OAuth de tipo "App de escritorio".)
 *
 * Uso:   node scripts/google-calendar-token.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SUPABASE_URL } from '../js/config.js';

const SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
const NOMBRE_CALENDARIO = 'Pulcro Piletas';
const TZ = 'America/Argentina/Cordoba';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');

function loadEnv() {
  const env = { ...process.env };
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return env;
}

/** Escribe o reemplaza claves en el .env sin tocar las demás líneas. */
function saveEnv(values) {
  let lines = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8').split(/\r?\n/) : [];
  for (const [k, v] of Object.entries(values)) {
    const i = lines.findIndex((l) => l.match(/^\s*([A-Z0-9_]+)\s*=/)?.[1] === k);
    if (i >= 0) lines[i] = `${k}=${v}`;
    else lines.push(`${k}=${v}`);
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  fs.writeFileSync(envFile, lines.join('\n') + '\n');
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref(); } catch { /* se muestra el enlace igual */ }
}

/** Levanta un servidor local, abre el consentimiento y espera el código que devuelve Google. */
function pedirCodigo(clientId) {
  return new Promise((resolve, reject) => {
    const state = crypto.randomBytes(16).toString('hex');
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/') { res.writeHead(404).end(); return; }
      const fin = (ok, msg) => {
        res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<p style="font:16px system-ui;padding:24px">${msg}</p>`);
        server.close();
      };
      if (u.searchParams.get('state') !== state) { fin(false, 'Respuesta inesperada. Volvé a correr el script.'); reject(new Error('state no coincide')); return; }
      if (u.searchParams.get('error')) { fin(false, 'No se dio el permiso.'); reject(new Error(u.searchParams.get('error'))); return; }
      fin(true, 'Listo, ya podés cerrar esta pestaña y volver a la terminal.');
      resolve({ code: u.searchParams.get('code'), redirectUri });
    });
    let redirectUri = '';
    server.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${server.address().port}`;
      const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      auth.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE,
        access_type: 'offline', prompt: 'consent', state
      }).toString();
      console.log('\nAbrí este enlace si el navegador no se abre solo:\n');
      console.log(auth.toString(), '\n');
      openBrowser(auth.toString());
    });
    setTimeout(() => { server.close(); reject(new Error('Pasaron 5 minutos sin respuesta.')); }, 5 * 60_000).unref();
  });
}

async function main() {
  const env = loadEnv();
  for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
    if (!env[k]) { console.error(`Falta ${k} en el .env de la raíz del proyecto (ver README, sección 2.9).`); process.exit(1); }
  }

  const { code, redirectUri } = await pedirCodigo(env.GOOGLE_CLIENT_ID);
  const tr = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: 'authorization_code' })
  });
  const tok = await tr.json();
  if (!tr.ok) throw new Error(`Google no entregó el token: ${tok.error_description || tok.error}`);
  if (!tok.refresh_token) throw new Error('Google no devolvió refresh_token. Quitá el acceso en https://myaccount.google.com/permissions y volvé a correr el script.');
  const auth = { Authorization: `Bearer ${tok.access_token}` };

  // Calendario: se reutiliza si ya existe y se puede usar; si no, se crea.
  let calendarId = env.GCAL_CALENDAR_ID || '';
  if (calendarId) {
    const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}`, { headers: auth });
    if (!r.ok) { console.log(`El calendario ${calendarId} no está disponible (${r.status}); se crea uno nuevo.`); calendarId = ''; }
  }
  if (!calendarId) {
    const r = await fetch('https://www.googleapis.com/calendar/v3/calendars', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: NOMBRE_CALENDARIO, description: 'Visitas agendadas en la app Pulcro Piletas. Se actualiza solo: los cambios se hacen en la app.', timeZone: TZ })
    });
    const cal = await r.json();
    if (!r.ok) throw new Error(`No se pudo crear el calendario: ${cal.error?.message || r.status}`);
    calendarId = cal.id;
    console.log(`Calendario "${NOMBRE_CALENDARIO}" creado.`);
  }

  const secret = env.GCAL_WEBHOOK_SECRET || crypto.randomBytes(24).toString('base64url');
  saveEnv({ GOOGLE_REFRESH_TOKEN: tok.refresh_token, GCAL_CALENDAR_ID: calendarId, GCAL_WEBHOOK_SECRET: secret });

  // Solo lo que necesita la función, en un archivo aparte (también ignorado por git) para subirlo de una vez.
  const fnSecrets = {
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REFRESH_TOKEN: tok.refresh_token, GCAL_CALENDAR_ID: calendarId, GCAL_WEBHOOK_SECRET: secret,
    ...(env.APP_URL ? { APP_URL: env.APP_URL } : {})
  };
  fs.writeFileSync(path.join(root, '.env.gcal'), Object.entries(fnSecrets).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');

  const ref = (SUPABASE_URL.match(/^https:\/\/([^.]+)\.supabase\.co/) || [])[1] || 'TU-PROYECTO';
  console.log('\nListo. Se guardó en el .env y en .env.gcal (los dos quedan fuera del repo).\n');
  console.log('1) Cargá los secretos de la función en Supabase (o pegalos a mano en Edge Functions → Secrets):\n');
  console.log(`   npx supabase secrets set --project-ref ${ref} --env-file .env.gcal\n`);
  console.log('2) En Supabase → SQL Editor, una sola vez:\n');
  console.log(`   select vault.create_secret('https://${ref}.supabase.co/functions/v1/gcal-sync', 'gcal_url');`);
  console.log(`   select vault.create_secret('${secret}', 'gcal_secret');\n`);
  console.log('   y después pegá y corré supabase/gcal.sql.\n');
}

main().catch((e) => { console.error(`\nError: ${e.message}`); process.exit(1); });
