/**
 * Ajustes de la app. Se guardan como un registro de la entidad `config` (id "app"),
 * así viajan a la tabla config de Supabase. La sesión NO va acá (ver api.js).
 */
import { get, save } from './store.js';

export const DEFAULTS = {
  negocio: {
    nombre: 'Pulcro Piletas',
    titular: '',
    telefono: '',
    email: '',
    zona: 'Zona norte de Córdoba',
    lema: 'Puntualidad, reporte digital por WhatsApp y presupuesto transparente.'
  },
  clima: { ciudad: 'Córdoba', lat: -31.42, lng: -64.18, umbral_lluvia: 60 },
  alertas: { dias_sin_visita: 8, proximos_dias: 7 },
  // Rangos objetivo por defecto (sección 6.7), editables.
  rangos: {
    ph: [7.2, 7.6],
    cloro: [1, 3],
    alcalinidad: [80, 120],
    estabilizante: [30, 50]
  },
  // Valores que dependen de la etiqueta de tus productos: vacíos hasta que los cargues.
  calc: { shock_ppm: '', espera_floculante_h: '', espera_shock_h: '', espera_alguicida_h: '' },
  // monto: costo que se propone al agendar una visita (se puede cambiar en cada turno).
  agenda: { duracion: 45, hora_inicio: 7, hora_fin: 21, repetir_semanas: 12, monto: 35000 },
  // Google Calendar: avisos (minutos antes de cada visita) y si las visitas hechas quedan en el calendario.
  gcal: { recordatorios: [60], mostrar_hechas: true }
};

function merge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

export function settings() {
  const rec = get('config', 'app');
  const cfg = merge(DEFAULTS, rec?.valor || {});
  // Los ajustes guardados antes del cambio de marca conservan un nombre viejo.
  if (cfg.negocio.nombre === 'phcontrol' || cfg.negocio.nombre === 'pilecontrol') cfg.negocio.nombre = DEFAULTS.negocio.nombre;
  return cfg;
}

export async function saveSettings(patch) {
  const next = merge(settings(), patch);
  await save('config', { id: 'app', valor: next });
  return next;
}
