/** Ubicación: GPS del teléfono, coordenadas de un enlace de Google Maps o el enlace mismo. */

export function currentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('Este dispositivo no permite obtener la ubicación.')); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: round(p.coords.latitude), lng: round(p.coords.longitude), acc: p.coords.accuracy }),
      (e) => reject(new Error(e.code === 1 ? 'Permiso de ubicación denegado. Activalo en Ajustes > Privacidad > Localización.' : 'No se pudo obtener la ubicación. Probá al aire libre.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  });
}

const MAX_URL = 500; // mismo límite que maps_url en apps-script/Code.gs
const round = (n) => Math.round(n * 1e6) / 1e6;
const valid = (lat, lng) => isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/** ¿Es un enlace de Google Maps? Incluye los cortos que comparte la app del teléfono. */
export function isMapsUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'maps.app.goo.gl') return u.pathname.length > 1;
  if (host === 'goo.gl') return u.pathname.startsWith('/maps/');
  if (/^maps\.google\.(com|com\.ar)$/.test(host)) return true;
  return /^google\.(com|com\.ar)$/.test(host) && /^\/maps(\/|$)/.test(u.pathname);
}

/** El primer enlace dentro del texto: al compartir desde el celular suele venir junto con el nombre del lugar. */
function findUrl(text) {
  const m = text.match(/https?:\/\/\S+/i) || text.match(/\b(?:maps\.app\.goo\.gl|goo\.gl\/maps)\/\S+/i);
  if (!m) return '';
  const url = m[0].replace(/[)\].,;]+$/, '');
  return /^https?:/i.test(url) ? url : `https://${url}`;
}

const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * Interpreta lo que se pega en el campo de Maps y devuelve:
 *  { lat, lng }  si el texto trae coordenadas:
 *    https://www.google.com/maps/place/.../@-31.36,-64.25,17z
 *    https://www.google.com/maps/...!3d-31.36!4d-64.25
 *    https://maps.google.com/?q=-31.36,-64.25   ·   "-31.36, -64.25"
 *  { url }       si es un enlace de Maps sin coordenadas (por ejemplo https://maps.app.goo.gl/…).
 *                El navegador no puede resolverlo, así que se guarda tal cual y "Ir" lo abre.
 */
export function parseMapsLink(text) {
  const raw = String(text || '').trim();
  const s = safeDecode(raw);
  const patterns = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|query|ll|destination|center)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      const lat = Number(m[1]); const lng = Number(m[2]);
      if (valid(lat, lng)) return { lat: round(lat), lng: round(lng) };
    }
  }
  const url = findUrl(raw);
  if (url && url.length <= MAX_URL && isMapsUrl(url)) return { url };
  throw new Error('No reconozco ese enlace. Pegá uno de Google Maps o las coordenadas.');
}
