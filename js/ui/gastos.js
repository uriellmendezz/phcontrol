/**
 * Gastos de un trabajo: las compras de productos que se hicieron para una visita de mantenimiento
 * (visita_id) o para un trabajo completo de vaciado o agua verde (trabajo_id).
 * Se guardan en la tabla compras, la misma de las reposiciones de stock, pero no suman al stock.
 */
import { html, on } from './dom.js';
import { icon } from './icons.js';
import { sheet, confirmDialog } from './modal.js';
import { toast } from './toast.js';
import { all, get, save, remove } from '../data/store.js';
import { money, fdate, parseNum, today } from '../util/format.js';

/** Compras vinculadas a una visita o a un trabajo. ref = { visita_id } o { trabajo_id }. */
export function gastosDe(ref) {
  const [campo, id] = ref.trabajo_id ? ['trabajo_id', ref.trabajo_id] : ['visita_id', ref.visita_id];
  if (!id) return [];
  return all('compras').filter((c) => c[campo] === id).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
}

export const totalGastos = (lista) => lista.reduce((s, c) => s + (Number(c.costo_total) || 0), 0);

/** Borra las compras de una visita o trabajo (al eliminarlos). */
export async function eliminarGastos(ref) {
  for (const c of gastosDe(ref)) await remove('compras', c.id);
}

/**
 * Sección "Compras para este trabajo": lista, total y, si se conoce el precio cobrado, cuánto queda.
 * `ingreso` es el monto del trabajo o de la visita ('' si no tiene precio).
 */
export function gastosSection(ref, ingreso) {
  const lista = gastosDe(ref);
  const total = totalGastos(lista);
  const conPrecio = ingreso !== '' && ingreso !== null && ingreso !== undefined && !Number.isNaN(Number(ingreso));
  return html`<section class="section">
    <div class="section-head"><h2 class="section-title">Compras para este trabajo</h2>
      <button class="btn btn-sm btn-soft" type="button" data-gasto-nuevo>${icon('plus')}Agregar</button></div>
    ${lista.length ? html`<div class="list">${lista.map((c) => html`<button type="button" class="list-item" data-gasto="${c.id}" style="text-align:left;width:100%">
        <div class="li-main"><div class="li-title">${c.producto || 'Compra'}</div><div class="li-sub">${fdate(c.fecha)}</div></div>
        <span class="strong mono">${c.costo_total !== '' ? money(c.costo_total) : '—'}</span></button>`)}</div>
      <div class="card card-soft" style="margin-top:12px"><dl class="kv">
        <dt>Total gastado</dt><dd class="strong mono">${money(total)}</dd>
        ${conPrecio ? html`<dt>Precio cobrado</dt><dd class="mono">${money(ingreso)}</dd>
        <dt>Te queda</dt><dd class="strong mono" style="color:${Number(ingreso) - total < 0 ? 'var(--danger)' : 'inherit'}">${money(Number(ingreso) - total)}</dd>` : ''}
      </dl></div>`
      : html`<p class="muted small">Registrá lo que compraste para este trabajo y vas a ver cuánto gastaste${conPrecio ? ' y cuánto te queda' : ''}.</p>`}
  </section>`;
}

/** Hoja para cargar o editar una compra. */
function abrirGasto(ref, compra) {
  const productos = [...new Set(all('stock').map((p) => p.producto).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const s = sheet({
    title: compra ? 'Editar compra' : 'Nueva compra',
    content: html`<form class="form" id="gf" novalidate>
      <div class="field"><label for="g-prod">¿Qué compraste?</label><input class="input" id="g-prod" name="producto" list="g-prods" autocomplete="off" placeholder="Ej.: Cloro granulado 10 kg" value="${compra?.producto || ''}">
        <datalist id="g-prods">${productos.map((p) => html`<option value="${p}"></option>`)}</datalist></div>
      <div class="grid-2">
        <div class="field"><label for="g-monto">Cuánto pagaste</label><div class="input-suffix"><input class="input" id="g-monto" name="costo_total" inputmode="decimal" autocomplete="off" value="${compra && compra.costo_total !== '' ? String(compra.costo_total).replace('.', ',') : ''}"><span>$</span></div></div>
        <div class="field"><label for="g-fecha">Fecha</label><input class="input" type="date" id="g-fecha" name="fecha" value="${compra?.fecha || today()}"></div>
      </div>
    </form>`,
    footer: html`${compra ? html`<button class="btn btn-danger" type="button" data-del>${icon('trash')}Borrar</button>` : html`<button class="btn btn-ghost" type="button" data-close>Cancelar</button>`}<button class="btn" type="button" data-ok>Guardar</button>`
  });
  const f = s.el.querySelector('#gf');
  if (!compra) setTimeout(() => f.producto.focus(), 50);
  const guardar = async () => {
    const producto = f.producto.value.trim();
    const monto = parseNum(f.costo_total.value);
    if (!producto) { toast('Escribí qué compraste.'); f.producto.focus(); return; }
    if (monto === '' || Number.isNaN(monto) || monto < 0) { toast('Ingresá cuánto pagaste.'); f.costo_total.focus(); return; }
    const stock = all('stock').find((p) => p.producto.toLowerCase() === producto.toLowerCase());
    await save('compras', {
      ...(compra || {}), ...ref,
      fecha: f.fecha.value || today(), producto, costo_total: monto,
      producto_id: stock?.id || '', cantidad: compra?.cantidad ?? ''
    });
    s.close();
    toast(compra ? 'Compra actualizada' : `Compra registrada · ${money(monto)}`);
  };
  s.el.querySelector('[data-ok]').addEventListener('click', guardar);
  f.addEventListener('submit', (e) => { e.preventDefault(); guardar(); });
  s.el.querySelector('[data-del]')?.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: 'Borrar compra', message: `${compra.producto} · ${money(compra.costo_total)}`, confirm: 'Borrar', danger: true }))) return;
    await remove('compras', compra.id);
    s.close();
    toast('Compra borrada');
  });
}

/** Conecta los botones de la sección. `getRef` devuelve la referencia actual ({ visita_id } o { trabajo_id }). */
export function bindGastos(root, getRef) {
  on(root, 'click', '[data-gasto-nuevo]', () => { const ref = getRef(); if (ref) abrirGasto(ref, null); });
  on(root, 'click', '[data-gasto]', (e, b) => { const ref = getRef(); const c = get('compras', b.dataset.gasto); if (ref && c) abrirGasto(ref, c); });
}
