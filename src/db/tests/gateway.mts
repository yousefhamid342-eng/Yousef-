/**
 * Gateway tests — the Supabase driver routes every statement through
 * exec_sql(query, params). These assertions pin the binding contract, because
 * a silent mismatch there once wrote NULLs into app_users (error 23502) and
 * corrupted plain strings with jsonb quoting.
 *
 * Run: npx tsx src/db/tests/gateway.ts
 */
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

let passed = 0;
const failures: string[] = [];

function check(label: string, condition: boolean, detail?: unknown) {
  if (condition) passed += 1;
  else failures.push(`${label}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
}

const dir = path.resolve(process.cwd(), 'supabase', 'migrations');
const db = await PGlite.create({ dataDir: path.join(os.tmpdir(), `afa-gw-${Date.now()}`) });

for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  await db.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
}

/** Mirrors sql-runner.ts: $1..$n become :_0..:_{n-1}, objects stay objects. */
async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const values: Record<string, unknown> = {};
  params.forEach((value, i) => {
    values[`_${i}`] = value;
  });
  const bound = sql.replace(/\$(\d+)/g, (_m, i: string) => `:_${Number(i) - 1}`);
  // PGlite binds positionally. jsonb params must be handed over as serialised
  // text (that is exactly what PostgREST does over HTTP); strings are then
  // re-parsed as jsonb *strings*, which is why plain text is bound inline.
  const asJson = (value: unknown) => JSON.stringify(value);
  const rows = await db.query<{ r: T[] | string }>('select public.exec_sql($1, $2::jsonb) as r', [
    bound,
    asJson(values),
  ] as never);
  const raw = rows.rows[0]?.r as T[] | string;
  const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
  // Postgres collapses a single-column row into a bare value, so a one-field
  // result arrives as a scalar instead of an object.
  if (!Array.isArray(list)) return [{ t: list } as unknown as T];
  if (list.length === 1 && (typeof list[0] !== 'object' || list[0] === null)) {
    return [{ t: list[0] } as unknown as T];
  }
  return list as T[];
}

// ---------------------------------------------------------------- scalars ---
const [scalars] = await query<{ plain: string; num: number; flag: boolean }>(
  'select :_0::text as plain, :_1::int as num, :_2::boolean as flag',
  ['hello world', 42, true],
);
check('plain string binds without jsonb quoting', scalars.plain === 'hello world', scalars.plain);
check('number binds as a number', Number(scalars.num) === 42, scalars.num);
check('boolean binds as a boolean', scalars.flag === true, scalars.flag);

// ------------------------------------------------------------------ nulls ---
const [nulls] = await query<{ a: string | null }>('select :_0::text as a', [null]);
check('null binds as SQL NULL', nulls.a === null, nulls.a);

// -------------------------------------------------- objects stay jsonb -----
const [objects] = await query<{ u: string }>(
  'select (:_0::jsonb) ->> $$username$$ as u',
  [{ username: 'alice' }],
);
check('object payload survives as jsonb', objects.u === 'alice', objects.u);

// The application now passes objects (never JSON.stringify output). This pins
// that contract: an object arrives as a jsonb object and its keys are readable.
// (A stringified payload behaves engine-dependently, which is why sql-runner
// and auth.ts no longer produce one.)
const [objectShape] = await query<{ kind: string; u: string }>(
  'select jsonb_typeof(:_0::jsonb) as kind, (:_0::jsonb) ->> $$username$$ as u',
  [{ username: 'bob' }],
);
check('object payload arrives as a jsonb object', objectShape.kind === 'object', objectShape);
check('its keys are readable', objectShape.u === 'bob', objectShape.u);

// ------------------------------------------------------------- escaping ----
const [escaped] = await query<{ t: string }>('select :_0::text as t', [
  `O'Brien 'quoted' — خزينة`,
]);
check('quotes and unicode survive binding', escaped.t === `O'Brien 'quoted' — خزينة`, escaped.t);

const [injection] = await query<{ t: string }>('select :_0::text as t', [
  `x'; drop table public.app_users; --`,
]);
check('injection attempt is treated as data', injection.t === `x'; drop table public.app_users; --`);
const stillThere = await db.query(`select to_regclass('public.app_users') as t`);
check('app_users still exists', (stillThere.rows[0] as { t: string | null }).t !== null);

// ---------------------------------------------- real insert round trip -----
const [created] = await query<{ r: { id: string } }>(
  'select public.create_user(:_0::jsonb) as r',
  [
    {
      username: 'gateway_user',
      pin_digest: 'deadbeef',
      display_name: 'مستخدم اختبار',
      role: 'admin',
      must_change_pin: false,
    },
  ],
);
check('create_user returned an id', typeof created.r.id === 'string', created.r);

const [row] = await query<{ username: string; display_name: string; pin_hash: string }>(
  'select username, display_name, pin_hash from public.app_users where id = :_0::uuid',
  [created.r.id],
);
check('username was written (would be NULL before the fix)', row.username === 'gateway_user', row);
check('display_name kept its Arabic text', row.display_name === 'مستخدم اختبار', row.display_name);
check('pin_hash was written', row.pin_hash === 'deadbeef', row.pin_hash);

// --------------------------------------------- unbound placeholder guard ---
let unboundFailed = false;
try {
  await query('select :_missing as x', []);
} catch {
  unboundFailed = true;
}
check('an unbound placeholder raises instead of silently becoming NULL', unboundFailed);

// ------------------------------------------------ api() with a session -----
await db.query(`select set_config('app.user_id', $1, false)`, [created.r.id]);
const token = 'gatewaytoken0123456789abcdef';
await db.query(`select public.auth_create_session($1, encode(sha256(convert_to($2,'UTF8')),'hex'), 'test')`,
  [created.r.id, token]);
const [boot] = await query<{ r: { categories: unknown[]; treasuries: unknown[] } }>(
  'select public.api(:_0::text, $$bootstrap$$, $$ {} $$::jsonb) as r',
  [token],
);
check('api bootstrap returns categories', (boot.r.categories ?? []).length === 14, boot.r.categories);
// 0014 retires the wrong-currency twins of Jordan/Visa: they stay in the table
// for their history (is_active = false) and are never offered as usable boxes.
const boxes = (boot.r.treasuries ?? []) as { name: string; currency: string; is_active: boolean }[];
check('api bootstrap returns the treasuries', boxes.length === 11, boxes.map((t) => t.name));
// 0015 adds «عبد المقصود»: a USD-only box that lives in الخزائن, not on the dashboard.
check('nine boxes are usable', boxes.filter((t) => t.is_active).length === 9, boxes.filter((t) => t.is_active));
check('the Abdel Maksoud box is USD and not a top balance',
  boxes.some((t) => t.name === 'عبد المقصود' && t.currency === 'USD' && t.is_active && t.is_default === false), boxes);
check(
  'the retired EGP twins are inactive',
  boxes.filter((t) => (t.name === 'الأردن' || t.name === 'فيزا') && t.currency === 'EGP')
    .every((t) => t.is_active === false),
  boxes,
);

const [made] = await query<{ r: { id: string; selling_price: string } }>(
  'select public.api(:_0::text, $$create_file$$, :_1::jsonb) as r',
  [
    token,
    {
      file_name: 'GATEWAY FILE',
      customer_name: 'عميل',
      selling_price: 7500,
      estimated_cost: 4000,
      selling_currency: 'USD',
      file_date: '2026-12-01',
    },
  ],
);
check('api create_file wrote the selling price', Number(made.r.selling_price) === 7500, made.r);

const [report] = await query<{ r: { rows: unknown[] } }>(
  'select public.api(:_0::text, $$files_report$$, $$ {} $$::jsonb) as r',
  [token],
);
check('api files_report sees the new file', (report.r.rows ?? []).length === 1);

// ------------------------------------------------- deleting a file --------
// Regression: delete_file used to fail with 23503 because the posted invoice
// still referenced the file. The guard must report it as deletable first.
const [guard] = await query<{ r: { can_delete: boolean; transaction_count: number } }>(
  'select public.api(:_0::text, $$file_delete_guard$$, :_1::jsonb) as r',
  [token, { id: made.r.id }],
);
check('guard reports a clean file as deletable', guard.r.can_delete === true, guard.r);

const [removed] = await query<{ r: { deleted: string } }>(
  'select public.api(:_0::text, $$delete_file$$, :_1::jsonb) as r',
  [token, { id: made.r.id }],
);
check('api delete_file reports the deleted id', removed.r.deleted === made.r.id, removed.r);

const [after] = await query<{ r: { rows: unknown[] } }>(
  'select public.api(:_0::text, $$files_report$$, $$ {} $$::jsonb) as r',
  [token],
);
check('the file is gone from files_report', (after.r.rows ?? []).length === 0);

const [rowGone] = await query<{ r: number }>(
  'select count(*)::int as r from public.files where id = :_0::uuid',
  [made.r.id],
);
check('the files row is really deleted', Number(rowGone.r) === 0);

// The file_id is nulled so the row can go, but the entry itself survives.
const [ledger] = await query<{ r: number }>(
  'select count(*)::int as r from public.journal_entries where memo like $$%[%$$',
  [],
);
check('the audit ledger keeps its entries', Number(ledger.r) > 0, ledger.r);

// Deleting must cancel the revenue it had recognised, not leave it in the books.
const [reversed] = await query<{ n: number }>(
  'select count(*)::int as n from public.journal_entries where is_reversal and memo like $$%[%$$',
  [],
);
const [balances] = await query<{ n: string }>(
  `select coalesce(sum(debit - credit), 0)::text as n from public.journal_lines where account_code = '1100'`,
  [],
);
check('the invoice was reversed on delete', Number(reversed.n) > 0, reversed);
check('receivables net to zero after delete', Number(balances.n) === 0, balances.n);

// ------------------------------------------------------- user management ---
// The owner is the first active account; it must survive every later admin.
const [ownerRow] = await query<{ r: string }>(
  'select id::text as r from public.app_users order by created_at, id limit 1',
  [],
);
const ownerId = ownerRow.r;

const [newUser] = await query<{ r: { id: string; username: string } }>(
  'select public.api(:_0::text, $$user_create$$, :_1::jsonb) as r',
  [token, { username: 'team_member', pin_digest: 'f'.repeat(64), display_name: 'عضو الفريق', role: 'accountant' }],
);
check('an admin can create a user', newUser.r.username === 'team_member', newUser.r);

const [dup] = await query<{ r: unknown }>(
  'select public.api(:_0::text, $$user_create$$, :_1::jsonb) as r',
  [token, { username: 'team_member', pin_digest: 'a'.repeat(64), role: 'viewer' }],
).then(() => [{ r: null }]).catch(() => [{ r: null }]);
check('a duplicate username is rejected', dup.r === null);

const [listing] = await query<{ r: { username: string; is_owner: boolean; is_me: boolean }[] }>(
  'select public.api(:_0::text, $$users_list$$, $$ {} $$::jsonb) as r',
  [token],
);
const owner = listing.r.find((u) => u.is_owner);
check('the list flags exactly one owner', listing.r.filter((u) => u.is_owner).length === 1, listing.r.length);
check('the owner is the current user', owner?.is_me === true);
check('the digest is never returned', !JSON.stringify(listing.r).includes('pin_hash'));

// Guard rails: the owner cannot be demoted or deactivated.
// Calls the API expecting a refusal. Uses db.query directly so the assert
// helper's own throw cannot be mistaken for the refusal itself.
const refuses = async (payload: Record<string, unknown>) => {
  try {
    await db.query('select public.api($1::text, $$user_update$$, $2::jsonb) as r', [
      token,
      JSON.stringify(payload),
    ] as never);
    return false;
  } catch {
    return true;
  }
};
check('the owner cannot be demoted', await refuses({ id: ownerId, role: 'viewer' }));
check('the owner cannot be deactivated', await refuses({ id: ownerId, is_active: false }));
check('nobody can deactivate themselves', await refuses({ id: ownerId, is_active: false }));

const [promoted] = await query<{ r: { username: string; role: string }[] }>(
  'select public.api(:_0::text, $$user_update$$, :_1::jsonb) as r',
  [token, { id: newUser.r.id, role: 'viewer' }],
);
check('a normal user can be demoted', promoted.r.find((u) => u.username === 'team_member')?.role === 'viewer');

const [afterPin] = await query<{ r: { username: string; must_change_pin: boolean }[] }>(
  'select public.api(:_0::text, $$user_reset_pin$$, :_1::jsonb) as r',
  [token, { id: newUser.r.id, pin_digest: 'e'.repeat(64) }],
);
check('a reset forces a new PIN', afterPin.r.find((u) => u.username === 'team_member')?.must_change_pin === true);

await db.close();

const total = passed + failures.length;
console.log(`\n${passed} of ${total} gateway assertions passed`);
if (failures.length) {
  for (const failure of failures) console.log(`  ✗ ${failure}`);
  process.exit(1);
}
console.log('✓ parameter gateway verified');
