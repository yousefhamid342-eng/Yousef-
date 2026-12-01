-- =============================================================================
-- 0009_pin.sql — PIN verification (server-side, peppered) + SQL gateway.
--
-- The app stores only a digest. The pepper lives in AFA_PIN_PEPPER (server env)
-- and is never sent to the browser nor stored in the database, so a database
-- dump alone cannot be brute-forced.
--
--   digest = hex(sha256(pin || ':' || username || ':' || pepper))
-- =============================================================================

create or replace function public.verify_pin(p_user_id uuid, p_digest text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare u record; v_ok boolean;
begin
  select * into u from public.app_users where id = p_user_id;
  if u is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if not u.is_active then return jsonb_build_object('ok', false, 'reason', 'inactive'); end if;
  if u.locked_until is not null and u.locked_until > now() then
    return jsonb_build_object('ok', false, 'reason', 'locked', 'until', u.locked_until,
                              'attempts', u.failed_attempts);
  end if;
  v_ok := (u.pin_hash = lower(p_digest));
  perform public.auth_record_attempt(p_user_id, v_ok);
  return jsonb_build_object('ok', v_ok,
                            'reason', case when v_ok then null else 'bad_pin' end,
                            'attempts', case when v_ok then 0 else u.failed_attempts + 1 end,
                            'must_change_pin', u.must_change_pin,
                            'user_id', u.id, 'username', u.username, 'role', u.role,
                            'display_name', u.display_name);
end $$;

-- Admin user management (used by the setup/first-run screen).
create or replace function public.create_user(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  insert into public.app_users(username, pin_hash, display_name, role, must_change_pin)
  values (lower(btrim(p->>'username')), p->>'pin_digest',
          nullif(btrim(coalesce(p->>'display_name', '')), ''),
          coalesce(nullif(p->>'role', ''), 'admin'),
          coalesce((p->>'must_change_pin')::boolean, false))
  on conflict (username) do update
    set pin_hash = excluded.pin_hash,
        display_name = coalesce(excluded.display_name, public.app_users.display_name),
        role = excluded.role,
        must_change_pin = excluded.must_change_pin,
        failed_attempts = 0,
        locked_until = null,
        is_active = true
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.user_count()
returns integer language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from public.app_users where is_active
$$;

-- ---------------------------------------------------------------------------
-- SQL gateway for the Supabase driver. The Next.js server calls this via
-- PostgREST RPC with the service-role key. It is executable by service_role
-- only, so neither the anon key nor a browser session can run arbitrary SQL
-- through it.
-- ---------------------------------------------------------------------------
-- Values are bound through a single jsonb parameter and read with the
-- -> operator, so the statement text itself never contains user input.
create or replace function public.exec_sql(query text, params jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_sql text := query;
  v_i int;
  v_vals jsonb := '[]'::jsonb;
begin
  for v_i in 0 .. jsonb_array_length(coalesce(params, '[]'::jsonb)) - 1 loop
    v_vals := v_vals || jsonb_build_array(params -> v_i);
    v_sql := replace(v_sql, '$' || (v_i + 1), '($1 -> ' || v_i || ')');
  end loop;
  return public.exec_one(v_sql, v_vals::text);
end $$;

create or replace function public.exec_one(q text, vals text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows jsonb;
begin
  execute 'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (' || q || ') t'
    into v_rows using vals::jsonb;
  return coalesce(v_rows, '[]'::jsonb);
end $$;

-- Script gateway used by the Next.js server to apply pending migrations, so a
-- fresh Supabase project configures itself with no manual SQL step.
create or replace function public.exec_script(q text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
begin
  execute q;
  return 'ok';
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.exec_script(text) to service_role';
    execute 'revoke all on function public.exec_script(text) from public';
    execute 'grant execute on function public.exec_sql(text, jsonb) to service_role';
    execute 'grant execute on function public.exec_one(text, text) to service_role';
    execute 'revoke all on function public.exec_sql(text, jsonb) from public, anon, authenticated';
    execute 'revoke all on function public.exec_one(text, text) from public, anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.exec_sql(text, jsonb) from anon, authenticated';
  end if;
end $$;

-- PostgREST caches the exposed function list; without this the app's first
-- calls can 404 even though the functions exist.
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------
-- Privilege hardening.
--
-- PostgreSQL grants EXECUTE on new functions to PUBLIC by default, and Supabase
-- exposes every public function through PostgREST. Without this, the browser's
-- anon key could call create_file / void_transaction directly and bypass api()
-- and its session check. The Next.js server is the only intended caller and
-- uses the service_role key, so revoke PUBLIC and grant service_role only.
-- ---------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
  loop
    execute format('revoke all on function %s from public', r.sig);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function %s from anon', r.sig);
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('revoke all on function %s from authenticated', r.sig);
    end if;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function %s to service_role', r.sig);
    end if;
  end loop;
end $$;

-- The SQL gateways stay restricted to the server.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.exec_script(text) to service_role';
    execute 'grant execute on function public.exec_sql(text, jsonb) to service_role';
    execute 'grant execute on function public.exec_one(text, text) to service_role';
  end if;
end $$;
