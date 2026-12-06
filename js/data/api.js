/**
 * Sesión con Supabase Auth (email y contraseña).
 * La sesión queda guardada en el dispositivo y se renueva sola: la app abre y funciona sin conexión;
 * solo ingresar por primera vez requiere señal.
 */
import { getClient, storedSession, markManualSignOut, hasSupabaseConfig } from './supabase.js';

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
