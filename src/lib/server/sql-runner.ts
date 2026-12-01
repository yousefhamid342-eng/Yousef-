import 'server-only';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

/**
 * Raw SQL runner shared by the local (embedded PostgreSQL) driver and the
 * Supabase adapter. Keeping one implementation guarantees that the app and
 * the database tests exercise exactly the same SQL path.
 */
export type Driver = 'supabase' | 'local';

/**
 * Credentials may be injected under several conventional names (plain, or
 * Integration-style prefixed ones), so accept all of them. The service key is
 * read on the server only and is never referenced from client code.
 */
function env(...names: string[]): { value: string; used?: string } {
  for (const name of names) {
    const value = process.env[name];
    if (value && value.trim()) return { value: value.trim(), used: name };
  }
  return { value: '' };
}

const URL_ENV = env(
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_PROJECT_URL',
  'SUPABASE_DB_URL_REST',
);
const KEY_ENV = env(
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SERVICE_KEY',
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE',
  'SUPABASE_ADMIN_KEY',
);

const URL_CANDIDATES = [
  'SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_PROJECT_URL',
  'SUPABASE_DB_URL_REST',
];
const KEY_CANDIDATES = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SERVICE_KEY',
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE',
  'SUPABASE_ADMIN_KEY',
];

/** Names (never values) of the credential variables this process can see. */
export function driverDiagnostics() {
  const present = KEY_CANDIDATES.filter((k) => !!process.env[k]);
  return {
    urlVariable: URL_ENV.used ?? null,
    keyVariable: KEY_ENV.used ?? null,
    candidates: Object.fromEntries(
      [...URL_CANDIDATES, ...KEY_CANDIDATES].map((k) => [k, !!process.env[k]]),
    ),
    serviceKeyVisible: present.length > 0,
  };
}

const SUPABASE_URL = URL_ENV.value;
const SUPABASE_SERVICE_KEY = KEY_ENV.value;

export const DRIVER: Driver = SUPABASE_URL && SUPABASE_SERVICE_KEY ? 'supabase' : 'local';

const DATA_DIR = process.env.AFA_DATA_DIR
  ? path.resolve(process.env.AFA_DATA_DIR)
  : path.resolve(process.cwd(), '.data', 'pg');

type GlobalWithPg = typeof globalThis & { __afaPg?: Promise<PGlite> };
const g = globalThis as GlobalWithPg;

async function ensureLocalDb(): Promise<PGlite> {
  if (!g.__afaPg) {
    g.__afaPg = (async () => {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const db = await PGlite.create({ dataDir: DATA_DIR });
      await migrateLocal(db);
      return db;
    })().catch((e) => {
      g.__afaPg = undefined;
      throw e;
    });
  }
  return g.__afaPg;
}

function migrationDir() {
  return path.resolve(process.cwd(), 'supabase', 'migrations');
}

function pendingMigrations(applied: Set<string>) {
  const dir = migrationDir();
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => !applied.has(f))
    .map((f) => ({ file: f, sql: fs.readFileSync(path.join(dir, f), 'utf8') }));
}

/**
 * Supabase: the repo's migration files are the single source of truth. The
 * whole pending batch is applied in one call (apply_migrations), so a fresh
 * project configures itself even before its query gateway is reachable.
 */
async function migrateSupabase() {
  const appliedRows = await supabaseJson<{ id: string }>('select id from public._afa_migrations');
  const applied = new Set(appliedRows.map((r) => r.id));
  const pending = pendingMigrations(applied);
  if (pending.length === 0) return;
  await supabaseRpc('apply_migrations', {
    p_files: pending.map(({ file, sql }) => ({ id: file, sql })),
  });
}

/** Ordered, idempotent migrations tracked in a private table. */
async function migrateLocal(db: PGlite) {
  await db.exec(`create table if not exists public._afa_migrations (
    id text primary key, applied_at timestamptz not null default now())`);
  const appliedRows = await db.query<{ id: string }>('select id from public._afa_migrations');
  const applied = new Set(appliedRows.rows.map((r) => r.id));
  for (const { file, sql } of pendingMigrations(applied)) {
    await db.exec(sql);
    await db.query('insert into public._afa_migrations(id) values ($1) on conflict do nothing', [file]);
  }
}

function quote(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

async function supabaseRpc(name: string, body: unknown): Promise<unknown> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      apikey: SUPABASE_SERVICE_KEY,
      authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
    },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase ${name} error ${res.status}: ${text.slice(0, 600)}`);
  }
  return res.json();
}

/** Row-returning query (no migration side effects). */
async function supabaseJson<T>(query: string, params: unknown[] = []): Promise<T[]> {
  // Bind positionally: $1..$n become :_0..:_{n-1}, supplied as named values.
  // Objects stay jsonb objects (never re-serialised to text), which is what
  // broke create_user with a NULL username.
  const values: Record<string, unknown> = {};
  for (let i = 0; i < params.length; i += 1) values[`_${i}`] = params[i];
  const bound = query.replace(/\$(\d+)/g, (_match, index: string) => `:_${Number(index) - 1}`);
  const json = (await supabaseRpc('exec_sql', { query: bound, params: values })) as
    | T[]
    | { message?: string };
  if (!Array.isArray(json)) throw new Error(json.message ?? 'Database error');
  return json;
}

async function supabaseScript(script: string): Promise<void> {
  await supabaseRpc('exec_script', { q: script });
}

async function supabaseSql<T>(query: string, params: unknown[]): Promise<T[]> {
  await ensureSupabase();
  return supabaseJson<T>(query, params);
}

let supabaseReady: Promise<void> | null = null;
async function ensureSupabase() {
  if (!supabaseReady) {
    supabaseReady = migrateSupabase().catch((e) => {
      supabaseReady = null;
      throw e;
    });
  }
  return supabaseReady;
}

/**
 * Execute a parameterised SQL statement. Params use $1..$n placeholders.
 * Returns plain row objects.
 */
export async function sql<T = Record<string, unknown>>(
  query: string,
  params: unknown[] = [],
): Promise<T[]> {
  if (DRIVER === 'supabase') {
    return supabaseSql<T>(query, params);
  }
  const db = await ensureLocalDb();
  const res = await db.query<T>(query, params as never[]);
  return res.rows;
}

/** Execute a SQL script (migrations, maintenance). */
export async function sqlScript(script: string): Promise<void> {
  if (DRIVER === 'supabase') {
    await ensureSupabase();
    await supabaseScript(script);
    return;
  }
  const db = await ensureLocalDb();
  await db.exec(script);
}

/** First row helper. */
export async function sqlOne<T = Record<string, unknown>>(
  query: string,
  params: unknown[] = [],
): Promise<T | null> {
  const rows = await sql<T>(query, params);
  return rows[0] ?? null;
}

/** Calls a jsonb-returning SQL function, e.g. select public.dashboard_report($1::jsonb) as r. */
export async function sqlJson<T = unknown>(query: string, params: unknown[] = []): Promise<T> {
  const rows = await sql<{ r: T }>(query, params);
  return rows[0]?.r as T;
}

/** API dispatcher — the single entry point for every business operation. */
export async function apiCall<T = unknown>(
  token: string,
  fn: string,
  payload: unknown = {},
): Promise<T> {
  // Keep the payload as an object: binding a JSON *string* made
  // ($3::jsonb)->>'field' return NULL inside api(), so writes failed with 23502.
  return sqlJson<T>('select public.api($1::text, $2::text, $3::jsonb) as r', [
    token,
    fn,
    payload ?? {},
  ]);
}

/** Direct auth helper call (runs before a session exists). */
export async function authCall<T = unknown>(
  fn: 'lookup' | 'verify' | 'create_session' | 'set_pin' | 'destroy' | 'session_user',
  args: unknown[],
): Promise<T> {
  switch (fn) {
    case 'lookup':
      return sqlJson<T>('select public.auth_lookup($1::text) as r', args);
    case 'verify':
      return sqlJson<T>('select public.verify_pin($1::uuid, $2::text) as r', args);
    case 'create_session':
      return sqlJson<T>('select public.auth_create_session($1::uuid, $2::text, $3::text) as r', args);
    case 'set_pin':
      return sqlJson<T>('select public.auth_set_pin($1::uuid, $2::text) as r', args);
    case 'destroy':
      return sqlJson<T>('select public.auth_destroy_session($1::text) as r', args);
    case 'session_user':
      return sqlJson<T>('select public.auth_session_user($1::text) as r', args);
  }
}

/** Counts for the health page. */
export async function dbHealth() {
  const [row] = await sql<{ ok: number; version: string }>(
    'select 1 as ok, version() as version',
  );
  return { ok: row?.ok === 1, version: row?.version ?? 'unknown', driver: DRIVER };
}
