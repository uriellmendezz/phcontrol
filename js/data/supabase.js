/**
 * Cliente de Supabase (una sola instancia). La librería es una copia local (js/vendor/supabase.js)
 * que se carga bajo demanda y queda en la caché del Service Worker.
 * La sesión se guarda en localStorage con la clave AUTH_KEY y se renueva sola.
 */
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config.js';
import { loadLib } from '../util/libs.js';
import { emit } from './store.js';

export const AUTH_KEY = 'phc-auth';
export const hasSupabaseConfig = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);

let client = null;
let manualSignOut = false;
export const markManualSignOut = () => { manualSignOut = true; };

export async function getClient() {
  if (client) return client;
  if (!hasSupabaseConfig()) throw new Error('Falta configurar Supabase (SUPABASE_URL y SUPABASE_ANON_KEY en js/config.js).');
  await loadLib('supabase');
  client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { storageKey: AUTH_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 10 } }
  });
  // Si Supabase cierra la sesión por su cuenta (se revocó o venció), se pide ingresar de nuevo.
  // No se hacen llamadas a Supabase dentro de este callback.
  client.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') {
      emit('signed-out', {});
      if (!manualSignOut) emit('auth-expired', {});
      manualSignOut = false;
    }
  });
  return client;
}

/** ¿Este dispositivo tiene una sesión guardada? Se lee del almacenamiento, sirve sin conexión. */
export function storedSession() {
  try {
    const s = JSON.parse(localStorage.getItem(AUTH_KEY) || 'null');
    return s?.refresh_token ? s : null;
  } catch { return null; }
}
