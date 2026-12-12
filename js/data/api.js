/**
 * Sesión con Supabase Auth (email y contraseña).
 * La sesión queda guardada en el dispositivo y se renueva sola: la app abre y funciona sin conexión;
 * solo ingresar por primera vez requiere señal.
 */
import { getClient, storedSession, markManualSignOut, hasSupabaseConfig } from './supabase.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config.js';

export class ApiError extends Error {}

/** Supabase rechazó la sesión: hay que volver a ingresar. */
export const isAuthError = (e) => /Sesión vencida|JWT|refresh token|invalid claim|not authenticated/i.test(e?.message || '') || e?.status === 401;

/** Quién está conectado (para mostrar en Ajustes). */
export const getConnection = () => ({ usuario: storedSession()?.user?.email || '' });
export const isConfigured = () => hasSupabaseConfig() && !!storedSession();
/** Se mantiene por compatibilidad con el arranque: la sesión se lee del almacenamiento. */
export async function loadConnection() { return getConnection(); }

export async function login(email, password) {
  const sb = await getClient();
  const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error) {
    if (/invalid login credentials/i.test(error.message)) throw new ApiError('Email o contraseña incorrectos.');
    if (/fetch|network/i.test(error.message)) throw new ApiError('No se pudo conectar con Supabase. Revisá la señal.');
    throw new ApiError(error.message);
  }
  return data;
}

/** Cierra la sesión (si no hay señal, igual se borra de este dispositivo). */
export async function logout() {
  markManualSignOut();
  const sb = await getClient();
  await sb.auth.signOut({ scope: 'local' });
}

/** Llama a una Edge Function de Supabase con la sesión del usuario. Devuelve el JSON de la respuesta. */
async function callFunction(name, body) {
  const sb = await getClient();
  const { data } = await sb.auth.getSession();
  if (!data?.session) throw new ApiError('Ingresá con tu usuario para usar esta función.');
  let r;
  try {
    r = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${data.session.access_token}` },
      body: JSON.stringify(body)
    });
  } catch { throw new ApiError('No se pudo conectar. Revisá la señal.'); }
  if (r.status === 404) throw new ApiError(`La función ${name} no está publicada en Supabase.`);
  const out = await r.json().catch(() => ({}));
  if (!r.ok && !out.error) throw new ApiError(`La función respondió ${r.status}.`);
  return out;
}

/**
 * Pide a la Edge Function gcal-sync que pase la agenda a Google Calendar.
 * `forzar` vuelve a mandar todos los eventos aunque no hayan cambiado (sirve si se borró alguno a mano en Google).
 * Devuelve el resumen de la función: { ok, creados, actualizados, borrados, sin_cambios, parcial, errores, error }.
 */
export const syncGoogleCalendar = ({ forzar = false } = {}) => callFunction('gcal-sync', { todo: true, forzar });

/**
 * Mejora la redacción de un texto con IA (Edge Function mejorar-texto, Groq): corrige ortografía y
 * lo deja en 400 caracteres como máximo. Devuelve el texto nuevo.
 */
export async function mejorarTexto(texto, tipo = '') {
  const out = await callFunction('mejorar-texto', { texto, tipo });
  if (!out.ok || !out.texto) throw new ApiError(out.error || 'No se pudo mejorar el texto.');
  return out.texto;
}
