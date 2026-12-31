-- Tanda 1 de la migración de jugadores a ESPN (31/12/2026): enlace API-Football ↔ ESPN y lecturas para la app.
-- fut_enlace: partido de la API (fixture id) → partido de ESPN. fut_equipo: equipo de ESPN → equipo de la API.
-- fut_liga_api: liga de la API → competiciones de ESPN (una liga de la API puede ser varias en ESPN: fase previa, etc.).
create table if not exists fut_enlace (
  api_fixture_id bigint primary key,
  espn_id bigint not null,
  liga text,
  fecha timestamptz,
  creado timestamptz default now()
);
create index if not exists fut_enlace_espn on fut_enlace(espn_id);
create table if not exists fut_equipo (
  espn_id int primary key,
  api_id int,
  nombre text,
  veces int default 1,
  actualizado timestamptz default now()
);
create index if not exists fut_equipo_api on fut_equipo(api_id);
create table if not exists fut_liga_api (
  api_league_id int,
  slug text,
  veces int default 1,
  primary key (api_league_id, slug)
);
alter table fut_enlace enable row level security;
alter table fut_equipo enable row level security;
alter table fut_liga_api enable row level security;
drop index if exists fut_partido_api;

-- Escribe enlaces (con la clave). Un equipo de ESPN se queda con el equipo de la API que más veces coincidió.
create or replace function fut_enlazar(p_clave text, p_enlaces jsonb, p_equipos jsonb, p_ligas jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n1 int; n2 int; n3 int;
begin
  if not fut_clave_ok(p_clave) then raise exception 'clave'; end if;
  insert into fut_enlace(api_fixture_id, espn_id, liga, fecha)
    select (e->>'api')::bigint, (e->>'espn')::bigint, e->>'liga', (e->>'fecha')::timestamptz from jsonb_array_elements(coalesce(p_enlaces,'[]')) e
  on conflict (api_fixture_id) do update set espn_id = excluded.espn_id, liga = excluded.liga, fecha = excluded.fecha;
  get diagnostics n1 = row_count;
  insert into fut_equipo(espn_id, api_id, nombre)
    select distinct on ((e->>'espn')::int) (e->>'espn')::int, (e->>'api')::int, e->>'nombre' from jsonb_array_elements(coalesce(p_equipos,'[]')) e
  on conflict (espn_id) do update set
    veces = case when fut_equipo.api_id = excluded.api_id then fut_equipo.veces + 1 when fut_equipo.veces <= 1 then 1 else fut_equipo.veces - 1 end,
    api_id = case when fut_equipo.api_id = excluded.api_id or fut_equipo.veces <= 1 then excluded.api_id else fut_equipo.api_id end,
    nombre = coalesce(excluded.nombre, fut_equipo.nombre), actualizado = now();
  get diagnostics n2 = row_count;
  insert into fut_liga_api(api_league_id, slug)
    select distinct (e->>'api')::int, e->>'slug' from jsonb_array_elements(coalesce(p_ligas,'[]')) e
  on conflict (api_league_id, slug) do update set veces = fut_liga_api.veces + 1;
  get diagnostics n3 = row_count;
  return jsonb_build_object('enlaces', n1, 'equipos', n2, 'ligas', n3);
end $$;

-- Partidos de ESPN guardados en un rango (para enlazar con la lista de la API del mismo día).
create or replace function fut_partidos_rango(p_desde timestamptz, p_hasta timestamptz)
returns table(id bigint, liga text, fecha timestamptz, local_id int, visita_id int, local_nombre text, visita_nombre text, enlazado boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.liga, p.fecha, p.local_id, p.visita_id, p.local_nombre, p.visita_nombre,
         exists(select 1 from fut_enlace e where e.espn_id = p.id)
  from fut_partido p where p.fecha >= p_desde and p.fecha < p_hasta
$$;

-- Lo que la app necesita para el mapa: ligas y equipos ya enlazados.
create or replace function fut_mapa()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'ligas', (select coalesce(jsonb_object_agg(api_league_id, slugs), '{}') from
               (select api_league_id, jsonb_agg(slug order by veces desc) slugs from fut_liga_api group by api_league_id) x),
    'equipos', (select coalesce(jsonb_object_agg(espn_id, api_id), '{}') from fut_equipo where api_id is not null))
$$;

-- Filas de jugador de una lista de partidos (por id de la API).
create or replace function fut_lee_partidos(p_api_ids bigint[])
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'api', e.api_fixture_id, 'espn', p.id, 'liga', p.liga, 'fecha', p.fecha, 'completo', p.completo, 'cerrado', p.cerrado,
    'local_id', p.local_id, 'visita_id', p.visita_id, 'local_nombre', p.local_nombre, 'visita_nombre', p.visita_nombre,
    'jugadores', (select coalesce(jsonb_agg(to_jsonb(j) || jsonb_build_object('nombre', u.nombre, 'foto', u.foto, 'pos_hab', u.posicion)), '[]')
                  from fut_jp j left join fut_jugador u on u.id = j.jugador_id where j.partido_id = p.id))), '[]')
  from fut_enlace e join fut_partido p on p.id = e.espn_id
  where e.api_fixture_id = any(p_api_ids)
$$;

-- Últimos partidos de un equipo (por id de la API) con sus jugadores.
create or replace function fut_lee_equipo(p_api_team int, p_n int default 20, p_antes timestamptz default now())
returns jsonb language sql stable security definer set search_path = public as $$
  with eq as (select espn_id from fut_equipo where api_id = p_api_team),
  ps as (select p.* from fut_partido p
         where (p.local_id in (select espn_id from eq) or p.visita_id in (select espn_id from eq)) and p.fecha < p_antes
         order by p.fecha desc limit least(greatest(p_n, 1), 60))
  select coalesce(jsonb_agg(jsonb_build_object(
    'api', (select min(e.api_fixture_id) from fut_enlace e where e.espn_id = ps.id), 'espn', ps.id, 'liga', ps.liga, 'fecha', ps.fecha,
    'completo', ps.completo, 'local_id', ps.local_id, 'visita_id', ps.visita_id, 'local_nombre', ps.local_nombre, 'visita_nombre', ps.visita_nombre,
    'goles_local', ps.goles_local, 'goles_visita', ps.goles_visita,
    'jugadores', (select coalesce(jsonb_agg(to_jsonb(j) || jsonb_build_object('nombre', u.nombre, 'foto', u.foto, 'pos_hab', u.posicion)), '[]')
                  from fut_jp j left join fut_jugador u on u.id = j.jugador_id where j.partido_id = ps.id)) order by ps.fecha desc), '[]')
  from ps
$$;

-- Ficha de un jugador (id de ESPN): datos y sus últimos partidos.
create or replace function fut_lee_jugador(p_id int, p_n int default 60)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'jugador', (select to_jsonb(u) from fut_jugador u where u.id = p_id),
    'partidos', (select coalesce(jsonb_agg(x order by x.fecha desc), '[]') from (
       select j.*, p.liga, p.local_id, p.visita_id, p.local_nombre, p.visita_nombre, p.goles_local, p.goles_visita, p.temporada,
              (select min(e.api_fixture_id) from fut_enlace e where e.espn_id = p.id) api
       from fut_jp j join fut_partido p on p.id = j.partido_id
       where j.jugador_id = p_id order by j.fecha desc limit least(greatest(p_n, 1), 400)) x))
$$;

-- Buscador de jugadores por nombre (sin acentos).
create or replace function fut_buscar_jugador(p_q text, p_n int default 20)
returns table(id int, nombre text, posicion text, foto text)
language sql stable security definer set search_path = public as $$
  select u.id, u.nombre, u.posicion, u.foto from fut_jugador u
  where translate(lower(u.nombre), 'áéíóúàèìòùäëïöüñãõç', 'aeiouaeiouaeiounaoc') like '%' || translate(lower(p_q), 'áéíóúàèìòùäëïöüñãõç', 'aeiouaeiouaeiounaoc') || '%'
  order by u.actualizado desc limit least(greatest(p_n, 1), 50)
$$;

-- Plantel de un equipo según quién jugó en los últimos días (plpgsql con arrays: en SQL el planificador recorría fut_jp entero).
create or replace function fut_plantel(p_api_team int, p_dias int default 180)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_eq int[]; v_ps bigint[]; v_r jsonb;
begin
  select array_agg(espn_id) into v_eq from fut_equipo where api_id = p_api_team;
  if v_eq is null then return '[]'::jsonb; end if;
  select array_agg(p.id) into v_ps from fut_partido p
   where (p.local_id = any(v_eq) or p.visita_id = any(v_eq)) and p.fecha > now() - make_interval(days => p_dias);
  if v_ps is null then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(x order by x.partidos desc), '[]') into v_r from (
    select j.jugador_id id, u.nombre, u.foto, u.posicion, count(*) partidos, max(j.fecha) ultimo,
           count(*) filter (where j.titular) titular
    from fut_jp j join fut_jugador u on u.id = j.jugador_id
    where j.partido_id = any(v_ps) and j.equipo_id = any(v_eq)
    group by j.jugador_id, u.nombre, u.foto, u.posicion) x;
  return v_r;
end $$;

-- Fotos de la API por nombre (las pone la app al ver un plantel).
create or replace function fut_fotos(p_clave text, p_fotos jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not fut_clave_ok(p_clave) then raise exception 'clave'; end if;
  update fut_jugador u set foto = f->>'foto', api_player_id = coalesce((f->>'api')::int, u.api_player_id)
  from jsonb_array_elements(p_fotos) f where u.id = (f->>'id')::int and u.foto is distinct from f->>'foto';
  get diagnostics n = row_count; return n;
end $$;

-- Resumen sin count(*) sobre la tabla grande (se cortaba por tiempo).
create or replace function fut_resumen()
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'ligas', (select count(*) from fut_liga where activa),
    'partidos', (select count(*) from fut_partido),
    'partidos_completos', (select count(*) from fut_partido where completo),
    'abiertos', (select count(*) from fut_partido where not cerrado),
    'filas_jugador', (select reltuples::bigint from pg_class where relname = 'fut_jp'),
    'jugadores', (select count(*) from fut_jugador),
    'enlaces', (select count(*) from fut_enlace),
    'equipos_enlazados', (select count(*) from fut_equipo),
    'carga_terminada', (select count(*) from fut_carga where terminado),
    'carga_en_curso', (select coalesce(jsonb_agg(jsonb_build_object('liga', slug, 'hasta', hasta, 'partidos', partidos) order by hasta), '[]') from fut_carga where not terminado),
    'ultimo_guardado', (select max(leido) from fut_partido),
    'tamano_base', pg_size_pretty(pg_database_size(current_database()))
  )
$$;

revoke all on function fut_enlazar(text, jsonb, jsonb, jsonb), fut_fotos(text, jsonb) from public;
grant execute on function fut_enlazar(text, jsonb, jsonb, jsonb), fut_fotos(text, jsonb) to anon;
grant execute on function fut_partidos_rango(timestamptz, timestamptz), fut_mapa(), fut_lee_partidos(bigint[]),
  fut_lee_equipo(int, int, timestamptz), fut_lee_jugador(int, int), fut_buscar_jugador(text, int), fut_plantel(int, int), fut_resumen() to anon;
