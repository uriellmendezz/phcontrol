/**
 * Tipos de trabajo.
 *
 * Mantenimiento, inspección y aplicación de químicos se cobran por visita.
 * El vaciado y la recuperación de agua verde son "trabajos": se cobran completos, con un solo precio
 * por todas las visitas que lleven. Cada uno es un registro de la tabla trabajos (tipo, precio, cobro y
 * estado) al que se vinculan, con `trabajo_id`, los turnos agendados y las visitas registradas.
 * Dentro de un trabajo las visitas se numeran en orden: "Visita 2 de 5".
 */
import { all, get, getRaw, save, remove, byDateAsc, byDateDesc } from '../data/store.js';
import { today, fdate, money } from '../util/format.js';

/** La clave vacía es Mantenimiento: así los registros anteriores no necesitan cambios. */
export const TIPOS = {
  '': { label: 'Mantenimiento', reporte: 'mantenimiento' },
  vaciado: { label: 'Vaciado', reporte: 'vaciado', duracion: 180, trabajo: true, parte: 'Día', para: 'el vaciado' },
  agua_verde: { label: 'Recuperación de agua verde', corto: 'Agua verde', reporte: 'recuperación de agua verde', duracion: 60, trabajo: true, parte: 'Visita', para: 'la recuperación del agua' },
  inspeccion: { label: 'Inspección', reporte: 'inspección', duracion: 20 },
  quimicos: { label: 'Aplicación de químicos', corto: 'Químicos', reporte: 'aplicación de químicos', duracion: 20 }
};

export const tipoInfo = (tipo) => TIPOS[tipo] || TIPOS[''];
export const tipoCorto = (tipo) => tipoInfo(tipo).corto || tipoInfo(tipo).label;
export const esVaciado = (r) => r?.tipo === 'vaciado';
/** Trabajos que se cobran completos y se siguen en varias visitas (vaciado, agua verde). */
export const esTrabajo = (tipo) => !!TIPOS[tipo]?.trabajo;
/** Tipo de un registro de trabajo: los anteriores a esta versión no lo tienen y eran vaciados. */
export const tipoDeTrabajo = (t) => (esTrabajo(t?.tipo) ? t.tipo : 'vaciado');
/** Cómo se llama cada parte del trabajo: "Día" (vaciado) o "Visita". */
export const parteDe = (tipo) => tipoInfo(tipo).parte || 'Visita';

export const trabajosDe = (clienteId) => all('trabajos').filter((t) => t.cliente_id === clienteId).sort(byDateDesc);

/** Se debe cuando el trabajo ya terminó y todavía no lo pagaron. */
/** Deuda: todo trabajo con precio que no se cobró, terminado o todavía en curso (ver también saldoCliente). */
export const porCobrar = (t) => t.estado_pago !== 'pagado' && Number(t.monto) > 0;

export function estadoTrabajo(t) {
  if (t.estado_pago === 'pagado') return { label: t.estado === 'terminado' ? 'Cobrado' : 'En curso · cobrado', badge: 'ok' };
  if (t.estado === 'terminado') return { label: 'Por cobrar', badge: 'danger' };
  if (Number(t.monto) > 0) return { label: 'En curso · por cobrar', badge: 'warn' };
  return { label: 'En curso', badge: 'info' };
}

export const resumenTrabajo = (t) => `${tipoInfo(tipoDeTrabajo(t)).label} del ${fdate(t.fecha)}${t.monto !== '' ? ` · ${money(t.monto)}` : ''}`;

/** Turnos y visitas de un trabajo, en orden. Un turno ya registrado se muestra solo como visita. */
export function diasDeTrabajo(id) {
  const visitas = all('visitas').filter((v) => v.trabajo_id === id);
  const registradas = new Set(visitas.map((v) => v.id));
  const turnos = all('agenda').filter((a) => a.trabajo_id === id && a.estado !== 'cancelada' && !registradas.has(a.visita_id));
  return [...visitas.map((v) => ({ kind: 'visita', ...v })), ...turnos.map((a) => ({ kind: 'agenda', ...a }))].sort(byDateAsc);
}

/**
 * Posición de una visita (o de un turno) dentro de su trabajo: { n, total }, o null si no está.
 * Un turno ya registrado cuenta con el lugar de su visita. `ref` = { kind: 'visita' | 'agenda', id, visita_id? }.
 */
export function posicionEnTrabajo(trabajoId, ref) {
  const dias = diasDeTrabajo(trabajoId);
  let i = dias.findIndex((d) => d.kind === ref.kind && d.id === ref.id);
  if (i < 0 && ref.kind === 'agenda' && ref.visita_id) i = dias.findIndex((d) => d.kind === 'visita' && d.id === ref.visita_id);
  return i < 0 ? null : { n: i + 1, total: dias.length };
}

/** "Visita 2 de 5" (o "Día 2 de 5" en un vaciado). Vacío si no pertenece a un trabajo. */
export function etiquetaVisita(trabajoId, ref) {
  const t = trabajoId ? get('trabajos', trabajoId) : null;
  const pos = t ? posicionEnTrabajo(trabajoId, ref) : null;
  return pos ? `${parteDe(tipoDeTrabajo(t))} ${pos.n} de ${pos.total}` : '';
}

/**
 * Crea o actualiza un trabajo. `data` solo necesita los campos que cambian.
 * No toca los turnos: al terminarlo hay que llamar además a cerrarTurnos().
 */
export async function guardarTrabajo(id, data) {
  const prev = id ? get('trabajos', id) : null;
  const rec = { estado: 'en_curso', estado_pago: 'pendiente', monto: '', fecha_fin: '', fecha_pago: '', ...(prev || {}), ...data };
  const fecha = data.fecha || today();
  rec.fecha = prev?.fecha && prev.fecha < fecha ? prev.fecha : (data.fecha || prev?.fecha || fecha);
  rec.pileta_id = data.pileta_id || prev?.pileta_id || '';
  if (rec.estado !== 'terminado') rec.fecha_fin = '';
  else if (!prev?.fecha_fin) {
    const ultima = all('visitas').filter((v) => id && v.trabajo_id === id).reduce((m, v) => (v.fecha > m ? v.fecha : m), '');
    const fin = data.fecha_fin || fecha;
    rec.fecha_fin = ultima > fin ? ultima : fin;
  }
  rec.tipo = esTrabajo(rec.tipo) ? rec.tipo : 'vaciado';
  if (rec.estado_pago !== 'pagado') rec.fecha_pago = '';
  else rec.fecha_pago = data.fecha_pago || prev?.fecha_pago || today();
  if (prev) rec.id = prev.id; else delete rec.id;
  return save('trabajos', rec);
}

/**
 * Al terminar un trabajo: los días agendados hasta la fecha de fin quedan como hechos y los
 * posteriores se quitan de la agenda (ya no hacen falta). Devuelve cuántos se quitaron.
 */
export async function cerrarTurnos(id) {
  const t = getRaw('trabajos', id);
  if (t?.estado !== 'terminado') return 0;
  let quitados = 0;
  for (const a of all('agenda').filter((x) => x.trabajo_id === id && (x.estado === 'pendiente' || x.estado === 'reprogramada'))) {
    if (a.fecha > t.fecha_fin) { await remove('agenda', a.id); quitados++; }
    else await save('agenda', { ...a, estado: 'hecha' });
  }
  return quitados;
}

/** Borra el trabajo: quita los días sin hacer y desvincula las visitas ya registradas. */
export async function eliminarTrabajo(id) {
  for (const a of all('agenda').filter((x) => x.trabajo_id === id)) {
    if (a.estado === 'pendiente' || a.estado === 'reprogramada') await remove('agenda', a.id);
    else await save('agenda', { ...a, trabajo_id: '' });
  }
  for (const v of all('visitas').filter((x) => x.trabajo_id === id)) await save('visitas', { ...v, trabajo_id: '' });
  await remove('trabajos', id);
}
