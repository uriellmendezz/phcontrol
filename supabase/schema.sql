-- =====================================================================
-- Pulcro Piletas · esquema de Supabase
-- Pegalo completo en Supabase → SQL Editor → New query → Run.
-- Es seguro correrlo más de una vez (no pisa datos).
-- Generado a partir de js/data/schema.js: si agregás un campo a la app, agregalo acá también
-- (alter table … add column …) ANTES de publicar la app nueva.
-- =====================================================================

-- Trigger común "el último en escribir gana":
--  * INSERT: marca servidor_en (el cursor con el que cada dispositivo baja los cambios).
--  * UPDATE: si lo que llega es igual o más viejo (actualizado_en) que lo guardado, se ignora
--    (la fila no se escribe); si es más nuevo, se guarda y se actualiza servidor_en.
-- OJO: si editás una fila a mano en el Table Editor, poné también en actualizado_en la fecha y hora
-- de ahora en formato ISO (por ejemplo 2026-12-05T15:30:00.000Z); si no, el cambio se ignora.
create or replace function public.phc_ultimo_gana() returns trigger
language plpgsql as $fn$
begin
  if tg_op = 'UPDATE' and new.actualizado_en <= old.actualizado_en then
    return null;
  end if;
  new.servidor_en := clock_timestamp();
  return new;
end
$fn$;

-- ---------- clientes ----------
create table if not exists public.clientes (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  nombre text not null default '',
  apellido text not null default '',
  telefono text not null default '',
  email text not null default '',
  direccion text not null default '',
  barrio text not null default '',
  lat numeric,
  lng numeric,
  maps_url text not null default '',
  notas text not null default '',
  tarifa_tipo text not null default '',
  tarifa_monto numeric,
  estado text not null default '',
  enchufe_foto text not null default '',
  enchufe_ubicacion text not null default '',
  casa_foto text not null default '',
  constraint clientes_tarifa_tipo_ck check (tarifa_tipo in ('visita', 'abono', '')),
  constraint clientes_estado_ck check (estado in ('activo', 'inactivo', 'borrador', '')),
  constraint clientes_lat_ck check (lat is null or lat between -90 and 90),
  constraint clientes_lng_ck check (lng is null or lng between -180 and 180),
  constraint clientes_tarifa_monto_ck check (tarifa_monto is null or tarifa_monto >= 0)
);
create index if not exists clientes_servidor_en_idx on public.clientes (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.clientes;
create trigger phc_ultimo_gana before insert or update on public.clientes
  for each row execute function public.phc_ultimo_gana();
alter table public.clientes enable row level security;
drop policy if exists "usuario autenticado" on public.clientes;
create policy "usuario autenticado" on public.clientes for all to authenticated using (true) with check (true);

-- ---------- piletas ----------
create table if not exists public.piletas (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  cliente_id text not null default '',
  nombre text not null default '',
  m3 numeric,
  largo numeric,
  ancho numeric,
  profundidad numeric,
  forma text not null default '',
  material text not null default '',
  bomba_tiene text not null default '',
  bomba text not null default '',
  filtro_tiene text not null default '',
  filtro text not null default '',
  filtro_arena text not null default '',
  cloracion text not null default '',
  foto text not null default '',
  notas text not null default '',
  constraint piletas_bomba_tiene_ck check (bomba_tiene in ('si', 'no', '')),
  constraint piletas_filtro_tiene_ck check (filtro_tiene in ('si', 'no', '')),
  constraint piletas_m3_ck check (m3 is null or m3 between 0 and 10000),
  constraint piletas_largo_ck check (largo is null or largo between 0 and 200),
  constraint piletas_ancho_ck check (ancho is null or ancho between 0 and 200),
  constraint piletas_profundidad_ck check (profundidad is null or profundidad between 0 and 20)
);
create index if not exists piletas_servidor_en_idx on public.piletas (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.piletas;
create trigger phc_ultimo_gana before insert or update on public.piletas
  for each row execute function public.phc_ultimo_gana();
alter table public.piletas enable row level security;
drop policy if exists "usuario autenticado" on public.piletas;
create policy "usuario autenticado" on public.piletas for all to authenticated using (true) with check (true);

-- ---------- visitas ----------
create table if not exists public.visitas (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  cliente_id text not null default '',
  pileta_id text not null default '',
  agenda_id text not null default '',
  tipo text not null default '',
  trabajo_id text not null default '',
  fecha date,
  hora text,
  ph numeric,
  cloro numeric,
  alcalinidad numeric,
  estabilizante numeric,
  productos jsonb,
  foto_antes text not null default '',
  foto_despues text not null default '',
  observaciones text not null default '',
  monto numeric,
  estado_pago text not null default '',
  constraint visitas_tipo_ck check (tipo in ('vaciado', 'agua_verde', 'inspeccion', 'quimicos', '')),
  constraint visitas_estado_pago_ck check (estado_pago in ('pagado', 'pendiente', 'sin_cargo', '')),
  constraint visitas_ph_ck check (ph is null or ph between 0 and 14),
  constraint visitas_cloro_ck check (cloro is null or cloro between 0 and 50),
  constraint visitas_alcalinidad_ck check (alcalinidad is null or alcalinidad between 0 and 1000),
  constraint visitas_estabilizante_ck check (estabilizante is null or estabilizante between 0 and 1000),
  constraint visitas_monto_ck check (monto is null or monto >= 0)
);
create index if not exists visitas_servidor_en_idx on public.visitas (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.visitas;
create trigger phc_ultimo_gana before insert or update on public.visitas
  for each row execute function public.phc_ultimo_gana();
alter table public.visitas enable row level security;
drop policy if exists "usuario autenticado" on public.visitas;
create policy "usuario autenticado" on public.visitas for all to authenticated using (true) with check (true);

-- ---------- agenda ----------
create table if not exists public.agenda (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  cliente_id text not null default '',
  pileta_id text not null default '',
  serie_id text not null default '',
  visita_id text not null default '',
  tipo text not null default '',
  trabajo_id text not null default '',
  fecha date,
  hora text,
  duracion numeric,
  recurrencia text not null default '',
  estado text not null default '',
  notas text not null default '',
  monto numeric,
  estado_pago text not null default '',
  constraint agenda_tipo_ck check (tipo in ('vaciado', 'agua_verde', 'inspeccion', 'quimicos', '')),
  constraint agenda_recurrencia_ck check (recurrencia in ('unica', 'semanal', 'quincenal', 'mensual', '')),
  constraint agenda_estado_ck check (estado in ('pendiente', 'hecha', 'cancelada', 'reprogramada', '')),
  constraint agenda_duracion_ck check (duracion is null or duracion between 5 and 600),
  constraint agenda_monto_ck check (monto is null or monto >= 0),
  constraint agenda_estado_pago_ck check (estado_pago in ('pendiente', 'pagado', ''))
);
create index if not exists agenda_servidor_en_idx on public.agenda (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.agenda;
create trigger phc_ultimo_gana before insert or update on public.agenda
  for each row execute function public.phc_ultimo_gana();
alter table public.agenda enable row level security;
drop policy if exists "usuario autenticado" on public.agenda;
create policy "usuario autenticado" on public.agenda for all to authenticated using (true) with check (true);

-- ---------- trabajos ----------
create table if not exists public.trabajos (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  cliente_id text not null default '',
  pileta_id text not null default '',
  tipo text not null default '',
  fecha date,
  fecha_fin date,
  monto numeric,
  estado text not null default '',
  estado_pago text not null default '',
  fecha_pago date,
  constraint trabajos_tipo_ck check (tipo in ('vaciado', 'agua_verde', '')),
  constraint trabajos_estado_ck check (estado in ('en_curso', 'terminado', '')),
  constraint trabajos_estado_pago_ck check (estado_pago in ('pagado', 'pendiente', '')),
  constraint trabajos_monto_ck check (monto is null or monto >= 0)
);
create index if not exists trabajos_servidor_en_idx on public.trabajos (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.trabajos;
create trigger phc_ultimo_gana before insert or update on public.trabajos
  for each row execute function public.phc_ultimo_gana();
alter table public.trabajos enable row level security;
drop policy if exists "usuario autenticado" on public.trabajos;
create policy "usuario autenticado" on public.trabajos for all to authenticated using (true) with check (true);

-- ---------- stock ----------
create table if not exists public.stock (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  producto text not null default '',
  tipo text not null default '',
  unidad text not null default '',
  cantidad numeric,
  umbral numeric,
  costo numeric,
  precio numeric,
  modo text not null default '',
  parametro text not null default '',
  sentido text not null default '',
  conc_valor numeric,
  conc_unidad text not null default '',
  dosis_cant numeric,
  dosis_m3 numeric,
  dosis_efecto numeric,
  dosis_choque numeric,
  notas text not null default '',
  constraint stock_umbral_ck check (umbral is null or umbral >= 0),
  constraint stock_costo_ck check (costo is null or costo >= 0),
  constraint stock_precio_ck check (precio is null or precio >= 0),
  constraint stock_conc_valor_ck check (conc_valor is null or conc_valor >= 0),
  constraint stock_dosis_cant_ck check (dosis_cant is null or dosis_cant >= 0),
  constraint stock_dosis_m3_ck check (dosis_m3 is null or dosis_m3 >= 0),
  constraint stock_dosis_efecto_ck check (dosis_efecto is null or dosis_efecto >= 0),
  constraint stock_dosis_choque_ck check (dosis_choque is null or dosis_choque >= 0)
);
create index if not exists stock_servidor_en_idx on public.stock (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.stock;
create trigger phc_ultimo_gana before insert or update on public.stock
  for each row execute function public.phc_ultimo_gana();
alter table public.stock enable row level security;
drop policy if exists "usuario autenticado" on public.stock;
create policy "usuario autenticado" on public.stock for all to authenticated using (true) with check (true);

-- ---------- ventas ----------
create table if not exists public.ventas (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  fecha date,
  cliente_id text not null default '',
  producto_id text not null default '',
  producto text not null default '',
  cantidad numeric,
  monto numeric,
  estado_pago text not null default '',
  constraint ventas_estado_pago_ck check (estado_pago in ('pagado', 'pendiente', '')),
  constraint ventas_cantidad_ck check (cantidad is null or cantidad >= 0),
  constraint ventas_monto_ck check (monto is null or monto >= 0)
);
create index if not exists ventas_servidor_en_idx on public.ventas (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.ventas;
create trigger phc_ultimo_gana before insert or update on public.ventas
  for each row execute function public.phc_ultimo_gana();
alter table public.ventas enable row level security;
drop policy if exists "usuario autenticado" on public.ventas;
create policy "usuario autenticado" on public.ventas for all to authenticated using (true) with check (true);

-- ---------- compras ----------
create table if not exists public.compras (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  fecha date,
  producto_id text not null default '',
  producto text not null default '',
  cantidad numeric,
  costo_total numeric,
  visita_id text not null default '',
  trabajo_id text not null default '',
  constraint compras_cantidad_ck check (cantidad is null or cantidad >= 0),
  constraint compras_costo_total_ck check (costo_total is null or costo_total >= 0)
);
create index if not exists compras_servidor_en_idx on public.compras (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.compras;
create trigger phc_ultimo_gana before insert or update on public.compras
  for each row execute function public.phc_ultimo_gana();
alter table public.compras enable row level security;
drop policy if exists "usuario autenticado" on public.compras;
create policy "usuario autenticado" on public.compras for all to authenticated using (true) with check (true);

-- ---------- config ----------
create table if not exists public.config (
  id text primary key,
  creado_en text not null default '',
  actualizado_en text not null default '',
  servidor_en timestamptz not null default clock_timestamp(),
  eliminado boolean not null default false,
  valor jsonb
);
create index if not exists config_servidor_en_idx on public.config (servidor_en, id);
drop trigger if exists phc_ultimo_gana on public.config;
create trigger phc_ultimo_gana before insert or update on public.config
  for each row execute function public.phc_ultimo_gana();
alter table public.config enable row level security;
drop policy if exists "usuario autenticado" on public.config;
create policy "usuario autenticado" on public.config for all to authenticated using (true) with check (true);

-- ---------- Realtime: los otros dispositivos se enteran al instante ----------
do $rt$
declare t text;
begin
  foreach t in array array['clientes', 'piletas', 'visitas', 'agenda', 'trabajos', 'stock', 'ventas', 'compras', 'config'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end
$rt$;

-- ---------- Fotos: bucket privado, solo con sesión ----------
insert into storage.buckets (id, name, public) values ('fotos', 'fotos', false)
  on conflict (id) do nothing;
drop policy if exists "fotos: usuario autenticado" on storage.objects;
create policy "fotos: usuario autenticado" on storage.objects for all to authenticated
  using (bucket_id = 'fotos') with check (bucket_id = 'fotos');

-- ---------- Actualizaciones para bases creadas con una versión anterior de este archivo ----------
-- (Si corrés este archivo sobre una base que ya existía, esto agrega lo nuevo sin tocar tus datos.)

-- Trabajos: tipo (vaciado o recuperación de agua verde). Los anteriores quedan con '' y se tratan como vaciados.
alter table public.trabajos add column if not exists tipo text not null default '';
alter table public.trabajos drop constraint if exists trabajos_tipo_ck;
alter table public.trabajos add constraint trabajos_tipo_ck check (tipo in ('vaciado', 'agua_verde', ''));

-- Visitas y agenda: aceptan el tipo agua_verde.
alter table public.visitas drop constraint if exists visitas_tipo_ck;
alter table public.visitas add constraint visitas_tipo_ck check (tipo in ('vaciado', 'agua_verde', 'inspeccion', 'quimicos', ''));
alter table public.agenda drop constraint if exists agenda_tipo_ck;
alter table public.agenda add constraint agenda_tipo_ck check (tipo in ('vaciado', 'agua_verde', 'inspeccion', 'quimicos', ''));

-- Clientes: foto del enchufe a usar y dónde está en la casa.
alter table public.clientes add column if not exists enchufe_foto text not null default '';
alter table public.clientes add column if not exists enchufe_ubicacion text not null default '';

-- Clientes: foto de la casa (fachada), para reconocerla al llegar.
alter table public.clientes add column if not exists casa_foto text not null default '';

-- Compras: las hechas para una visita de mantenimiento o para un trabajo (vaciado, agua verde).
-- Las reposiciones de stock quedan con los dos vacíos.
alter table public.compras add column if not exists visita_id text not null default '';
alter table public.compras add column if not exists trabajo_id text not null default '';

-- Agenda: costo del turno y si ya lo pagaron. Un turno con costo cuenta como saldo pendiente
-- desde que se agenda (de una serie, solo los vencidos y el próximo) hasta que se registra la visita.
alter table public.agenda add column if not exists monto numeric;
alter table public.agenda add column if not exists estado_pago text not null default '';
alter table public.agenda drop constraint if exists agenda_monto_ck;
alter table public.agenda add constraint agenda_monto_ck check (monto is null or monto >= 0);
alter table public.agenda drop constraint if exists agenda_estado_pago_ck;
alter table public.agenda add constraint agenda_estado_pago_ck check (estado_pago in ('pendiente', 'pagado', ''));

-- Varios usuarios: quién creó y quién modificó por última vez cada registro (el nombre del usuario,
-- que sale de user_metadata.nombre). Correlo ANTES de publicar la versión de la app que los usa.
do $autor$
declare t text;
begin
  foreach t in array array['clientes', 'piletas', 'visitas', 'agenda', 'trabajos', 'stock', 'ventas', 'compras', 'config'] loop
    execute format('alter table public.%I add column if not exists creado_por text not null default %L', t, '');
    execute format('alter table public.%I add column if not exists actualizado_por text not null default %L', t, '');
  end loop;
end
$autor$;
