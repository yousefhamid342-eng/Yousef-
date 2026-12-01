#!/usr/bin/env node
/**
 * migrate.mjs — apply supabase/migrations/*.sql to the Supabase project.
 *
 * Runs automatically before `next build` (see package.json → prebuild), so a
 * deployment always starts against an up-to-date schema and every step is
 * visible in the Vercel build log. No-ops when the project uses the embedded
 * local database instead.
 */
import fs from 'node:fs';
import path from 'node:path';

const SUPABASE_URL = (
  process.env.SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  ''
).trim();
const SERVICE_KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  ''
).trim();

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.log('[migrate] no Supabase credentials — using the embedded database, skipping');
  process.exit(0);
}

const rpc = async (name, body) => {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: SERVICE_KEY,
      authorization: `Bearer ${SERVICE_KEY}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name} → HTTP ${res.status} ${text.slice(0, 700)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const dir = path.resolve(process.cwd(), 'supabase', 'migrations');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

// The gateway table + readers must exist before anything else can be tracked.
await rpc('exec_script', {
  q: `create table if not exists public._afa_migrations (
        id text primary key, applied_at timestamptz not null default now())`,
});

// A fresh project may not expose the query gateway yet; create it and tell
// PostgREST to refresh its schema cache, otherwise every call returns 404.
await rpc('exec_script', {
  q: `create or replace function public.exec_one(q text, vals text)
      returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
      declare v_rows jsonb;
      begin
        execute 'select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (' || q || ') t'
          into v_rows using vals::jsonb;
        return coalesce(v_rows, '[]'::jsonb);
      end $fn$;
      create or replace function public.exec_sql(query text, params jsonb default '[]'::jsonb)
      returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
      declare v_sql text := query; v_i int; v_vals jsonb := '[]'::jsonb;
              n int := jsonb_array_length(coalesce(params, '[]'::jsonb));
      begin
        for v_i in 0 .. n - 1 loop
          v_vals := v_vals || jsonb_build_array(params -> v_i);
          v_sql := replace(v_sql, '$' || (v_i + 1), '($1 -> ' || v_i || ')');
        end loop;
        if n = 0 then return public.exec_one(v_sql, '[]'); end if;
        return public.exec_one(v_sql, v_vals::text);
      end $fn$;
      grant execute on function public.exec_one(text, text) to service_role;
      grant execute on function public.exec_sql(text, jsonb) to service_role;
      notify pgrst, 'reload schema';`,
});

/** exec_sql with a short retry: the PostgREST cache reloads asynchronously. */
const query = async (sql, params = [], attempts = 6) => {
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await rpc('exec_sql', { query: sql, params });
    } catch (error) {
      if (i === attempts - 1) throw error;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  return [];
};

const applied = new Set(
  (await query('select id from public._afa_migrations')).map((r) => r.id),
);

let changed = 0;
for (const file of files) {
  if (applied.has(file)) {
    console.log(`[migrate] = ${file} (already applied)`);
    continue;
  }
  const sql = fs.readFileSync(path.join(dir, file), 'utf8');
  process.stdout.write(`[migrate] → ${file} … `);
  try {
    await rpc('exec_script', { q: sql });
    await rpc('exec_script', {
      q: `insert into public._afa_migrations(id) values ('${file}') on conflict do nothing`,
    });
    console.log('ok');
    changed += 1;
  } catch (error) {
    console.log('FAILED');
    console.error(String(error.message));
    process.exit(1);
  }
}

console.log(`[migrate] done — ${changed} applied, ${files.length} total`);
