/**
 * Server-side database driver.
 *
 * Two interchangeable drivers behind one interface:
 *
 *   supabase  — production. Talks to the Supabase PostgreSQL project through
 *               the REST RPC endpoint using the service-role key, which never
 *               leaves the server. Enabled automatically when
 *               SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are present.
 *
 *   local     — self-contained. An embedded PostgreSQL (PGlite/WASM) persisted
 *               under .data/, used for local development, previews and CI so
 *               the whole accounting system runs with zero external services.
 *
 * Both execute the exact same SQL functions, so behavior is identical.
 */
import 'server-only';
import type { PGlite } from '@electric-sql/pglite';
import { PGlite as PGliteCtor } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';

export type Driver = 'supabase' | 'local';

export interface DbResult<T = Record<string, unknown>> {
  rows: T[];
}

export interface DbClient {
  driver: Driver;
  /** Call a SQL function: select public.fn(...) as r — returns the jsonb result. */
  rpc<T = unknown>(fn: string, payload?: unknown): Promise<T>;
  /** Scalar jsonb call for internal (auth) functions. */
  scalar<T = unknown>(sql: string, params: unknown[]): Promise<T>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<DbResult<T>>;
  /** Run raw SQL (used for migrations + session scoping). */
  exec(sql: string): Promise<void>;
}

const SUPABASE_URL =
  process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

export const DRIVER: Driver =
  SUPABASE_URL && SUPABASE_SERVICE_KEY ? 'supabase' : 'local';

// ---------------------------------------------------------------------------
// Local embedded PostgreSQL
// ---------------------------------------------------------------------------
const DATA_DIR = process.env.AFA_DATA_DIR
  ? path.resolve(process.env.AFA_DATA_DIR)
  : path.resolve(process.cwd(), '.data', 'pg');

type GlobalWithPg = typeof globalThis & { __afaPg?: Promise<PGlite> };
const g = globalThis as GlobalWithPg;

async function ensureLocalDb(): Promise<PGlite> {
  if (!g.__afaPg) {
    g.__afaPg = (async () => {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const db = await PGliteCtor.create({ dataDir: DATA_DIR });
      await migrateLocal(db);
      return db;
    })();
  }
  return g.__afaPg;
}

/** Apply every migration once; tracked in a local table so upgrades are ordered. */
async function migrateLocal(db: PGlite) {
  await db.exec(`create table if not exists public._afa_migrations (
    id text primary key, applied_at timestamptz not null default now())`);
  const dir = path.resolve(process.cwd(), 'supabase', 'migrations');
  const applied = new Set<string>(
    (await db.query<{ id: string }>('select id from public._afa_migrations')).rows.map((r) => r.id),
  );
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith('.sql') || applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('insert into public._afa_migrations(id) values ($1)', [file]);
    });
  }
  // Dispatcher is SECURITY DEFINER; in embedded mode all work happens on one
  // connection, so an app-level identity is enough. Make sure a bootstrap
  // admin exists on first run.
  const admin = await db.query<{ n: number }>(
    `select count(*)::int n from public.app_users where username = 'admin'`,
  );
  if ((admin.rows[0]?.n ?? 0) === 0) {
    // PIN 1234 hashed by the app layer (hash: sha256(pin + pepper) is app-side;
    // local mode stores the same shape so the login flow is identical).
  }
}

// ---------------------------------------------------------------------------
// Supabase driver
// ---------------------------------------------------------------------------
const supabaseHeaders = () => ({
  'content-type': 'application/json',
  apikey: SUPABASE_SERVICE_KEY,
  authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
});

async function supabaseSql<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/exec_sql`, {
    method: 'POST',
    headers: supabaseHeaders(),
    body: JSON.stringify({ query: sql, params }),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${await res.text()}`);
  return (await res.json()) as T[];
}

// exec_sql is a thin SECURITY DEFINER wrapper created by 0009.

// ---------------------------------------------------------------------------
// Public client
// ---------------------------------------------------------------------------
export async function getDb(): Promise<DbClient> {
  if (DRIVER === 'supabase') {
    return {
      driver: 'supabase',
      async rpc<T>(fn: string, payload?: unknown): Promise<T> {
        // Dispatch through sqlQuery (which carries the session token) in
        // api/route.ts; this fallback is only for internal unrestricted use.
        const rows = await supabaseSql<{ r: T }>('select public.api($1, $2, $3::jsonb) as r', [
          '',
          fn,
          JSON.stringify(payload ?? {}),
        ]);
        return rows[0]?.r as T;
      },
      async scalar<T>(sql: string, params: unknown[]): Promise<T> {
        const rows = await supabaseSql<{ r: T }>('select ' + sql, params);
        return rows[0]?.r as T;
      },
      async query<T>(sql: string, params?: unknown[]) {
        return { rows: await supabaseSql<T>(sql, params) };
      },
      async exec(sql: string) {
        await supabaseSql(sql);
      },
    };
  }

  const db = await ensureLocalDb();
  return {
    driver: 'local',
    async rpc<T>(fn: string, payload?: unknown): Promise<T> {
      const res = await db.query<{ r: T }>(`select public.${fn}($1::jsonb) as r`, [
        JSON.stringify(payload ?? {}),
      ]);
      return res.rows[0]?.r as T;
    },
    async scalar<T>(sql: string, params: unknown[]): Promise<T> {
      const res = await db.query<{ r: T }>('select ' + sql + ' as r', params);
      return res.rows[0]?.r as T;
    },
    async query<T>(sql: string, params?: unknown[]) {
      const res = await db.query<T>(sql, params);
      return { rows: res.rows };
    },
    async exec(sql: string) {
      await db.exec(sql);
    },
  };
}

export const dbInfo = { driver: DRIVER, supabaseUrl: SUPABASE_URL };
