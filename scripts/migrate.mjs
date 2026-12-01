#!/usr/bin/env node
/**
 * migrate.mjs — apply supabase/migrations/*.sql to the Supabase project.
 *
 * Runs before `next build` (package.json → prebuild) so every deployment starts
 * against an up-to-date schema and each step is visible in the Vercel log.
 * No-ops when the project uses the embedded local database instead.
 *
 * The whole pending batch travels in ONE request: the old gateway had to be
 * created before it could be used, and its parameter binding silently produced
 * NULLs, so a bootstrap could never succeed on a fresh project.
 */
import fs from 'node:fs';
import path from 'node:path';

const URL_BASE = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  ''
).trim();

if (!URL_BASE || !KEY) {
  console.log('[migrate] no Supabase credentials — embedded database, skipping');
  process.exit(0);
}

const rpc = async (name, body) => {
  const res = await fetch(`${URL_BASE}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: KEY,
      authorization: `Bearer ${KEY}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name} → HTTP ${res.status} ${text.slice(0, 800)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const dir = path.resolve(process.cwd(), 'supabase', 'migrations');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

// The gateway functions must exist before anything can be applied. This DDL is
// idempotent and creates only the three transport functions.
const GATEWAY = `
create table if not exists public._afa_migrations (
  id text primary key, applied_at timestamptz not null default now());
create or replace function public.exec_one(q text, vals jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_rows jsonb;
begin
  execute 'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (' || q || ') t'
    into v_rows using vals;
  return coalesce(v_rows, '[]'::jsonb);
end $fn$;
create or replace function public.exec_sql(query text, params jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_sql text := query; v_vals jsonb := coalesce(params, '{}'::jsonb); v_keep jsonb := '{}'::jsonb;
  v_key text; v_value jsonb; v_kind text; v_left text;
begin
  if jsonb_typeof(v_vals) = 'array' then
    v_vals := (select coalesce(jsonb_object_agg('_' || (ord - 1)::text, value), '{}'::jsonb)
                 from jsonb_array_elements(v_vals) with ordinality as t(value, ord));
  elsif jsonb_typeof(v_vals) <> 'object' then
    v_vals := '{}'::jsonb;
  end if;
  for v_key in select k from jsonb_object_keys(v_vals) as k order by length(k) desc loop
    v_value := v_vals -> v_key;
    v_kind := jsonb_typeof(v_value);
    if v_kind is null or v_kind = 'null' then
      v_sql := regexp_replace(v_sql, ':' || v_key || '(?![A-Za-z0-9_])', ' NULL', 'g');
    elsif v_kind in ('object','array') then
      v_keep := v_keep || jsonb_build_object(v_key, v_value);
      v_sql := regexp_replace(v_sql, ':' || v_key || '(?![A-Za-z0-9_])',
                              '($1 -> ' || quote_literal(v_key) || ')::jsonb', 'g');
    elsif v_kind = 'number' then
      v_sql := regexp_replace(v_sql, ':' || v_key || '(?![A-Za-z0-9_])',
                              '(' || (v_value #>> '{}') || ')', 'g');
    elsif v_kind = 'boolean' then
      v_sql := regexp_replace(v_sql, ':' || v_key || '(?![A-Za-z0-9_])',
                              (v_value #>> '{}'), 'g');
    else
      v_sql := regexp_replace(v_sql, ':' || v_key || '(?![A-Za-z0-9_])',
                              quote_literal(v_value #>> '{}'), 'g');
    end if;
  end loop;
  v_left := (regexp_matches(v_sql, '(^|[^:]):([A-Za-z_][A-Za-z0-9_]*)'))[2];
  if v_left is not null then
    raise exception 'UNBOUND_PARAM: %', v_left using errcode = 'P0001';
  end if;
  return public.exec_one(v_sql, v_keep);
end $fn$;
create or replace function public.exec_script(q text)
returns text language plpgsql security definer set search_path = public, pg_temp as $fn$
begin execute q; return 'ok'; end $fn$;
create or replace function public.apply_migrations(p_files jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_item jsonb; v_done jsonb := '[]'::jsonb;
begin
  create table if not exists public._afa_migrations (
    id text primary key, applied_at timestamptz not null default now());
  for v_item in select value from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) loop
    if not exists (select 1 from public._afa_migrations where id = v_item->>'id') then
      begin
        execute v_item->>'sql';
        insert into public._afa_migrations(id) values (v_item->>'id') on conflict do nothing;
        v_done := v_done || jsonb_build_array(v_item->>'id');
      exception when others then
        raise exception 'MIGRATION_FAILED %: %', v_item->>'id', sqlerrm;
      end;
    end if;
  end loop;
  notify pgrst, 'reload schema';
  return jsonb_build_object('applied', v_done);
end $fn$;
grant execute on function public.exec_one(text, jsonb) to service_role;
grant execute on function public.exec_sql(text, jsonb) to service_role;
grant execute on function public.exec_script(text) to service_role;
grant execute on function public.apply_migrations(jsonb) to service_role;
revoke all on function public.exec_one(text, jsonb) from public, anon, authenticated;
revoke all on function public.exec_sql(text, jsonb) from public, anon, authenticated;
revoke all on function public.exec_script(text) from public, anon, authenticated;
revoke all on function public.apply_migrations(jsonb) from public, anon, authenticated;
`;

const payload = files.map((file) => ({
  id: file,
  sql: fs.readFileSync(path.join(dir, file), 'utf8'),
}));

console.log(`[migrate] target ${URL_BASE}`);
console.log(`[migrate] ${files.length} migration file(s) on disk`);

try {
  await rpc('exec_script', { q: GATEWAY });
  console.log('[migrate] gateway ready');
} catch (error) {
  console.error('[migrate] cannot create the gateway:', error.message);
  console.error(
    '[migrate] run supabase/migrations/0010_sql_gateway.sql once in the SQL editor, then redeploy',
  );
  process.exit(1);
}

try {
  const result = await rpc('apply_migrations', { p_files: payload });
  const applied = result?.applied ?? [];
  console.log(`[migrate] applied ${applied.length} of ${files.length}`);
  for (const id of applied) console.log(`  + ${id}`);
  if (applied.length < files.length) {
    const set = new Set(applied);
    for (const file of files) if (!set.has(file)) console.log(`  = ${file} (already applied)`);
  }
  console.log('[migrate] done');
} catch (error) {
  console.error('[migrate] FAILED:', error.message);
  process.exit(1);
}
