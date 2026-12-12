/** Ficha de un trabajo (vaciado, agua verde): precio, cobro, estado y las visitas que lleva. */
import { html, mount, on, formData, showErrors } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { errorState, quickActions } from '../ui/components.js';
import { get, getRaw } from '../data/store.js';
import { confirmDialog } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { navigate } from '../router.js';
import { fullName, money, fdate, parseNum, today, num } from '../util/format.js';
import { ESTADOS } from '../domain/agenda.js';
import { gastosSection, bindGastos, eliminarGastos } from '../ui/gastos.js';
import { estadoTrabajo, diasDeTrabajo, guardarTrabajo, cerrarTurnos, eliminarTrabajo, tipoDeTrabajo, tipoInfo, parteDe } from '../domain/trabajos.js';

export default async function trabajoDetalle(root, ctx) {
  const id = ctx.params.id;

  function render() {
    const t = get('trabajos', id);
    if (!t) { mount(root, errorState('No encontramos ese trabajo. Puede que se haya borrado.')); return; }
    const c = get('clientes', t.cliente_id);
    const p = t.pileta_id ? get('piletas', t.pileta_id) : null;
    const st = estadoTrabajo(t);
    const dias = diasDeTrabajo(id);
    const terminado = t.estado === 'terminado';
    const pagado = t.estado_pago === 'pagado';
    const tipo = tipoDeTrabajo(t);
    const parte = parteDe(tipo); // "Día" o "Visita"

    mount(root, html`
      <div class="page-head"><div class="grow">
        <p class="page-sub" style="margin:0 0 4px">${tipoInfo(tipo).label} · desde el ${fdate(t.fecha)}${terminado ? ` hasta el ${fdate(t.fecha_fin)}` : ''}</p>
        <h1 class="page-title">${c ? html`<a href="#/clientes/${t.cliente_id}" style="color:inherit;text-decoration:none">${fullName(c)}</a>` : fullName(c)}</h1>
        <p class="page-sub">${p ? `${p.nombre || 'Pileta'}${p.m3 !== '' ? ` · ${num(p.m3)} m³` : ''}` : ''}</p>
      </div></div>

      <div class="card stack">
        <div class="row-between">
          <div><p class="stat-label">Precio del trabajo</p><p class="stat-value" style="font-size:var(--fs-xl)">${t.monto !== '' ? money(t.monto) : 'Sin precio'}</p></div>
          <span class="badge ${st.badge}">${st.label}</span>
        </div>
        ${pagado ? html`<p class="small muted">Cobrado el ${fdate(t.fecha_pago)}</p>` : ''}
        <div class="btn-row">
          <button class="btn btn-sm ${pagado ? 'btn-ghost' : 'btn-accent'}" type="button" data-action="pago">${pagado ? 'Anular cobro' : html`${icon('check')}Marcar cobrado`}</button>
          <button class="btn btn-sm btn-ghost" type="button" data-action="estado">${terminado ? 'Reabrir' : 'Marcar terminado'}</button>
        </div>
        <details class="details">
          <summary>Cambiar el precio</summary>
          <form class="form" id="tf" novalidate style="margin-top:8px">
            <div class="field"><label for="t-monto">Precio del trabajo completo</label><div class="input-suffix"><input class="input" id="t-monto" name="monto" inputmode="decimal" autocomplete="off" value="${t.monto === '' ? '' : String(t.monto).replace('.', ',')}"><span>$</span></div></div>
            <button class="btn btn-sm" type="submit">Guardar precio</button>
          </form>
        </details>
      </div>

      <section class="section">
        <div class="section-head"><h2 class="section-title">${parte === 'Día' ? 'Días de trabajo' : 'Visitas del trabajo'}</h2>${dias.length ? html`<span class="small muted">${dias.length} en total</span>` : ''}</div>
        ${dias.length ? html`<div class="list">${dias.map((d, i) => {
          const estado = d.kind === 'visita' ? { label: 'Registrada', badge: 'ok' } : ESTADOS[d.estado] || ESTADOS.pendiente;
          return html`<a class="list-item" href="${d.kind === 'visita' ? `#/visitas/${d.id}` : `#/agenda/${d.id}`}">
            <div class="li-main"><div class="li-title">${parte} ${i + 1} de ${dias.length} · ${fdate(d.fecha)}</div><div class="li-sub">${d.hora ? `${d.hora} h` : ''}</div></div>
            <span class="badge ${estado.badge}">${estado.label}</span>${icon('chevron', 'li-chevron')}</a>`;
        })}</div>` : html`<p class="muted small">Todavía no hay visitas agendadas ni registradas.</p>`}
        ${terminado ? '' : html`<div class="btn-row" style="margin-top:12px">
          <a class="btn" href="#/visitas/nueva?trabajo=${t.id}">${icon('plus')}Registrar ${parte.toLowerCase()}</a>
          <a class="btn btn-ghost" href="#/agenda/nueva?trabajo=${t.id}">${icon('calendar')}Agendar ${parte.toLowerCase()}</a>
        </div>`}
      </section>

      ${gastosSection({ trabajo_id: t.id }, t.monto)}

      ${c ? html`<section class="section"><h2 class="section-title" style="margin-bottom:12px">Cliente</h2>
        <div class="card"><p class="strong">${fullName(c)}</p><p class="card-sub">${c.direccion || ''}</p>${quickActions(c)}</div></section>` : ''}

      <button class="btn btn-danger btn-block" type="button" data-action="delete" style="margin-top:32px">${icon('trash')}Eliminar trabajo</button>`);
  }

  on(root, 'click', '[data-action="pago"]', async () => {
    const t = get('trabajos', id);
    if (t.estado_pago === 'pagado') {
      await guardarTrabajo(id, { fecha: t.fecha, estado_pago: 'pendiente' });
      toast('Cobro anulado');
      return;
    }
    if (t.monto === '') { toast('Primero cargá el precio del trabajo.'); return; }
    await guardarTrabajo(id, { fecha: t.fecha, estado_pago: 'pagado', fecha_pago: today() });
    toast(`Cobrado · ${money(t.monto)}`);
  });

  on(root, 'click', '[data-action="estado"]', async () => {
    const t = get('trabajos', id);
    if (t.estado === 'terminado') {
      await guardarTrabajo(id, { fecha: t.fecha, estado: 'en_curso' });
      toast('Trabajo reabierto');
      return;
    }
    const ok = await confirmDialog({
      title: 'Terminar trabajo',
      message: `Las visitas agendadas hasta hoy quedan como hechas y las posteriores se quitan de la agenda.${t.estado_pago === 'pagado' ? '' : ' El precio pasa a "pendiente de cobro".'}`,
      confirm: 'Terminar'
    });
    if (!ok) return;
    await guardarTrabajo(id, { fecha: t.fecha, estado: 'terminado', fecha_fin: today() });
    const quitados = await cerrarTurnos(id);
    toast(`Trabajo terminado${quitados ? ` · ${quitados} visita(s) quitadas de la agenda` : ''}`);
  });

  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const monto = parseNum(formData(form).monto);
    if (Number.isNaN(monto) || (monto !== '' && monto < 0)) { showErrors(form, { monto: 'Monto inválido.' }); return; }
    const t = get('trabajos', id);
    await guardarTrabajo(id, { fecha: t.fecha, monto });
    toast('Precio actualizado');
  });

  on(root, 'click', '[data-action="delete"]', async () => {
    const ok = await confirmDialog({
      title: 'Eliminar trabajo',
      message: 'Se borran el precio, el cobro y las compras de este trabajo, y las visitas que falten hacer. Las visitas ya registradas se conservan.',
      confirm: 'Eliminar', danger: true
    });
    if (!ok) return;
    const clienteId = getRaw('trabajos', id).cliente_id;
    await eliminarGastos({ trabajo_id: id });
    await eliminarTrabajo(id);
    toast('Trabajo eliminado');
    navigate(get('clientes', clienteId) ? `#/clientes/${clienteId}` : '#/visitas', { replace: true });
  });

  bindGastos(root, () => (get('trabajos', id) ? { trabajo_id: id } : null));

  render();
  ctx.onChange(render, ['trabajos', 'visitas', 'agenda', 'clientes', 'piletas', 'compras', '*']);
}
