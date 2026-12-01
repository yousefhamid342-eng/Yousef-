-- =============================================================================
-- 0010_sql_gateway.sql — parameter gateway for the Supabase driver.
--
-- The Next.js server dispatches every statement through exec_sql(). Parameters
-- are referenced by name:  :name  (and  :_0 .. :_n  for positional values).
--
-- Values are inlined as SQL literals rather than passed through a jsonb
-- argument, because jsonb->>text round-trips mangle plain strings:
--   ('{"a":"x"}'::jsonb) ->> 'a'  →  x      (a jsonb *string*)  →  rendered '"x"'
-- which silently corrupted hashes, tokens and search terms. Objects and arrays
-- must stay jsonb, so they are passed through a single $1 argument instead.
--
-- Literal rules:
--   string  →  'escaped'          (quote doubled, no backslash processing)
--   number  →  raw                (validated as numeric)
--   boolean →  true / false
--   null    →  NULL
--   object  →  ($1 -> 'name')::jsonb
-- =============================================================================

create or replace function public.exec_one(q text, vals jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows jsonb;
begin
  execute 'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (' || q || ') t'
    into v_rows using vals;
  return coalesce(v_rows, '[]'::jsonb);
end $$;

create or replace function public.exec_sql(query text, params jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sql   text := query;
  v_vals  jsonb := coalesce(params, '{}'::jsonb);
  v_keep  jsonb := '{}'::jsonb;
  v_key   text;
  v_value jsonb;
  v_kind  text;
  v_token text;
  v_left  text;
begin
  -- Accept an object of named values (preferred) or a plain array.
  if jsonb_typeof(v_vals) = 'array' then
    v_vals := (
      select coalesce(jsonb_object_agg('_' || (ord - 1)::text, value), '{}'::jsonb)
        from jsonb_array_elements(v_vals) with ordinality as t(value, ord)
    );
  elsif jsonb_typeof(v_vals) <> 'object' then
    v_vals := '{}'::jsonb;
  end if;

  -- Longest names first so :value does not clobber :value_long.
  for v_key in select k from jsonb_object_keys(v_vals) as k order by length(k) desc loop
    v_value := v_vals -> v_key;
    v_kind  := jsonb_typeof(v_value);
    v_token := ':' || v_key;

    if v_kind is null or v_kind = 'null' then
      v_token := v_token || ' ';
      v_sql := replace(v_sql, ':' || v_key, ' NULL');
      v_sql := replace(v_sql, 'NULL  ', 'NULL ');
      -- Guard the regex below against re-reading the replacement.
      v_sql := regexp_replace(v_sql, ':' || v_key || '(?![A-Za-z0-9_])', ' NULL', 'g');
      continue;
    end if;

    if v_kind in ('object', 'array') then
      v_keep := v_keep || jsonb_build_object(v_key, v_value);
      v_sql := regexp_replace(
        v_sql, ':' || v_key || '(?![A-Za-z0-9_])',
        '($1 -> ' || quote_literal(v_key) || ')::jsonb', 'g'
      );
    elsif v_kind = 'number' then
      v_sql := regexp_replace(
        v_sql, ':' || v_key || '(?![A-Za-z0-9_])', '(' || (v_value #>> '{}') || ')', 'g'
      );
    elsif v_kind = 'boolean' then
      v_sql := regexp_replace(
        v_sql, ':' || v_key || '(?![A-Za-z0-9_])', (v_value #>> '{}'), 'g'
      );
    else
      -- Plain string: inline as a quoted literal so no jsonb round-trip.
      v_sql := regexp_replace(
        v_sql, ':' || v_key || '(?![A-Za-z0-9_])',
        quote_literal(v_value #>> '{}'), 'g'
      );
    end if;
  end loop;

  -- A placeholder must not survive, and must not be confused with a ::cast.
  v_left := (regexp_matches(v_sql, '(^|[^:]):([A-Za-z_][A-Za-z0-9_]*)'))[2];
  if v_left is not null then
    raise exception 'UNBOUND_PARAM: %', v_left using errcode = 'P0001';
  end if;

  return public.exec_one(v_sql, v_keep);
end $$;

-- ---------------------------------------------------------------------------
-- Bulk migration runner: whole pending batch in one round trip, each statement
-- applied individually so a failure identifies the file.
-- ---------------------------------------------------------------------------
create or replace function public.apply_migrations(p_files jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_item jsonb;
  v_done jsonb := '[]'::jsonb;
begin
  create table if not exists public._afa_migrations (
    id text primary key,
    applied_at timestamptz not null default now()
  );

  for v_item in select value from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) loop
    if not exists (select 1 from public._afa_migrations where id = v_item->>'id') then
      begin
        execute v_item->>'sql';
        insert into public._afa_migrations(id) values (v_item->>'id')
          on conflict do nothing;
        v_done := v_done || jsonb_build_array(v_item->>'id');
      exception when others then
        raise exception 'MIGRATION_FAILED %: %', v_item->>'id', sqlerrm;
      end;
    end if;
  end loop;

  notify pgrst, 'reload schema';
  return jsonb_build_object('applied', v_done);
end $$;

-- ---------------------------------------------------------------------------
-- Privileges: the application server is the only caller (service-role key).
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.exec_script(text) to service_role';
    execute 'grant execute on function public.exec_sql(text, jsonb) to service_role';
    execute 'grant execute on function public.exec_one(text, jsonb) to service_role';
    execute 'grant execute on function public.apply_migrations(jsonb) to service_role';
  end if;
  execute 'revoke all on function public.exec_script(text) from public';
  execute 'revoke all on function public.exec_sql(text, jsonb) from public';
  execute 'revoke all on function public.exec_one(text, jsonb) from public';
  execute 'revoke all on function public.apply_migrations(jsonb) from public';
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.exec_script(text) from anon, authenticated';
    execute 'revoke all on function public.exec_sql(text, jsonb) from anon, authenticated';
    execute 'revoke all on function public.exec_one(text, jsonb) from anon, authenticated';
    execute 'revoke all on function public.apply_migrations(jsonb) from anon, authenticated';
  end if;
end $$;
