-- =====================================================================
-- Pulcro Piletas · Google Calendar (opcional)
-- Pegalo en Supabase → SQL Editor → New query → Run, DESPUÉS de schema.sql y de publicar
-- la Edge Function gcal-sync (ver README, sección 2.9). Es seguro correrlo más de una vez.
--
-- Antes de correrlo, guardá en el Vault la dirección de la función y el secreto del webhook
-- (el mismo valor que pusiste en GCAL_WEBHOOK_SECRET), en una consulta aparte:
--   select vault.create_secret('https://TU-PROYECTO.supabase.co/functions/v1/gcal-sync', 'gcal_url');
--   select vault.create_secret('EL-SECRETO', 'gcal_secret');
-- (Si ya existían y querés cambiarlos:
--   select vault.update_secret((select id from vault.secrets where name = 'gcal_secret'), 'NUEVO');)
-- Nada secreto queda escrito en este archivo, que es público.
-- =====================================================================

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Qué turno tiene evento en Google y con qué contenido (hash). Solo la usa la función (service_role):
-- RLS activo y sin políticas = la app no la ve.
create table if not exists public.gcal_eventos (
  agenda_id text primary key,
  hash text not null,
  sincronizado_en timestamptz not null default now()
);
alter table public.gcal_eventos enable row level security;

-- Avisa a la función (en segundo plano: no frena ni rompe el guardado si falla).
create or replace function public.gcal_avisar(cuerpo jsonb) returns void
language plpgsql security definer set search_path = public as $fn$
declare
  u text;
  s text;
begin
  select decrypted_secret into u from vault.decrypted_secrets where name = 'gcal_url';
  select decrypted_secret into s from vault.decrypted_secrets where name = 'gcal_secret';
  if u is null or s is null then return; end if;
  perform net.http_post(
    url := u,
    body := cuerpo,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-gcal-secret', s),
    timeout_milliseconds := 5000
  );
exception when others then
  raise warning 'gcal_avisar: %', sqlerrm;
end
$fn$;
revoke execute on function public.gcal_avisar(jsonb) from public, anon, authenticated;

-- ---------- agenda: cada alta o cambio de turnos ----------
-- (Las filas viejas que descarta el trigger "el último gana" no llegan acá.)
create or replace function public.gcal_agenda_cambio() returns trigger
language plpgsql security definer set search_path = public as $fn$
declare ids jsonb;
begin
  select coalesce(jsonb_agg(id), '[]'::jsonb) into ids from nuevas;
  if jsonb_array_length(ids) > 0 then
    perform public.gcal_avisar(jsonb_build_object('ids', ids));
  end if;
  return null;
end
$fn$;
drop trigger if exists gcal_agenda_ins on public.agenda;
create trigger gcal_agenda_ins after insert on public.agenda
  referencing new table as nuevas for each statement execute function public.gcal_agenda_cambio();
drop trigger if exists gcal_agenda_upd on public.agenda;
create trigger gcal_agenda_upd after update on public.agenda
  referencing new table as nuevas for each statement execute function public.gcal_agenda_cambio();

-- ---------- clientes: nombre, dirección o teléfono cambian el texto de sus eventos ----------
create or replace function public.gcal_clientes_cambio() returns trigger
language plpgsql security definer set search_path = public as $fn$
declare ids jsonb;
begin
  select coalesce(jsonb_agg(n.id), '[]'::jsonb) into ids
  from nuevas n join viejas v on v.id = n.id
  where (n.nombre, n.apellido, n.telefono, n.direccion, n.barrio, n.maps_url, n.eliminado)
        is distinct from (v.nombre, v.apellido, v.telefono, v.direccion, v.barrio, v.maps_url, v.eliminado);
  if jsonb_array_length(ids) > 0 then
    perform public.gcal_avisar(jsonb_build_object('clientes', ids));
  end if;
  return null;
end
$fn$;
drop trigger if exists gcal_clientes_upd on public.clientes;
create trigger gcal_clientes_upd after update on public.clientes
  referencing old table as viejas new table as nuevas for each statement execute function public.gcal_clientes_cambio();

-- ---------- config: los recordatorios se eligen en Ajustes ----------
create or replace function public.gcal_config_cambio() returns trigger
language plpgsql security definer set search_path = public as $fn$
begin
  if exists (
    select 1 from nuevas n left join viejas v on v.id = n.id
    where n.id = 'app' and (n.valor -> 'gcal') is distinct from (v.valor -> 'gcal')
  ) then
    perform public.gcal_avisar('{"todo": true}'::jsonb);
  end if;
  return null;
end
$fn$;
drop trigger if exists gcal_config_upd on public.config;
create trigger gcal_config_upd after update on public.config
  referencing old table as viejas new table as nuevas for each statement execute function public.gcal_config_cambio();

-- ---------- Cada 30 minutos: repasa todo (si un aviso se perdió, lo arregla acá) ----------
select cron.schedule('gcal-repasar', '*/30 * * * *', $cron$select public.gcal_avisar('{"todo": true}'::jsonb)$cron$);
