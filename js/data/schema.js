/**
 * Esquema del lado cliente. Debe coincidir con las tablas de supabase/schema.sql
 * (cada entidad es una tabla con su mismo nombre). `sheet` es solo la etiqueta que se muestra y
 * el nombre de las hojas del backup CSV. Tipos: s (texto), n (número), j (JSON), d (fecha AAAA-MM-DD), t (hora HH:MM).
 */
export const ENTITIES = {
  clientes: {
    sheet: 'Clientes',
    fields: { nombre: 's', apellido: 's', telefono: 's', email: 's', direccion: 's', barrio: 's', lat: 'n', lng: 'n', maps_url: 's', notas: 's', tarifa_tipo: 's', tarifa_monto: 'n', estado: 's', enchufe_foto: 's', enchufe_ubicacion: 's', casa_foto: 's' }
  },
  piletas: {
    sheet: 'Piletas',
    fields: { cliente_id: 's', nombre: 's', m3: 'n', largo: 'n', ancho: 'n', profundidad: 'n', forma: 's', material: 's', bomba_tiene: 's', bomba: 's', filtro_tiene: 's', filtro: 's', filtro_arena: 's', cloracion: 's', foto: 's', notas: 's' }
  },
  visitas: {
    sheet: 'Visitas',
    fields: { cliente_id: 's', pileta_id: 's', agenda_id: 's', tipo: 's', trabajo_id: 's', fecha: 'd', hora: 't', ph: 'n', cloro: 'n', alcalinidad: 'n', estabilizante: 'n', productos: 'j', foto_antes: 's', foto_despues: 's', observaciones: 's', monto: 'n', estado_pago: 's' }
  },
  agenda: {
    sheet: 'Agenda',
    fields: { cliente_id: 's', pileta_id: 's', serie_id: 's', visita_id: 's', tipo: 's', trabajo_id: 's', fecha: 'd', hora: 't', duracion: 'n', recurrencia: 's', estado: 's', notas: 's', monto: 'n', estado_pago: 's' }
  },
  trabajos: {
    sheet: 'Trabajos',
    fields: { cliente_id: 's', pileta_id: 's', tipo: 's', fecha: 'd', fecha_fin: 'd', monto: 'n', estado: 's', estado_pago: 's', fecha_pago: 'd' }
  },
  stock: {
    sheet: 'Stock',
    fields: { producto: 's', tipo: 's', unidad: 's', cantidad: 'n', umbral: 'n', costo: 'n', precio: 'n', modo: 's', parametro: 's', sentido: 's', conc_valor: 'n', conc_unidad: 's', dosis_cant: 'n', dosis_m3: 'n', dosis_efecto: 'n', dosis_choque: 'n', notas: 's' }
  },
  ventas: {
    sheet: 'Ventas',
    fields: { fecha: 'd', cliente_id: 's', producto_id: 's', producto: 's', cantidad: 'n', monto: 'n', estado_pago: 's' }
  },
  compras: {
    sheet: 'Compras',
    fields: { fecha: 'd', producto_id: 's', producto: 's', cantidad: 'n', costo_total: 'n', visita_id: 's', trabajo_id: 's' }
  },
  config: {
    sheet: 'Config',
    fields: { valor: 'j' }
  }
};

// Quién creó y quién modificó por última vez cada registro (nombre del usuario). Van en todas las tablas.
for (const def of Object.values(ENTITIES)) Object.assign(def.fields, { creado_por: 's', actualizado_por: 's' });

export const META_FIELDS =['id', 'creado_en', 'actualizado_en', 'servidor_en', 'eliminado'];
export const SHEET_TO_ENTITY = Object.fromEntries(Object.entries(ENTITIES).map(([k, v]) => [v.sheet, k]));

/** Normaliza un registro (por ejemplo, el que viene del servidor o de una hoja vieja, donde todo es texto). */
export function normalize(entity, rec) {
  const def = ENTITIES[entity];
  const out = { ...rec };
  for (const [f, t] of Object.entries(def.fields)) {
    let v = rec[f];
    if (v === undefined || v === null) v = '';
    if (t === 'n') out[f] = v === '' ? '' : (isNaN(Number(String(v).replace(',', '.'))) ? '' : Number(String(v).replace(',', '.')));
    else if (t === 'j') {
      if (typeof v === 'string' && v !== '') { try { out[f] = JSON.parse(v); } catch { out[f] = null; } }
      else out[f] = v === '' ? null : v;
    } else if (t === 't') {
      // Sheets a veces devuelve una hora como fecha (1899-12-30): solo se acepta HH:MM.
      const m = String(v).match(/^(\d{1,2}):(\d{2})/);
      out[f] = m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
    } else if (t === 'd') {
      const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
      out[f] = m && Number(m[1]) >= 2000 ? m[0] : '';
    } else out[f] = String(v);
  }
  out.eliminado = rec.eliminado === true || rec.eliminado === 'TRUE' || rec.eliminado === 'true';
  return out;
}

/** Fila de Supabase → registro de la app (los vacíos vuelven a ser '' y servidor_en queda en ISO). */
export function fromRow(entity, row) {
  const out = normalize(entity, row);
  out.servidor_en = row.servidor_en ? new Date(row.servidor_en).toISOString() : '';
  return out;
}

/** Registro de la app → fila de Supabase ('' pasa a null en número, fecha y hora; servidor_en lo pone la base). */
export function toRow(entity, rec) {
  const def = ENTITIES[entity];
  const out = {
    id: rec.id,
    creado_en: rec.creado_en || '',
    actualizado_en: rec.actualizado_en || '',
    eliminado: !!rec.eliminado
  };
  for (const [f, t] of Object.entries(def.fields)) {
    const v = rec[f];
    const vacio = v === undefined || v === null || v === '';
    if (t === 's') out[f] = vacio ? '' : String(v);
    else out[f] = vacio ? null : v;
  }
  return out;
}

/** Prepara un registro para exportarlo (CSV de backup). */
export function serialize(entity, rec) {
  const def = ENTITIES[entity];
  const out = {};
  for (const f of META_FIELDS) if (rec[f] !== undefined) out[f] = rec[f];
  for (const [f, t] of Object.entries(def.fields)) {
    const v = rec[f];
    out[f] = t === 'j' ? (v === null || v === undefined || v === '' ? '' : JSON.stringify(v)) : (v ?? '');
  }
  return out;
}
