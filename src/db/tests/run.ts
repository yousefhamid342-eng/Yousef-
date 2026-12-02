/**
 * Database integration test — runs the full migration set against a real
 * embedded PostgreSQL (PGlite/WASM, the same engine as the Supabase project)
 * and asserts the accounting invariants end to end.
 *
 *   npx tsx src/db/tests/run.ts        (or: npm run db:test)
 *
 * Exits non-zero on the first failed assertion, so it can gate a deploy.
 */
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATIONS_DIR = path.resolve('supabase/migrations');

let passed = 0;
const failures: string[] = [];

function check(label: string, cond: boolean, detail?: unknown) {
  if (cond) {
    passed++;
  } else {
    failures.push(`${label}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`);
    console.error(`✗ ${label}`, detail ?? '');
  }
}
function eq(label: string, actual: unknown, expected: unknown) {
  const a = typeof actual === 'string' ? Number(actual) : actual;
  const e = typeof expected === 'string' ? Number(expected) : expected;
  check(`${label} (= ${expected})`, Math.abs(Number(a) - Number(e)) < 0.011, { actual, expected });
}

const db = new PGlite();

async function q<T = any>(sql: string, params?: unknown[]): Promise<T[]> {
  const res = await db.query(sql, params as any);
  return res.rows as T[];
}
async function one<T = any>(sql: string, params?: unknown[]): Promise<T> {
  const rows = await q<T>(sql, params);
  return rows[0];
}
async function fn<T = any>(name: string, payload: unknown): Promise<T> {
  const [row] = await q<{ r: T }>(`select public.${name}($1::jsonb) as r`, [JSON.stringify(payload)]);
  return row.r;
}

async function expectThrow(label: string, promise: Promise<unknown>, match?: string) {
  try {
    await promise;
    check(label + ' should have thrown', false);
  } catch (err) {
    const msg = (err as Error).message;
    check(`${label} rejected (${match ? 'matches' : 'ok'})`, !match || msg.includes(match), msg);
  }
}

const bal = async (name: string) =>
  (await one<{ current_balance: string }>(
    `select current_balance from public.v_treasury_balances where name = $1`,
    [name],
  ))?.current_balance;

async function main() {
  // ------------------------------------------------------------- migrate ---
  for (const file of fs.readdirSync(MIGRATIONS_DIR).sort()) {
    if (!file.endsWith('.sql')) continue;
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }
  console.log('✓ migrations applied');

  // Session identity (what the app sets on every connection).
  const [{ id: userId }] = await q<{ id: string }>(
    `insert into public.app_users(username, pin_hash, display_name, must_change_pin)
     values ('tester', repeat('a', 64), 'Tester', false) returning id`,
  );
  await db.exec(`select set_config('app.user_id', '${userId}', false)`);

  const [usd] = await q<{ id: string }>(`select id from public.treasuries where currency = 'USD'`);
  const [egp] = await q<{ id: string }>(`select id from public.treasuries where currency = 'EGP'`);

  // Opening capital so treasuries can pay things out.
  await db.exec(`
    update public.treasuries set opening_balance = 0;
    insert into public.exchange_rates(rate_date, egp_per_usd) values (current_date - 1, 50)
      on conflict (rate_date) do update set egp_per_usd = 50;
  `);

  // ------------------------------------------------------------- capital ---
  await fn('add_capital', { amount: 3000, currency: 'USD', treasury_id: usd.id, tx_date: '2026-10-01', description: 'رأس مال' });
  check('capital recorded separately from revenue', (await one<{ n: number }>(
    `select count(*)::int n from public.transactions where type = 'income'`,
  ))!.n === 0);
  await fn('add_capital', { amount: 100000, currency: 'EGP', treasury_id: egp.id, tx_date: '2026-10-01' });

  // ---------------------------------------------------------- create file ---
  const f1 = await fn<Record<string, any>>('create_file', {
    file_name: 'شقة 12 — المعادي',
    customer_name: 'أحمد المصري',
    selling_price: 12000,
    selling_currency: 'USD',
    scope: 'EG',
    nationality: 'in',
    arrival_date: '2026-11-01',
    persons: 1,
    file_date: '2026-11-01',
  });
  check('file created', !!f1.id, f1.id);
  check('file number auto-generated', /^F-\d{4,}$/.test(f1.file_number), f1.file_number);
  eq('selling price stored', f1.selling_price_usd, 12000);
  // The estimated-cost column still exists for old data but is no longer a
  // model input: profit is selling − actual cost only.
  eq('estimated cost is not used for profit', f1.expected_profit_usd, 12000);
  eq('actual profit with no costs yet', f1.actual_profit_usd, 12000);
  check('a brand-new file moves no cash',
    (await one<any>(`select count(*)::int n from public.transactions where file_id = $1`, [f1.id])).n === 0);

  // ------------------------------------------- customer receipts (income) ---
  const inc1 = await fn<Record<string, any>>('record_receipt', {
    file_id: f1.id, country_code: 'EG', amount: 5000, currency: 'USD', method: 'cash',
    tx_date: '2026-11-05', description: 'دفعة أولى', idempotency_key: 'test-inc-1',
  });
  check('income posted', !!inc1.id, inc1.id);
  await fn('record_receipt', {
    file_id: f1.id, country_code: 'EG', amount: 5000, currency: 'USD', method: 'cash',
    tx_date: '2026-11-05', description: 'دفعة أولى', idempotency_key: 'test-inc-1',
  });
  eq('duplicate submit did not double the cash', await bal('خزينة الدولار'), 8000);

  await fn('record_receipt', {
    file_id: f1.id, country_code: 'EG', amount: 90000, currency: 'EGP', exchange_rate: 48,
    method: 'cash', tx_date: '2026-11-06', description: 'دفعة بالجنيه',
  });
  eq('USD treasury after receipt', await bal('خزينة الدولار'), 8000);
  eq('EGP treasury after receipt', await bal('خزينة الجنيه'), 190000);

  // ------------------------------------------------------- actual costs ---
  const cost1 = await fn<Record<string, any>>('add_file_cost', {
    file_id: f1.id, cost_type: 'materials', country_code: 'EG', supplier: 'مورد',
    amount: 3000, currency: 'USD', cost_date: '2026-11-07', due_date: '2026-11-30',
    description: 'مواد بناء',
  });
  check('actual cost recorded', !!cost1.id, cost1.id);
  eq('unpaid cost leaves the treasury alone', await bal('خزينة الدولار'), 8000);
  let f = await one<any>(`select * from public.v_file_financials where id = $1`, [f1.id]);
  eq('incurred cost includes the unpaid one', f.actual_cost_usd, 3000);
  eq('remaining unpaid costs', f.remaining_unpaid_costs_usd, 3000);
  eq('actual profit = selling - actual cost', f.actual_profit_usd, 9000);

  const cost2 = await fn<Record<string, any>>('add_file_cost', {
    file_id: f1.id, cost_type: 'labor', country_code: 'EG', supplier: 'عمالة',
    amount: 48000, currency: 'EGP', exchange_rate: 48, cost_date: '2026-11-08',
    description: 'عمالة',
  });
  check('EGP cost recorded', !!cost2.id, cost2.id);
  f = await one<any>(`select * from public.v_file_financials where id = $1`, [f1.id]);
  eq('cost split by country (Egypt)', f.cost_eg_usd, 4000);
  eq('total actual cost in USD', f.actual_cost_usd, 4000);

  // ------------------------------------------- supplier payment (cash out) ---
  await fn('pay_file_cost', {
    cost_id: cost1.id, amount: 3000, tx_date: '2026-11-12', description: 'سداد المورد',
  });
  f = await one<any>(`select * from public.v_file_financials where id = $1`, [f1.id]);
  eq('only the other unpaid cost remains', f.remaining_unpaid_costs_usd, 1000);
  eq('supplier payment reduces treasury', await bal('خزينة الدولار'), 5000);
  eq('incurred cost unchanged by payment', f.actual_cost_usd, 4000);
  // Paying the same cost twice must not create a second expense.
  const twice = await fn<any>('pay_file_cost', { cost_id: cost1.id, amount: 100 }).catch((e) => e.message);
  check('overpaying a cost is refused', typeof twice === 'string' && /مسدد|PAID|overpay/i.test(String(twice)), twice);

  // ------------------------------------------------ costs are the only cost ---
  eq('profit follows the cost lines, not an estimate', f.actual_profit_usd, 12000 - 4000);

  // ------------------------------------ selling price edit → AR adjustment ---
  const upd = await q<{ r: any }>(`select public.update_file($1::uuid, $2::jsonb, null) as r`,
    [f1.id, JSON.stringify({ selling_price: 15000 })]);
  const updated = upd[0].r;
  eq('selling price edited', updated.selling_price_usd, 15000);
  eq('revenue follows the sale price', Number(updated.revenue_usd), 15000);
  eq('profit recalculated', Number(updated.actual_profit_usd), 11000);

  // ---------------------------------------------- journal always balanced ---
  const jb = await one<{ d: string; c: string }>(
    `select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from public.journal_lines`,
  );
  eq('journal debits = credits', jb.d, jb.c);

  // ------------------------------------------------------- void / reverse ---
  const inc2 = await fn<Record<string, any>>('add_transaction', {
    file_id: f1.id, type: 'income', amount: 1000, currency: 'USD', treasury_id: usd.id,
    tx_date: '2026-11-14', description: 'خطأ',
  });
  const beforeVoid = await bal('خزينة الدولار');
  await q(`select public.void_transaction($1::uuid, $2)`, [inc2.id, 'إلغاء']);
  eq('void reversed the cash effect', await bal('خزينة الدولار'), Number(beforeVoid) - 1000);
  const voidedRow = await one<any>(`select voided_at, is_reversal from public.transactions where id=$1`, [inc2.id]);
  check('original marked voided, not deleted', !!voidedRow.voided_at);
  check('linked reversal journal entry written', (await q(
    `select 1 from public.journal_entries where is_reversal and source_id = $1 and source_type='transaction'`, [inc2.id],
  )).length === 1);

  // -------------------------------------------------- currency exchange ---
  await fn('add_capital', { amount: 5000, currency: 'USD', treasury_id: usd.id, tx_date: '2026-11-14' });
  const fx = await fn<Record<string, any>>('exchange_currency', {
    from_treasury: usd.id, to_treasury: egp.id, amount: 1000, exchange_rate: 50,
    tx_date: '2026-11-15', description: 'تحويل',
  });
  check('fx pair created', !!fx.usd_tx && !!fx.egp_tx, fx);
  eq('USD reduced by 1000', await bal('خزينة الدولار'), 9000);
  eq('EGP increased by 50000', await bal('خزينة الجنيه'), 240000);
  check('exchange is not income', (await one<any>(
    `select count(*)::int n from public.transactions where type='income' and fx_group = $1`, [fx.fx_group],
  )).n === 0);
  const jb2 = await one<{ d: string; c: string }>(
    `select coalesce(sum(debit),0) d, coalesce(sum(credit),0) c from public.journal_lines`,
  );
  eq('journal still balanced after FX', jb2.d, jb2.c);

  // ------------------------------------------------- personal withdrawal ---
  const wd = await fn<Record<string, any>>('add_withdrawal', {
    person_name: 'محمود', amount: 500, currency: 'EGP', treasury_id: egp.id,
    tx_date: '2026-11-16', description: 'سحب شخصي', subtype: 'owner_drawing',
  });
  check('withdrawal posted', !!wd.id);
  const person = await one<any>(`select * from public.v_person_balances where person_key = 'محمود'`);
  eq('person withdrawn EGP', person.withdrawn_egp, 500);
  const profitAfterWithdrawal = await one<any>(`select actual_profit_usd from public.v_file_financials where id=$1`, [f1.id]);
  eq('withdrawal does not affect file profit', profitAfterWithdrawal.actual_profit_usd, 11000);
  await fn('add_withdrawal_return', {
    person_name: 'محمود', amount: 200, currency: 'EGP', treasury_id: egp.id,
    tx_date: '2026-11-17', description: 'إرجاع جزء',
  });
  const person2 = await one<any>(`select * from public.v_person_balances where person_key = 'محمود'`);
  eq('net withdrawal after return', person2.net_egp, 300);

  // -------------------------------------------- historical rate preserved ---
  await db.exec(`insert into public.exchange_rates(rate_date, egp_per_usd) values (current_date, 60)
                 on conflict (rate_date) do update set egp_per_usd = 60`);
  const incRow = await one<any>(`select exchange_rate, amount_usd from public.transactions where id = $1`, [inc1.id]);
  eq('historical rate untouched by new rate', incRow.exchange_rate, 50);
  eq('historical USD equivalent untouched', incRow.amount_usd, 5000);

  // ---------------------------------------------------------- bulk paste ---
  const bulk = await fn<any>('create_files_bulk', [
    { file_name: 'ملف أ', customer_name: 'عميل أ', selling_price: 1000, estimated_cost: 700, file_date: '2026-11-18' },
    { file_name: 'ملف ب', customer_name: 'عميل ب', selling_price: 2000, estimated_cost: 1500, file_date: '2026-11-19' },
    { file_name: '', selling_price: 500, file_date: '2026-11-20' },
    { file_name: 'ملف د', selling_price: -5, file_date: '2026-11-21' },
  ]);
  eq('bulk created valid rows', bulk.created, 2);
  eq('bulk reported invalid rows', bulk.errors.length, 2);
  console.log('   bulk errors:', JSON.stringify(bulk.errors));

  const bulkTx = await fn<any>('add_transactions_bulk', [
    { file_id: f1.id, type: 'expense', amount: 100, currency: 'USD', treasury_id: usd.id, tx_date: '2026-11-22', description: 'أ' },
    { file_id: f1.id, type: 'expense', amount: -5, currency: 'USD', treasury_id: usd.id, tx_date: '2026-11-22', description: 'ب' },
    { file_id: f1.id, type: 'expense', amount: 100, currency: 'EGP', treasury_id: usd.id, tx_date: '2026-11-22', description: 'عملة خطأ' },
  ]);
  eq('bulk tx created valid rows', bulkTx.created, 1);
  eq('bulk tx reported invalid rows', bulkTx.errors.length, 2);

  // -------------------------------------------------- validation guards ---
  await expectThrow('negative amount rejected', fn('add_transaction', {
    file_id: f1.id, type: 'income', amount: -1, currency: 'USD', treasury_id: usd.id,
  }), 'المبلغ');
  await expectThrow('currency mismatch rejected', fn('add_transaction', {
    file_id: f1.id, type: 'income', amount: 1, currency: 'USD', treasury_id: egp.id,
  }), 'عملة');
  await expectThrow('overdraft exchange rejected', fn('exchange_currency', {
    from_treasury: egp.id, to_treasury: usd.id, amount: 999999999,
  }), 'الرصيد');

  // ------------------------------------------------------------ reports ---
  const dash = await fn<any>('dashboard_report', {});
  check('dashboard totals computed', Number(dash.totals.files_count) >= 3, dash.totals.files_count);
  check('dashboard reports profit', Number(dash.totals.total_profit_usd) > 0, dash.totals);
  check('reporting rate exposed', Number(dash.reporting_rate) > 0, dash.reporting_rate);

  const grid = await fn<any>('files_report', { search: 'المعادي' });
  eq('search filter works', grid.rows.length, 1);
  check('grid totals present', grid.totals && grid.totals.count === 1, grid.totals);

  const tb = await fn<any>('trial_balance', {});
  eq('trial balance balanced', tb.totals.debit, tb.totals.credit);

  const bs = await fn<any>('balance_sheet', {});
  eq('balance sheet balances', bs.totals.balanced, 0);

  const ledger = await fn<any>('general_ledger', { account_code: '1010' });
  check('general ledger returns rows', ledger.rows.length > 0);

  const fin = await fn<any>('financial_report', { date_from: '2026-11-01', date_to: '2026-11-30' });
  check('financial report by type', Array.isArray(fin.by_type) && fin.by_type.length > 0);

  // closing a file then locking it
  await q(`select public.close_file($1::uuid)`, [f1.id]);
  await expectThrow('cannot post to archived file', (async () => {
    await q(`select public.archive_file($1::uuid)`, [f1.id]);
    return fn('add_transaction', { file_id: f1.id, type: 'income', amount: 10, currency: 'USD', treasury_id: usd.id });
  })(), 'LOCKED');

  const delPosted = await q(`select public.delete_file($1::uuid)`, [f1.id]).then(() => false).catch(() => true);
  check('cannot delete a file with financial activity', delPosted);

  // ---------------------------------------------------------- audit log ---
  check('audit trail written', (await one<any>(`select count(*)::int n from public.audit_log`)).n > 0);

  await db.close();

  console.log(`\n${passed} assertions passed, ${failures.length} failed`);
  if (failures.length) {
    console.error('\nFAILURES:\n' + failures.map((f) => ' - ' + f).join('\n'));
    process.exit(1);
  }
  console.log('✓ accounting engine verified');
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
