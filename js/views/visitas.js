import { html, mount, on, debounce } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHead, emptyState, rangeStatus } from '../ui/components.js';
import { all, get, clientes, byDateDesc, byDateAsc, turnosPorCobrar } from '../data/store.js';
import { settings } from '../data/settings.js';
import { fdate, fullName, money, num, monthTitle } from '../util/format.js';
import { TIPOS, tipoCorto, porCobrar, estadoTrabajo, esTrabajo, tipoDeTrabajo, etiquetaVisita } from '../domain/trabajos.js';

const PAGO = { pagado: ['Pagado', 'ok'], pendiente: ['Pendiente', 'danger'], sin_cargo: ['Sin cargo', ''] };

export default async function visitas(root, ctx) {
  const f = { cliente: ctx.query.cliente || '', desde: ctx.query.desde || '', hasta: ctx.query.hasta || '', pago: ctx.query.pago || '', tipo: ctx.query.tipo || '' };
  // En el filtro, mantenimiento (tipo vacío) necesita un valor propio para distinguirlo de "todos".
  const FILTRO_TIPOS = [['', 'Todo tipo'], ...Object.keys(TIPOS).map((k) => [k || 'mantenimiento', tipoCorto(k)])];

  function list() {
    return all('visitas')
      .filter((v) => !f.cliente || v.cliente_id === f.cliente)
      .filter((v) => !f.desde || v.fecha >= f.desde)
      .filter((v) => !f.hasta || v.fecha <= f.hasta)
      .filter((v) => !f.pago || v.estado_pago === f.pago)
      .filter((v) => !f.tipo || (v.tipo || 'mantenimiento') === f.tipo)
      .sort(byDateDesc);
  }

  /** Los trabajos (vaciado, agua verde) se cobran aparte: se muestran al filtrar por su tipo o por estado de pago. */
  function listTrabajos() {
    if (!esTrabajo(f.tipo) && !(f.pago && !f.tipo)) return [];
    return all('trabajos')
      .filter((t) => !f.tipo || tipoDeTrabajo(t) === f.tipo)
      .filter((t) => !f.cliente || t.cliente_id === f.cliente)
      .filter((t) => !f.desde || t.fecha >= f.desde)
      .filter((t) => !f.hasta || t.fecha <= f.hasta)
      .filter((t) => !f.pago || (f.pago === 'pendiente' ? porCobrar(t) : t.estado_pago === 'pagado'))
      .sort(byDateDesc);
  }

  /** Turnos agendados con costo que todavía no se registraron: se muestran entre los pendientes de cobro. */
  function listTurnos() {
    if (f.pago !== 'pendiente' || esTrabajo(f.tipo)) return [];
    return turnosPorCobrar(f.cliente || undefined)
      .filter((a) => !f.desde || a.fecha >= f.desde)
      .filter((a) => !f.hasta || a.fecha <= f.hasta)
      .filter((a) => !f.tipo || (a.tipo || 'mantenimiento') === f.tipo)
      .sort(byDateAsc);
  }

  function turnosBlock(turnos) {
    if (!turnos.length) return '';
    return html`<h3 class="list-month">Agendadas sin registrar · ${money(turnos.reduce((s, a) => s + (Number(a.monto) || 0), 0))}</h3>
      <div class="list" style="margin-bottom:16px">${turnos.map((a) => html`<a class="list-item" href="#/agenda/${a.id}">
        <div class="li-main"><div class="li-title">${fullName(get('clientes', a.cliente_id))}</div><div class="li-sub">${tipoCorto(a.tipo)} · ${fdate(a.fecha)}${a.hora ? ` · ${a.hora}` : ''}</div></div>
        <div class="right"><div class="strong mono">${money(a.monto)}</div><span class="badge info">Agendada</span></div>
      </a>`)}</div>`;
  }

  function trabajosBlock(trabajos) {
    if (!trabajos.length) return '';
    return html`<h3 class="list-month">Trabajos · ${money(trabajos.reduce((s, t) => s + (Number(t.monto) || 0), 0))}</h3>
      <div class="list" style="margin-bottom:16px">${trabajos.map((t) => html`<a class="list-item" href="#/trabajos/${t.id}">
        <div class="li-main"><div class="li-title">${fullName(get('clientes', t.cliente_id))}</div><div class="li-sub">${tipoCorto(tipoDeTrabajo(t))} · desde el ${fdate(t.fecha)}</div></div>
        <div class="right"><div class="strong mono">${t.monto !== '' ? money(t.monto) : ''}</div><span class="badge ${estadoTrabajo(t).badge}">${estadoTrabajo(t).label}</span></div>
      </a>`)}</div>`;
  }

  function renderList() {
    const items = list();
    const rangos = settings().rangos;
    const box = root.querySelector('#vis-list');
    const trabajos = listTrabajos();
    const turnos = listTurnos();
    if (!items.length) {
      mount(box, trabajos.length || turnos.length ? html`${trabajosBlock(trabajos)}${turnosBlock(turnos)}` : emptyState({ ic: 'tube', title: 'No hay visitas', text: Object.values(f).some(Boolean) ? 'Probá cambiando los filtros.' : 'Registrá tu primera visita.', action: { label: 'Registrar visita', href: '#/visitas/nueva', icon: 'plus' } }));
      return;
    }
    const total = items.reduce((s, v) => s + (Number(v.monto) || 0), 0);
    let lastMonth = '';
    mount(box, html`
      ${trabajosBlock(trabajos)}
      ${turnosBlock(turnos)}
      <p class="small muted" style="margin-bottom:8px">${items.length} visita${items.length > 1 ? 's' : ''} · ${money(total)}</p>
      <div class="list">${items.map((v) => {
        const m = v.fecha.slice(0, 7);
        const head = m !== lastMonth ? html`<h3 class="list-month">${monthTitle(v.fecha)}</h3>` : '';
        lastMonth = m;
        const c = get('clientes', v.cliente_id);
        const ph = rangeStatus(v.ph, rangos.ph);
        const cl = rangeStatus(v.cloro, rangos.cloro);
        const [pl, pc] = PAGO[v.estado_pago] || ['—', ''];
        return html`${head}<a class="list-item" href="#/visitas/${v.id}">
          <div class="li-main">
            <div class="li-title">${fullName(c)}</div>
            <div class="li-sub">${fdate(v.fecha)}${v.hora ? ` · ${v.hora}` : ''}</div>
            <div class="row" style="gap:6px;margin-top:6px">
              ${v.tipo ? html`<span class="badge ${esTrabajo(v.tipo) ? 'warn' : 'info'}">${tipoCorto(v.tipo)}</span>` : ''}
              ${esTrabajo(v.tipo) && etiquetaVisita(v.trabajo_id, { kind: 'visita', id: v.id }) ? html`<span class="badge">${etiquetaVisita(v.trabajo_id, { kind: 'visita', id: v.id })}</span>` : ''}
              ${v.ph !== '' ? html`<span class="badge ${ph}">pH ${num(v.ph)}</span>` : ''}
              ${v.cloro !== '' ? html`<span class="badge ${cl}">Cl ${num(v.cloro)}</span>` : ''}
            </div>
          </div>
          <div class="right"><div class="strong mono">${v.monto !== '' ? money(v.monto) : ''}</div>${esTrabajo(v.tipo) ? '' : html`<span class="badge ${pc}">${pl}</span>`}</div>
        </a>`;
      })}</div>`);
  }

  mount(root, html`
    ${pageHead('Visitas', 'Historial de registros', html`<a class="btn btn-sm" href="#/visitas/nueva">${icon('plus')}Nueva</a>`)}
    <form class="card stack" id="vis-filters" onsubmit="return false">
      <div class="field"><label for="f-cli">Cliente</label>
        <select class="select" id="f-cli" name="cliente"><option value="">Todos</option>${clientes().map((c) => html`<option value="${c.id}" ${c.id === f.cliente ? 'selected' : ''}>${fullName(c)}</option>`)}</select></div>
      <div class="grid-2">
        <div class="field"><label for="f-desde">Desde</label><input class="input" type="date" id="f-desde" name="desde" value="${f.desde}"></div>
        <div class="field"><label for="f-hasta">Hasta</label><input class="input" type="date" id="f-hasta" name="hasta" value="${f.hasta}"></div>
      </div>
      <div class="chips" role="group" aria-label="Tipo de trabajo">
        ${FILTRO_TIPOS.map(([k, l]) => html`<button type="button" class="chip" data-tipo="${k}" aria-pressed="${f.tipo === k}">${l}</button>`)}
      </div>
      <div class="chips" role="group" aria-label="Estado de pago">
        ${[['', 'Todas'], ['pendiente', 'Pendientes de cobro'], ['pagado', 'Pagadas']].map(([k, l]) => html`<button type="button" class="chip" data-pago="${k}" aria-pressed="${f.pago === k}">${l}</button>`)}
      </div>
    </form>
    <div id="vis-list" style="margin-top:16px"></div>`);

  const update = debounce(() => {
    const form = root.querySelector('#vis-filters');
    f.cliente = form.cliente.value; f.desde = form.desde.value; f.hasta = form.hasta.value;
    renderList();
  }, 120);
  root.querySelector('#vis-filters').addEventListener('input', update);
  on(root, 'click', '[data-pago]', (e, b) => {
    f.pago = b.dataset.pago;
    root.querySelectorAll('[data-pago]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderList();
  });
  on(root, 'click', '[data-tipo]', (e, b) => {
    f.tipo = b.dataset.tipo;
    root.querySelectorAll('[data-tipo]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    renderList();
  });
  renderList();
  ctx.onChange(renderList, ['visitas', 'clientes', 'trabajos', 'agenda', '*']);
}
