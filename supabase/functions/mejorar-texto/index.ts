/**
 * mejorar-texto · Mejora la redacción de las observaciones de una visita con Groq (plan gratis).
 *
 * Recibe { texto, tipo? } y devuelve { ok, texto }: mismo contenido, mejor redactado, sin errores de
 * ortografía y con un máximo de MAX caracteres. No inventa datos.
 *
 * Secretos (Supabase → Edge Functions → Secrets):
 *   GROQ_API_KEY   (https://console.groq.com/keys)
 *   GROQ_MODEL     (opcional; un modelo de Groq para probar primero)
 * Se publica SIN verificación de JWT (--no-verify-jwt): la función exige una sesión válida de la app.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

const MAX = 400;
const MAX_ENTRADA = 3000;
const env = (k: string) => Deno.env.get(k) || '';
// Modelos gratis de Groq (diciembre 2026), con los parámetros para que respondan sin "razonar" en voz alta.
// Si uno no está disponible o se agotó su límite gratis, se prueba con el siguiente.
const PARAMS: Record<string, Record<string, unknown>> = {
  'qwen/qwen3.8-27b': { reasoning_effort: 'none' },
  'openai/gpt-oss-120b': { reasoning_effort: 'low', include_reasoning: false },
  'openai/gpt-oss-20b': { reasoning_effort: 'low', include_reasoning: false }
};
const MODELOS = [...new Set([env('GROQ_MODEL'), ...Object.keys(PARAMS)].filter(Boolean))];

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

const SISTEMA = `Sos el asistente de una empresa de mantenimiento de piletas de Córdoba, Argentina.
Te pasan las observaciones que el técnico anotó rápido durante una visita; van en el reporte que recibe el cliente.
Reescribilas así:
- Español rioplatense, tono profesional, cordial y claro (voseo si hace falta dirigirse al cliente).
- Corregí ortografía, acentos, puntuación y mayúsculas.
- Mantené TODOS los datos (medidas, productos, cantidades, equipos, recomendaciones). No agregues información, diagnósticos ni promesas que no estén en el texto.
- Máximo ${MAX} caracteres en total, espacios incluidos. Si el original es largo, resumí sin perder lo importante.
- Respondé SOLO con el texto final: sin comillas, sin títulos ni encabezados (nada de "Observaciones:" ni "Tipo de visita:"), sin explicaciones, sin emojis.`;

/** Si el modelo se pasa del máximo, corta en el último fin de oración (o palabra) que entre. */
function recortar(t: string) {
  if (t.length <= MAX) return t;
  const corte = t.slice(0, MAX);
  const fin = Math.max(corte.lastIndexOf('. '), corte.lastIndexOf('.\n'), corte.endsWith('.') ? MAX - 1 : -1);
  if (fin > MAX * 0.6) return corte.slice(0, fin + 1).trim();
  return corte.slice(0, corte.lastIndexOf(' ')).replace(/[,;:\s]+$/, '').trim() + '…';
}

const limpiar = (t: string) => t
  .replace(/<think>[\s\S]*?<\/think>/g, '') // por si algún modelo devuelve su razonamiento
  .trim()
  .replace(/^(observaciones|tipo de visita)[^:\n]*:\s*/i, '')
  .replace(/^["'«“]+|["'»”]+$/g, '').replace(/\n{3,}/g, '\n\n').trim();

async function groq(modelo: string, mensajes: { role: string; content: string }[]) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('GROQ_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelo, messages: mensajes, temperature: 0.3, max_completion_tokens: 1500, ...(PARAMS[modelo] || {}) })
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d.error?.message || `Groq respondió ${r.status}`) as Error & { status: number };
    e.status = r.status;
    throw e;
  }
  return limpiar(d.choices?.[0]?.message?.content || '');
}

async function mejorar(texto: string, tipo: string) {
  const mensajes = [
    { role: 'system', content: `${SISTEMA}${tipo ? `\nContexto (no lo copies en la respuesta): la visita fue de ${tipo.toLowerCase()}.` : ''}` },
    { role: 'user', content: texto }
  ];
  let ultimo: Error | null = null;
  for (const modelo of MODELOS) {
    try {
      let out = await groq(modelo, mensajes);
      if (out.length > MAX) { // una segunda vuelta para que lo resuma él antes de cortar
        out = await groq(modelo, [...mensajes, { role: 'assistant', content: out }, { role: 'user', content: `Tiene ${out.length} caracteres. Acortalo a menos de ${MAX} sin perder datos. Solo el texto.` }]);
      }
      if (out) return recortar(out);
    } catch (e) {
      ultimo = e as Error;
      const st = (e as { status?: number }).status;
      // 429: límite gratis agotado; 404/400 de modelo: ya no existe. En esos casos se prueba el siguiente.
      if (!(st === 429 || st === 404 || (st === 400 && /model/i.test(ultimo.message)) || (st && st >= 500))) break;
    }
  }
  const st = (ultimo as { status?: number } | null)?.status;
  throw new Error(st === 429 ? 'Se alcanzó el límite gratis de Groq por ahora. Probá en unos minutos.'
    : st === 401 ? 'La clave de Groq no es válida (GROQ_API_KEY).'
    : `No se pudo mejorar el texto: ${ultimo?.message || 'respuesta vacía'}`);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, error: 'Usá POST.' }, 405);

  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data } = jwt ? await admin.auth.getUser(jwt) : { data: null };
  if (!data?.user) return json({ ok: false, error: 'Ingresá con tu usuario para usar esta función.' }, 401);
  if (!env('GROQ_API_KEY')) return json({ ok: false, error: 'Falta configurar GROQ_API_KEY en Supabase.' });

  const body = await req.json().catch(() => ({}));
  const texto = String(body.texto || '').trim();
  if (!texto) return json({ ok: false, error: 'Escribí algo primero.' });
  if (texto.length > MAX_ENTRADA) return json({ ok: false, error: `El texto es muy largo (máximo ${MAX_ENTRADA} caracteres).` });

  try {
    return json({ ok: true, texto: await mejorar(texto, String(body.tipo || '').slice(0, 60)) });
  } catch (e) {
    return json({ ok: false, error: (e as Error).message });
  }
});
