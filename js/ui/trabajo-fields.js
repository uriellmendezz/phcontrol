/**
 * Campos compartidos por "Programar visita" y "Registrar visita":
 * el tipo de trabajo y, si es un vaciado o una recuperación de agua verde, a qué trabajo pertenece
 * y cuánto se cobra en total.
 */
import { html, mount } from './dom.js';
import { get } from '../data/store.js';
import { parseNum, fdate, money } from '../util/format.js';
import { TIPOS, trabajosDe, esTrabajo, tipoDeTrabajo, tipoInfo } from '../domain/trabajos.js';

export function tipoField() {
  return html`<div class="field"><label for="tipo">Tipo de trabajo</label><select class="select" id="tipo" name="tipo">
    ${Object.entries(TIPOS).map(([k, t]) => html`<option value="${k}">${t.label}</option>`)}</select></div>`;
}

/** Con `cobro` se agregan el estado de pago y "terminé el trabajo" (al registrar una visita). */
export function trabajoFields({ cobro = false } = {}) {
  return html`<div class="card card-soft stack" id="trabajo-box" hidden>
    <p class="label" id="trabajo-titulo">Trabajo</p>
    <div class="field" id="trabajo-pick"><label for="trabajo">¿A cuál corresponde?</label><select class="select" id="trabajo" name="trabajo_id"></select></div>
    <div class="field"><label for="t-monto">Precio del trabajo completo</label><div class="input-suffix"><input class="input" id="t-monto" name="t_monto" inputmode="decimal" placeholder="0" autocomplete="off"><span>$</span></div>
      <p class="field-hint">Es un solo precio por todas las visitas que lleve.</p></div>
    ${cobro ? html`<div class="field"><label for="t-pago">Cobro del trabajo</label><select class="select" id="t-pago" name="t_pago">
        <option value="pendiente">Todavía no me pagaron</option><option value="pagado">Ya me pagaron</option></select></div>
      <label class="check"><input type="checkbox" name="t_terminado"> Con esta visita terminé el trabajo</label>` : ''}
  </div>`;
}

const asText = (n) => (n === '' || n === undefined || n === null ? '' : String(n).replace('.', ','));

/**
 * Llena el selector de trabajos del cliente (del tipo elegido) y copia los datos del elegido en los campos.
 * `init` trae los valores guardados o del borrador; `defaults`, lo que se propone para un trabajo nuevo.
 * Devuelve refresh(), para llamar cuando cambia el cliente o la pileta.
 */
export function bindTrabajoFields(form, { init = {}, defaults = {} } = {}) {
  const box = form.querySelector('#trabajo-box');
  const select = form.elements.trabajo_id;

  const fill = (id) => {
    const t = id ? get('trabajos', id) : null;
    const src = t || { monto: defaults.monto ?? '', estado_pago: defaults.estado_pago || 'pendiente', estado: 'en_curso' };
    form.elements.t_monto.value = asText(src.monto);
    if (form.elements.t_pago) {
      form.elements.t_pago.value = src.estado_pago || 'pendiente';
      form.elements.t_terminado.checked = src.estado === 'terminado';
    }
  };

  /** Opciones: los trabajos en curso del cliente del tipo elegido (más el ya vinculado) y "uno nuevo". */
  function refresh(selected) {
    const clienteId = form.elements.cliente_id.value;
    const tipo = form.elements.tipo.value;
    const abiertos = trabajosDe(clienteId).filter((t) => tipoDeTrabajo(t) === tipo && (t.estado !== 'terminado' || t.id === selected));
    mount(select, html`${abiertos.map((t) => html`<option value="${t.id}">Iniciado el ${fdate(t.fecha)}${t.monto !== '' ? ` · ${money(t.monto)}` : ''}</option>`)}<option value="">${tipoInfo(tipo).label} (nuevo)</option>`);
    const pileta = form.elements.pileta_id?.value;
    const sugerido = abiertos.find((t) => t.pileta_id === pileta) || abiertos[0];
    select.value = selected !== undefined && (selected === '' || abiertos.some((t) => t.id === selected)) ? selected : (sugerido?.id || '');
    form.querySelector('#trabajo-pick').hidden = !abiertos.length;
    fill(select.value);
  }

  const toggle = () => {
    const tipo = form.elements.tipo.value;
    box.hidden = !esTrabajo(tipo);
    form.querySelector('#trabajo-titulo').textContent = `Trabajo de ${tipoInfo(tipo).label.toLowerCase()}`;
  };
  // Al cambiar el tipo, los trabajos que se ofrecen son los de ese tipo.
  form.elements.tipo.addEventListener('change', () => { refresh(); toggle(); });
  select.addEventListener('change', () => fill(select.value));

  // En un borrador, trabajo_id vacío significa que habías elegido "(nuevo)".
  refresh(init.t_monto !== undefined ? init.trabajo_id : init.trabajo_id || undefined);
  // Lo que ya se había escrito (borrador) tiene prioridad sobre lo que trae el trabajo.
  if (init.t_monto !== undefined) form.elements.t_monto.value = init.t_monto;
  if (init.t_pago !== undefined && form.elements.t_pago) form.elements.t_pago.value = init.t_pago;
  if (init.t_terminado !== undefined && form.elements.t_terminado) form.elements.t_terminado.checked = !!init.t_terminado;
  toggle();

  return { refresh: () => refresh() };
}

/** Valida y devuelve el precio del trabajo; agrega el error a `errors` si corresponde. */
export function readMontoTrabajo(d, errors) {
  const monto = parseNum(d.t_monto);
  if (Number.isNaN(monto) || (monto !== '' && monto < 0)) errors.t_monto = 'Monto inválido.';
  else if (d.t_pago === 'pagado' && monto === '') errors.t_monto = 'Cargá el precio para marcarlo como cobrado.';
  return monto;
}
