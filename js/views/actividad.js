/**
 * Actividad: los últimos cambios de cada persona (quién agendó, registró, editó o borró cada cosa).
 * Sale de creado_por / actualizado_por de cada registro: muestra el último cambio de cada uno, no un
 * historial completo. Los registros de antes de que hubiera varios usuarios no tienen autor y no aparecen.
 */
import { html, mount, on } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHead, emptyState } from '../ui/components.js';
import { allRaw, getRaw } from '../data/store.js';
import { usuarioActual } from '../data/supabase.js';
import { fullName, fdate, nowParts, longDate, capFirst, today, addDays, num } from '../util/format.js';
import { tipoInfo } from '../domain/trabajos.js';

const LIMITE = 200;

const ENTIDADES = {
  agenda: { ic: 'calendar', crear: 'agendó', href: (r) => `#/agenda/${r.id}` },
  visitas: { ic: 'check', crear: 'registró', href: (r) => `#/visitas/${r.id}` },
  trabajos: { ic: 'wave', crear: 'inició', href: (r) => `#/trabajos/${r.id}` },
  clientes: { ic: 'users', crear: 'cargó', href: (r) => `#/clientes/${r.id}` },
  piletas: { ic: 'pool', crear: 'cargó', href: (r) => `#/piletas/${r.id}` },
  ventas: { ic: 'cart', crear: 'registró', href: () => '' },
  compras: { ic: 'box', crear: 'registró', href: () => '' },
  stock: { ic: 'box', crear: 'cargó', href: (r) => `#/stock/${r.id}` }
};

const cliente = (id) => fullName(getRaw('clientes', id));

function queEs(entity, r, n) {
  switch (entity) {
    case 'agenda': return n > 1 ? `${n} turnos de ${cliente(r.cliente_id)} (desde el ${fdate(r.fecha)})` : `el turno de ${cliente(r.cliente_id)} del ${fdate(r.fecha)}${r.hora ? ` a las ${r.hora} h` : ''}`;
    case 'visitas': return `la visita de ${tipoInfo(r.tipo).label.toLowerCase()} a ${cliente(r.cliente_id)} del ${fdate(r.fecha)}`;
    case 'trabajos': return `el trabajo de ${tipoInfo(r.tipo || 'vaciado').label.toLowerCase()} de ${cliente(r.cliente_id)}`;
    case 'clientes': return `el cliente ${fullName(r)}`;
    case 'piletas': return `la pileta ${r.nombre || ''} de ${cliente(r.cliente_id)}`.replace('  ', ' ');
    case 'ventas': return `la venta de ${r.producto || 'producto'}${r.cantidad !== '' ? ` (${num(r.cantidad)})` : ''} a ${cliente(r.cliente_id)}`;
    case 'compras': return `la compra de ${r.producto || 'producto'}${r.cantidad !== '' ? ` (${num(r.cantidad)})` : ''}`;
    case 'stock': return `el producto ${r.producto}`;
    default: return '';
  }
}

/** Cambios con autor, del más nuevo al más viejo. Los turnos de una misma serie guardados juntos van en una sola línea. */
function cambios() {
  const out = [];
  const grupos = new Map();
  for (const entity of Object.keys(ENTIDADES)) {
    for (const r of allRaw(entity)) {
      const quien = r.actualizado_por;
      if (!quien || !r.actualizado_en) continue;
      const accion = r.eliminado ? 'eliminó' : r.actualizado_en === r.creado_en ? ENTIDADES[entity].crear : 'editó';
      const key = entity === 'agenda' && r.serie_id ? `${r.serie_id}|${accion}|${quien}|${r.actualizado_en.slice(0, 16)}` : `${entity}|${r.id}`;
      const g = grupos.get(key);
      if (g) {
        g.n += 1;
        if (r.fecha < g.r.fecha) g.r = r; // se muestra desde el primer turno
        continue;
      }
      const item = { entity, r, quien, accion, t: r.actualizado_en, n: 1 };
      grupos.set(key, item);
      out.push(item);
    }
  }
  return out.sort((a, b) => b.t.localeCompare(a.t)).slice(0, LIMITE);
}

export default async function actividad(root, ctx) {
  let persona = ctx.query.persona || '';

  function render() {
    const todos = cambios();
    const personas = [...new Set(todos.map((c) => c.quien))].sort((a, b) => a.localeCompare(b, 'es'));
    const lista = todos.filter((c) => !persona || c.quien === persona);
    const yo = usuarioActual();
    let dia = '';
    mount(root, html`
      ${pageHead('Actividad', 'Quién agendó, registró o editó cada cosa')}
      ${personas.length > 1 ? html`<div class="chips" style="margin-bottom:16px">${[['', 'Todos'], ...personas.map((p) => [p, p === yo ? `${p} (vos)` : p])].map(([k, l]) => html`<button type="button" class="chip" data-p="${k}" aria-pressed="${k === persona}">${l}</button>`)}</div>` : ''}
      ${lista.length ? html`<div class="list">${lista.map((c) => {
        const p = nowParts(new Date(c.t));
        const cab = p.date !== dia ? (dia = p.date, html`<p class="fieldset-title" style="margin:16px 0 6px">${p.date === today() ? 'Hoy' : p.date === addDays(today(), -1) ? 'Ayer' : capFirst(longDate(p.date))}</p>`) : '';
        const def = ENTIDADES[c.entity];
        const href = c.r.eliminado ? '' : def.href(c.r);
        const cuerpo = html`<span class="avatar">${icon(def.ic)}</span>
          <div class="li-main"><div class="li-title"><strong>${c.quien}</strong> ${c.accion} ${queEs(c.entity, c.r, c.n)}</div><div class="li-sub">${p.time} h</div></div>
          ${href ? icon('chevron', 'li-chevron') : ''}`;
        return html`${cab}${href ? html`<a class="list-item" href="${href}">${cuerpo}</a>` : html`<div class="list-item">${cuerpo}</div>`}`;
      })}</div>
      <p class="xsmall muted" style="margin-top:16px">Se muestra el último cambio de cada cosa (hasta ${LIMITE}). Lo cargado antes de que hubiera varios usuarios no tiene autor.</p>`
        : emptyState({ ic: 'users', title: 'Sin actividad registrada', text: 'Acá vas a ver quién agenda, registra o edita cada cosa a partir de ahora.' })}`);
  }

  on(root, 'click', '[data-p]', (e, b) => { persona = b.dataset.p; render(); });
  render();
  ctx.onChange(() => render());
}
