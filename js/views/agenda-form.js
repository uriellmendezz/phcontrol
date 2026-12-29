import { html, mount, on, debounce, formData, fillForm, showErrors } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHead, clientPicker, bindClientPicker, piletaOptions, quickActions, errorState, isNewClientRef, autoria } from '../ui/components.js';
import { get, piletasDe, remove, ensureCliente } from '../data/store.js';
import { settings } from '../data/settings.js';
import { getDraft, saveDraft, clearDraft } from '../data/drafts.js';
import { confirmDialog, sheet } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { navigate } from '../router.js';
import { today, nowTime, addDays, seasonOf, fdate, longDate, fullName, timeToMin, minToTime, parseNum, capFirst, money } from '../util/format.js';
import { ESTADOS, RECURRENCIAS, overlaps, createSeries, createDias, updateOccurrence, seriesDates, label } from '../domain/agenda.js';
import { tipoInfo, guardarTrabajo, esTrabajo, tipoDeTrabajo, parteDe, etiquetaVisita } from '../domain/trabajos.js';
import { tipoField, trabajoFields, bindTrabajoFields, readMontoTrabajo } from '../ui/trabajo-fields.js';

/** 30 → "30 min", 60 → "1 hora", 90 → "1 h 30", 120 → "2 horas". */
function textoDur(m) {
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${m} min`;
  if (!r) return h === 1 ? '1 hora' : `${h} horas`;
  return `${h} h ${String(r).padStart(2, '0')}`;
}

export default async function agendaForm(root, ctx) {
  const id = ctx.params.id;
  const item = id ? get('agenda', id) : null;
  if (id && (!item || !get('clientes', item.cliente_id))) { mount(root, errorState('No encontramos esa visita agendada.')); return; }
  const cfg = settings();
  const draftKey = `agenda:${id || 'nueva'}`;

  const nextHour = minToTime(Math.min(23 * 60, Math.ceil((timeToMin(nowTime()) + 1) / 60) * 60));
  const fecha0 = ctx.query.fecha || today();
  const defaultHasta = (() => {
    const byWeeks = addDays(fecha0, 7 * (Number(cfg.agenda.repetir_semanas) || 12));
    const season = seasonOf(fecha0).to;
    return fecha0 <= season && byWeeks > season ? season : byWeeks;
  })();
  const trabajo = !item && ctx.query.trabajo ? get('trabajos', ctx.query.trabajo) : null;
  const tipoTrabajo = trabajo ? tipoDeTrabajo(trabajo) : '';
  // Costo del turno (no aplica a vaciado ni agua verde: esos se cobran en el trabajo).
  const costoInicial = item ? item.monto : cfg.agenda.monto;
  const base = item ? { cada: '1', ...item, hasta: '', monto: costoInicial === '' ? '' : String(costoInicial), pagado: item.estado_pago === 'pagado' } : {
    cliente_id: trabajo?.cliente_id || ctx.query.cliente || '', pileta_id: trabajo?.pileta_id || '', fecha: fecha0, hora: ctx.query.hora || nextHour,
    tipo: tipoTrabajo, trabajo_id: trabajo?.id || '', dias: '1', cada: '1',
    duracion: trabajo ? tipoInfo(tipoTrabajo).duracion : cfg.agenda.duracion, recurrencia: 'unica', hasta: defaultHasta, notas: '',
    monto: costoInicial === '' ? '' : String(costoInicial), pagado: false
  };
  if (!item && base.cliente_id && !base.pileta_id) { const ps = piletasDe(base.cliente_id); if (ps.length === 1) base.pileta_id = ps[0].id; }
  const draft = await getDraft(draftKey);
  const fromLink = !item && (ctx.query.fecha || ctx.query.hora || ctx.query.cliente || ctx.query.trabajo);
  const init = draft && !fromLink && (!item || draft.t > Date.parse(item.actualizado_en)) ? { ...base, ...draft.data } : base;
  const c = item ? get('clientes', item.cliente_id) : null;
  const st = item ? ESTADOS[item.estado] : null;
  // Duración: botones con las habituales (más la de Ajustes) y "Personalizado" para escribir los minutos.
  const opcionesDur = [...new Set([30, 60, 90, 120, 180, Number(cfg.agenda.duracion) || 45])].sort((a, b) => a - b);
  const numeroVisita = item && esTrabajo(item.tipo) ? etiquetaVisita(item.trabajo_id, { kind: 'agenda', id: item.id, visita_id: item.visita_id }) : '';

  mount(root, html`
    ${pageHead(item ? 'Visita agendada' : 'Programar visita', item ? `${capFirst(longDate(item.fecha))} · ${item.hora} h` : '')}
    ${item ? html`
      <div class="card">
        <div class="row-between"><p class="card-title">${fullName(c)}</p><span class="badge ${st.badge}">${st.label}</span></div>
        <p class="card-sub">${c?.direccion || 'Sin dirección'}${item.serie_id && !esTrabajo(item.tipo) ? ` · ${RECURRENCIAS[item.recurrencia] || ''}` : ''}</p>
        <p style="margin-top:6px"><span class="badge ${esTrabajo(item.tipo) ? 'warn' : ''}">${tipoInfo(item.tipo).label}</span>${numeroVisita ? html` <span class="badge info">${numeroVisita}</span>` : ''}</p>
        ${!esTrabajo(item.tipo) && Number(item.monto) > 0 ? html`<p class="small" style="margin-top:6px">Costo ${money(item.monto)} · ${item.visita_id ? 'el cobro está en el registro de la visita' : item.estado_pago === 'pagado' ? html`<span class="badge ok">Pagado</span>` : item.estado === 'cancelada' ? 'no se cobra (cancelada)' : html`<span class="badge danger">Pendiente de cobro</span>`}</p>` : ''}
        ${esTrabajo(item.tipo) && get('trabajos', item.trabajo_id) ? html`<p style="margin-top:6px"><a class="section-link" href="#/trabajos/${item.trabajo_id}">Ver el trabajo completo →</a></p>` : ''}
        <div style="margin-top:6px">${autoria(item, 'Agendado')}</div>
        ${quickActions(c, { waText: `Hola ${c?.nombre || ''}! Te confirmo la visita del ${fdate(item.fecha)} a las ${item.hora} h.` })}
        <div class="btn-row" style="margin-top:12px">
          ${item.visita_id ? html`<a class="btn btn-sm btn-ghost" href="#/visitas/${item.visita_id}">Ver registro</a>` : html`<a class="btn btn-sm" href="#/visitas/nueva?agenda=${item.id}">${icon('check')}Registrar visita</a>`}
          ${item.estado !== 'hecha' ? html`<button class="btn btn-sm btn-ghost" type="button" data-action="done">Marcar hecha</button>` : ''}
          ${item.estado !== 'cancelada' && item.estado !== 'hecha' ? html`<button class="btn btn-sm btn-danger" type="button" data-action="cancel">Cancelar</button>` : ''}
        </div>
      </div>
      <p class="fieldset-title" style="margin-top:24px">Reprogramar o editar</p>` : ''}

    <form class="form" id="af" novalidate>
      ${item ? html`<input type="hidden" name="cliente_id" value="${item.cliente_id}">` : clientPicker('cliente_id', init.cliente_id)}
      <div class="field"><label for="pileta">Pileta</label><select class="select" id="pileta" name="pileta_id">${piletaOptions(init.cliente_id, init.pileta_id)}</select></div>
      ${tipoField()}
      ${trabajoFields()}
      <div class="field" id="costo-field"><label for="costo">Costo de la visita</label><div class="input-suffix"><input class="input" id="costo" name="monto" inputmode="decimal" placeholder="0" autocomplete="off"><span>$</span></div>
        <p class="field-hint" id="costo-hint"></p>
        <label class="check" style="margin-top:8px"><input type="checkbox" name="pagado"> Ya me la pagaron</label></div>
      <div class="grid-2">
        <div class="field"><label for="fecha">Fecha *</label><input class="input" type="date" id="fecha" name="fecha" required></div>
        <div class="field"><label for="hora">Hora *</label><input class="input" type="time" id="hora" name="hora" required step="300"></div>
      </div>
      <div class="field"><span class="label" id="dur-label">Duración estimada</span>
        <div class="chips chips-wrap" role="group" aria-labelledby="dur-label">
          ${opcionesDur.map((m) => html`<button type="button" class="chip" data-dur="${m}" aria-pressed="false">${textoDur(m)}</button>`)}
          <button type="button" class="chip" data-dur="otro" aria-pressed="false">Personalizado</button>
        </div>
        <div class="input-suffix" id="dur-otro" hidden style="margin-top:8px"><input class="input" id="dur" name="duracion" inputmode="numeric" aria-label="Duración en minutos" autocomplete="off"><span>min</span></div>
      </div>
      ${item ? (item.serie_id ? html`<div class="field"><span class="label">Aplicar cambios a</span>
          <div class="segmented" role="radiogroup">
            <label class="seg-radio"><input type="radio" name="scope" value="una" checked> Solo esta</label>
            <label class="seg-radio"><input type="radio" name="scope" value="serie"> Esta y las siguientes</label>
          </div><p class="field-hint">La fecha nueva se aplica solo a esta visita; hora, duración, costo y notas, a las que elijas.</p></div>` : '')
      : html`
        <div class="field" id="dias-field"><label for="dias" id="dias-label">¿Cuántos días seguidos?</label><input class="input" id="dias" name="dias" inputmode="numeric" autocomplete="off">
          <p class="field-hint" id="dias-hint"></p></div>
        <div class="field" id="cada-field"><label for="cada">Frecuencia</label><select class="select" id="cada" name="cada">
          <option value="1">Todos los días</option><option value="2">Cada 2 días</option><option value="3">Cada 3 días</option>
          <option value="4">Cada 4 días</option><option value="7">Una vez por semana</option></select></div>
        <div class="field" id="rec-field"><label for="rec">Recurrencia</label><select class="select" id="rec" name="recurrencia">
          ${Object.entries(RECURRENCIAS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></div>
        <div class="field" id="hasta-field"><label for="hasta">Repetir hasta</label><input class="input" type="date" id="hasta" name="hasta"><p class="field-hint" id="hasta-hint"></p></div>`}
      <div class="field"><label for="notas">Notas</label><textarea class="textarea" id="notas" name="notas" placeholder="Portón, llaves, perro, etc."></textarea></div>
      <div id="overlap" aria-live="polite"></div>
      <div class="form-actions">
        ${item ? html`<button class="btn btn-ghost" type="button" data-action="delete" aria-label="Eliminar">${icon('trash')}</button>` : html`<a class="btn btn-ghost" href="#/calendario">Cancelar</a>`}
        <button class="btn" type="submit">${icon('check')}${item ? 'Guardar cambios' : 'Agendar'}</button>
      </div>
    </form>`);

  const form = root.querySelector('#af');
  fillForm(form, init);
  const trabajoUI = bindTrabajoFields(form, { init });
  // Al cambiar el tipo se propone la duración habitual (salvo que ya la hayas escrito).
  let duracionTocada = !!item || String(init.duracion) !== String(tipoInfo(init.tipo).duracion || cfg.agenda.duracion);
  let durOtro = false; // eligió "Personalizado" (aunque los minutos coincidan con un botón)
  const pintarDur = () => {
    const v = Number(form.duracion.value);
    const preset = !durOtro && opcionesDur.includes(v);
    root.querySelectorAll('[data-dur]').forEach((b) => b.setAttribute('aria-pressed', String(preset ? Number(b.dataset.dur) === v : b.dataset.dur === 'otro')));
    root.querySelector('#dur-otro').hidden = preset;
  };
  on(root, 'click', '[data-dur]', (e, b) => {
    duracionTocada = true;
    durOtro = b.dataset.dur === 'otro';
    if (!durOtro) form.duracion.value = b.dataset.dur;
    pintarDur();
    if (durOtro) { form.duracion.focus(); form.duracion.select(); }
    form.duracion.dispatchEvent(new Event('input', { bubbles: true })); // revisa superposición y guarda el borrador
  });
  form.duracion.addEventListener('input', () => { duracionTocada = true; });
  form.tipo.addEventListener('change', () => {
    if (duracionTocada) return;
    form.duracion.value = tipoInfo(form.tipo.value).duracion || cfg.agenda.duracion;
    durOtro = false;
    pintarDur();
  });
  pintarDur();

  function check() {
    const d = formData(form);
    const box = root.querySelector('#overlap');
    const conTrabajo = esTrabajo(d.tipo);
    root.querySelector('#costo-field').hidden = conTrabajo;
    if (!conTrabajo) {
      const serie = item ? !!item.serie_id : d.recurrencia !== 'unica';
      root.querySelector('#costo-hint').textContent = serie
        ? 'Cuenta como saldo pendiente hasta que registres la visita. En una serie se suma la próxima visita y las que ya pasaron, no todas las futuras.'
        : 'Cuenta como saldo pendiente del cliente desde ahora hasta que registres la visita.';
    }
    if (!item) {
      const vaciado = esTrabajo(d.tipo);
      const rec = vaciado ? 'unica' : d.recurrencia;
      root.querySelector('#dias-field').hidden = !vaciado;
      root.querySelector('#rec-field').hidden = vaciado;
      // El vaciado son días seguidos; en la recuperación de agua verde las visitas pueden espaciarse.
      root.querySelector('#cada-field').hidden = d.tipo !== 'agua_verde';
      if (vaciado) {
        const agua = d.tipo === 'agua_verde';
        root.querySelector('#dias-label').textContent = agua ? '¿Cuántas visitas?' : '¿Cuántos días seguidos?';
        const n = Number(d.dias || 1);
        const cada = agua ? Number(d.cada || 1) : 1;
        const ultima = Number.isInteger(n) && n > 1 && d.fecha ? ` Van del ${fdate(d.fecha)} al ${fdate(addDays(d.fecha, (n - 1) * cada))}.` : '';
        root.querySelector('#dias-hint').textContent = `Si después necesitás más, ${agua ? 'las agregás' : 'los agregás'} desde el mismo trabajo.${ultima}`;
      }
      root.querySelector('#hasta-field').hidden = rec === 'unica';
      if (rec !== 'unica' && d.fecha && d.hasta) {
        const n = seriesDates(d.fecha, rec, d.hasta).length;
        root.querySelector('#hasta-hint').textContent = `Se crearán ${n} visita${n > 1 ? 's' : ''}.`;
      }
    }
    if (!d.fecha || !d.hora) { box.innerHTML = ''; return; }
    const ov = overlaps(d.fecha, d.hora, parseNum(d.duracion) || 0, item ? [item.id] : []);
    mount(box, ov.length ? html`<div class="alert warn">${icon('alert')}<div><p class="alert-title">Se superpone con ${ov.length} visita${ov.length > 1 ? 's' : ''}</p>
      <ul style="margin:4px 0 0;padding-left:18px">${ov.map((o) => html`<li>${o.hora} h · ${label(o)} (${o.duracion || '?'} min)</li>`)}</ul></div></div>` : '');
  }
  const persist = debounce(() => saveDraft(draftKey, formData(form)), 400);
  form.addEventListener('input', () => { check(); persist(); });
  form.addEventListener('change', () => { check(); persist(); });
  if (!item) bindClientPicker(form, 'cliente_id', (cl) => {
    const ps = piletasDe(cl.id);
    form.pileta_id.innerHTML = String(piletaOptions(cl.id, ps.length === 1 ? ps[0].id : ''));
    trabajoUI.refresh();
    persist();
  }, { allowNew: true });
  check();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(form);
    const errors = {};
    if (!d.cliente_id) errors.cliente_id = 'Elegí un cliente de la lista.';
    if (!d.fecha) errors.fecha = 'Indicá la fecha.';
    if (!d.hora) errors.hora = 'Indicá la hora.';
    const dur = parseNum(d.duracion);
    if (dur === '' || Number.isNaN(dur) || dur < 5 || dur > 600) errors.duracion = 'Entre 5 y 600 minutos.';
    const vaciado = esTrabajo(d.tipo);
    const monto = vaciado ? readMontoTrabajo(d, errors) : '';
    const costo = vaciado ? '' : parseNum(d.monto);
    if (Number.isNaN(costo) || costo < 0) errors.monto = 'Monto inválido.';
    else if (d.pagado && !vaciado && costo === '') errors.monto = 'Cargá el costo para marcarla como pagada.';
    const cobro = { monto: costo, estado_pago: vaciado || costo === '' ? '' : d.pagado ? 'pagado' : 'pendiente' };
    const dias = Number(d.dias || 1);
    const cada = d.tipo === 'agua_verde' ? Number(d.cada || 1) : 1;
    if (!item && vaciado && !(Number.isInteger(dias) && dias >= 1 && dias <= 30)) errors.dias = d.tipo === 'agua_verde' ? 'Entre 1 y 30 visitas.' : 'Entre 1 y 30 días.';
    if (!item && !vaciado && d.recurrencia !== 'unica') {
      if (!d.hasta) errors.hasta = 'Indicá hasta cuándo repetir.';
      else if (d.hasta < d.fecha) errors.hasta = 'Tiene que ser posterior a la fecha de inicio.';
    }
    if (Object.keys(errors).length) {
      if (errors.duracion) { durOtro = true; pintarDur(); } // que se vea el campo con el error
      showErrors(form, errors);
      if (errors.cliente_id) form.querySelector('#combo-cliente_id')?.focus();
      return;
    }
    const btn = form.querySelector('[type="submit"]');
    btn.classList.add('is-loading');
    try {
      const datosTrabajo = async (clienteId) => {
        if (!vaciado) return { tipo: d.tipo, trabajo_id: '' };
        const t = await guardarTrabajo(d.trabajo_id, { tipo: d.tipo, cliente_id: clienteId, pileta_id: d.pileta_id, fecha: d.fecha, monto });
        return { tipo: d.tipo, trabajo_id: t.id };
      };
      if (item) {
        const moved = d.fecha !== item.fecha || d.hora !== item.hora;
        const patch = { ...(await datosTrabajo(item.cliente_id)), pileta_id: d.pileta_id, fecha: d.fecha, hora: d.hora, duracion: dur, notas: d.notas, ...cobro };
        if (moved && item.estado === 'pendiente') patch.estado = 'reprogramada';
        if (moved && item.estado === 'cancelada') patch.estado = 'reprogramada';
        await updateOccurrence(item, patch, d.scope || 'una');
        toast(moved ? `Reprogramada para el ${fdate(d.fecha)} a las ${d.hora} h` : 'Cambios guardados');
      } else {
        const nuevo = isNewClientRef(d.cliente_id);
        const clienteId = await ensureCliente(d.cliente_id, 'la agenda');
        const data = { ...(await datosTrabajo(clienteId)), cliente_id: clienteId, pileta_id: d.pileta_id, fecha: d.fecha, hora: d.hora, duracion: dur, recurrencia: d.recurrencia, notas: d.notas, ...cobro };
        const created = vaciado ? await createDias(data, dias, cada) : await createSeries(data, d.recurrencia === 'unica' ? '' : d.hasta);
        toast((created.length > 1 ? `${created.length} visitas agendadas` : 'Visita agendada') + (nuevo ? '. El cliente quedó como borrador en Clientes.' : ''), { duration: nuevo ? 5000 : 3200 });
      }
      persist.cancel(); await clearDraft(draftKey);
      navigate(`#/calendario?fecha=${d.fecha}`, { replace: true });
    } catch (err) {
      btn.classList.remove('is-loading');
      toast(`No se pudo guardar: ${err.message}`);
    }
  });

  if (item) {
    const askScope = (title, confirm) => new Promise((resolve) => {
      if (!item.serie_id) { confirmDialog({ title, message: `${fullName(c)} · ${fdate(item.fecha)} ${item.hora} h`, confirm, danger: true }).then((ok) => resolve(ok ? 'una' : null)); return; }
      let ans = null;
      const s = sheet({
        title,
        content: html`<p class="muted">${esTrabajo(item.tipo) ? `Esta visita es una de las ${parteDe(item.tipo).toLowerCase()}s de ${tipoInfo(item.tipo).para || 'un trabajo'}.` : `Esta visita es parte de una serie ${RECURRENCIAS[item.recurrencia]?.toLowerCase() || ''}.`}</p>`,
        footer: html`<button class="btn btn-ghost" type="button" data-s="una">Solo esta</button><button class="btn btn-danger" type="button" data-s="serie">Esta y siguientes</button>`,
        onClose: () => resolve(ans)
      });
      on(s.el, 'click', '[data-s]', (ev, b) => { ans = b.dataset.s; s.close(); });
    });
    on(root, 'click', '[data-action="cancel"]', async () => {
      const scope = await askScope('Cancelar visita', 'Cancelar visita');
      if (!scope) return;
      await updateOccurrence(item, { estado: 'cancelada' }, scope);
      toast('Visita cancelada');
      navigate(`#/calendario?fecha=${item.fecha}`, { replace: true });
    });
    on(root, 'click', '[data-action="done"]', async () => {
      await updateOccurrence(item, { estado: 'hecha' }, 'una');
      toast('Marcada como hecha', { action: 'Registrar', onAction: () => navigate(`#/visitas/nueva?agenda=${item.id}`) });
      navigate(`#/calendario?fecha=${item.fecha}`, { replace: true });
    });
    on(root, 'click', '[data-action="delete"]', async () => {
      const ok = await confirmDialog({ title: 'Eliminar turno', message: 'Se borra solo esta visita de la agenda (no el registro de visita, si existe).', confirm: 'Eliminar', danger: true });
      if (!ok) return;
      await remove('agenda', item.id);
      persist.cancel(); await clearDraft(draftKey);
      toast('Turno eliminado');
      navigate(`#/calendario?fecha=${item.fecha}`, { replace: true });
    });
  }
}
