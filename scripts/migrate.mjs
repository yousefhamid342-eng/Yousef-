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

// The gateway table must exist before anything else can be tracked.
await rpc('exec_script', {
  q: `create table if not exists public._afa_migrations (
        id text primary key, applied_at timestamptz not null default now())`,
});

const applied = new Set(
  (await rpc('exec_sql', { query: 'select id from public._afa_migrations', params: [] })).map(
    (r) => r.id,
  ),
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
