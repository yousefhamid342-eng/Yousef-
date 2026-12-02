/**
 * UI contract test — the screens and the database agree.
 *
 * Every field a page or component binds to must exist in the server payload
 * with the right shape. This catches "the screen shows undefined" without a
 * browser, and it fails the build if a migration drops a column the UI reads.
 *
 *   npx tsx src/db/tests/ui-contract.mts     (or: npm run verify)
 */
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
const db = await PGlite.create({ dataDir: path.join(os.tmpdir(), `ui-${Date.now()}`) });
for (const f of fs.readdirSync('supabase/migrations').filter(x=>x.endsWith('.sql')).sort())
  await db.exec(fs.readFileSync(path.join('supabase/migrations',f),'utf8'));
const q=async(s:string,p?:any[])=>(await db.query<any>(s,p as never)).rows;
let pass=0, fail=0;
const ok=(l:string,c:boolean,d?:unknown)=>{ if(c)pass++; else {fail++; console.log('  ✗',l, d===undefined?'':JSON.stringify(d).slice(0,300));} };
const has=(o:any,k:string)=>o!=null && Object.prototype.hasOwnProperty.call(o,k);

await db.exec(`insert into public.app_users(username,pin_hash,role) values('t',repeat('a',64),'admin')`);
const uid=(await q(`select id from public.app_users limit 1`))[0].id;
await db.exec(`select set_config('app.user_id','${uid}',false)`);

// a regular BOTH file and a visa file, plus one receipt and one cost each
const reg=(await q(`select public.create_file($1::jsonb) r`,[JSON.stringify({file_name:'R',customer_name:'C',selling_price:12000,selling_currency:'USD',scope:'BOTH',nationality:'in',arrival_date:'2026-11-01',persons:3,file_date:'2026-11-01'})]))[0].r;
await q(`select public.record_receipt($1::jsonb)`,[JSON.stringify({file_id:reg.id,country_code:'EG',amount:3000,currency:'USD',method:'bank',tx_date:'2026-11-05'})]);
await q(`select public.record_receipt($1::jsonb)`,[JSON.stringify({file_id:reg.id,country_code:'JO',amount:1000,currency:'USD',method:'cash',tx_date:'2026-11-06'})]);
await q(`select public.add_file_cost($1::jsonb)`,[JSON.stringify({file_id:reg.id,country_code:'JO',amount:2000,currency:'USD',cost_type:'ticket',supplier:'X',cost_date:'2026-11-04',due_date:'2026-11-20'})]);
const visa=(await q(`select public.create_file($1::jsonb) r`,[JSON.stringify({file_name:'V',customer_name:'Z',file_type:'visa_only',scope:'JO',nationality:'bd',persons:2,visa_unit_price:1500,visa_unit_cost:1000,arrival_date:'2026-11-10',file_date:'2026-11-10'})]))[0].r;

// ---- the file view fields a screen binds to
const vf=(await q(`select * from public.v_file_financials where id in ($1,$2)`,[reg.id,visa.id]));
const r=vf.find((x:any)=>x.id===reg.id);
const v=vf.find((x:any)=>x.id===visa.id);
for (const k of ['scope','nationality','nationality_name','arrival_date','persons','month_start','payment_status',
                 'cost_eg_usd','cost_jo_usd','cost_paid_usd','received_eg_usd','received_jo_usd',
                 'paid_in_treasury_usd','paid_in_bank_usd','cash_gap_usd','actual_cost_usd','actual_profit_usd',
                 'remaining_customer_balance_usd','customer_overpayment_usd','remaining_unpaid_costs_usd','visa_unit_price','visa_unit_cost'])
  ok(`file view has ${k}`, has(r,k), Object.keys(r));
ok('BOTH file: EG receipts 3000', Number(r.received_eg_usd)===3000, r.received_eg_usd);
ok('BOTH file: JO receipts 1000', Number(r.received_jo_usd)===1000, r.received_jo_usd);
ok('channel split: bank 3000', Number(r.paid_in_bank_usd)===3000, r.paid_in_bank_usd);
ok('channel split: treasury 1000', Number(r.paid_in_treasury_usd)===1000, r.paid_in_treasury_usd);
ok('BOTH file: cost split JO 2000 / EG 0', Number(r.cost_jo_usd)===2000 && Number(r.cost_eg_usd)===0, {eg:r.cost_eg_usd, jo:r.cost_jo_usd});
ok('payment_status is a known state', ['unpaid','partial','paid','overpaid','late'].includes(r.payment_status), r.payment_status);
ok('visa file: selling = 3000', Number(v.selling_price_usd)===3000, v.selling_price_usd);
ok('visa file: scope JO / USD', v.scope==='JO' && v.selling_currency==='USD', {scope:v.scope, cur:v.selling_currency});
ok('visa file: per-person prices exposed', Number(v.visa_unit_price)===1500 && Number(v.visa_unit_cost)===1000);

// ---- cost lines carry the date the screen shows
const costs=(await q(`select public.file_costs_report($1::uuid) r`,[reg.id]))[0].r;
ok('cost line has cost_date', has(costs[0],'cost_date'), costs[0]);
ok('cost line has due_date', has(costs[0],'due_date'), costs[0]);
ok('cost line has remaining', has(costs[0],'remaining'), costs[0]);

// ---- dashboard: the two main boxes only, plus every KPI the screen prints
const d=(await q(`select public.dashboard_report() r`))[0].r;
ok('dashboard treasuries = only cash boxes', (d.treasuries as any[]).every(t=>['خزينة الدولار','خزينة الجنيه'].includes(t.name)), (d.treasuries as any[]).map(t=>t.name));
ok('dashboard has 2 boxes', (d.treasuries as any[]).length===2, (d.treasuries as any[]).length);
for (const k of ['files_count','total_sales_usd','total_actual_cost_usd','net_profit_usd','outstanding_customer_usd',
                 'outstanding_supplier_usd','total_collections_usd','total_spent_usd','cost_eg_usd','cost_jo_usd',
                 'eg_files','jo_files','both_files','visa_files','open_files','closed_files'])
  ok(`dashboard totals has ${k}`, has(d.totals,k), Object.keys(d.totals));
ok('dashboard no longer exposes an estimated-cost KPI',
   !has(d.totals,'total_estimated_cost_usd') && !has(d.totals,'total_expected_profit_usd'), Object.keys(d.totals));
ok('dashboard: both_files counts the shared file', Number(d.totals.both_files)>=1, d.totals.both_files);

// ---- monthly report: the shape the reports screen binds to
const m=(await q(`select public.monthly_report($1::jsonb) r`,[JSON.stringify({month:'2026-11-01'})]))[0].r;
for (const k of ['files_count','selling_usd','cost_usd','profit_usd','paid_usd','remaining_customer_usd','payables_usd','visa_files'])
  ok(`monthly files has ${k}`, has(m.files,k), Object.keys(m.files));
for (const k of ['receipts_usd','supplier_paid_usd','expenses_usd','withdrawals_normal_usd','withdrawals_personal_usd','transfers_usd'])
  ok(`monthly cash has ${k}`, has(m.cash,k), Object.keys(m.cash));
ok('monthly accounts carry opening/in/out/closing', (m.accounts as any[]).every(a=>has(a,'opening')&&has(a,'in')&&has(a,'out')&&has(a,'closing')), m.accounts?.[0]);

// ---- treasury: month roll-up + no direct balance edit path
const tm=(await q(`select public.treasury_months() r`))[0].r as any[];
ok('treasury months have the four figures', tm.length>0 && tm.every(t=>has(t,'opening_balance')&&has(t,'money_in')&&has(t,'money_out')&&has(t,'closing_balance')), tm[0]);
const derivable=tm.every(t=>Math.abs(Number(t.opening_balance)+Number(t.money_in)-Number(t.money_out)-Number(t.closing_balance))<0.011);
ok('closing = opening + in - out for every box', derivable, tm[0]);
const setter=(await q(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ('set_treasury_balance','update_treasury_balance','treasury_set_balance')`));
ok('no function can set a balance directly', setter.length===0, setter);

// ---- nationalities drive the dropdown, extensible without code
const nats=(await q(`select public.list_nationalities() r`))[0].r as any[];
ok('nationalities list is non-empty', nats.length>=5, nats.length);
const created=(await q(`select public.create_nationality($1::jsonb) r`,[JSON.stringify({name_ar:'سوداني'})]))[0].r;
ok('a nationality can be added at runtime', !!created.code, created);
const nats2=(await q(`select public.list_nationalities() r`))[0].r as any[];
ok('the new nationality appears in the list', nats2.some(n=>n.name_ar==='سوداني'), nats2.map(n=>n.name_ar));

// ---- an internal transfer actually moves the two balances, and never the profit
const mainBox = (await q(`select id from public.treasuries where kind='cash' and currency='USD' and is_active limit 1`))[0].id;
const visaBox = (await q(`select id from public.treasuries where kind='credit' and currency='USD' and is_active limit 1`))[0].id;
await q(`select public.add_capital($1::jsonb)`, [JSON.stringify({ amount: 1000, currency: 'USD', treasury_id: mainBox, tx_date: '2026-11-01' })]);
const boxBal = async (id: string) =>
  Number((await q(`select current_balance from public.v_treasury_balances where id=$1`, [id]))[0].current_balance);
const beforeMain = await boxBal(mainBox);
const beforeVisa = await boxBal(visaBox);
const profitBefore = Number((await q(`select public.dashboard_report() r`))[0].r.totals.net_profit_usd);
await q(`select public.transfer_funds($1::jsonb)`, [JSON.stringify({
  from_treasury: mainBox, to_treasury: visaBox, amount: 250, tx_date: '2026-11-02',
})]);
ok('a transfer debits the paying box', (beforeMain - await boxBal(mainBox)) === 250, { beforeMain, after: await boxBal(mainBox) });
ok('a transfer credits the receiving box', ((await boxBal(visaBox)) - beforeVisa) === 250, { beforeVisa, after: await boxBal(visaBox) });
ok('a transfer does not change profit',
  Number((await q(`select public.dashboard_report() r`))[0].r.totals.net_profit_usd) === profitBefore);
const legs = await q(`select type, cash_change from public.v_treasury_ledger where treasury_id in ($1,$2) and type like 'transfer%'`, [mainBox, visaBox]);
ok('both legs carry a cash effect', legs.every((l: any) => Number(l.cash_change) !== 0), legs);

// ---- closing a file warns before it happens and loses nothing
const chk = (await q(`select public.close_check($1::uuid) r`, [reg.id]))[0].r;
for (const k of ['can_close', 'warnings', 'remaining_customer_usd', 'payables_usd', 'unrecorded_costs', 'unreviewed_transactions'])
  ok(`close_check has ${k}`, has(chk, k), Object.keys(chk));
ok('close_check lists the unpaid customer balance', (chk.warnings as string[]).some(w => w.includes('العميل')), chk.warnings);
const before = (await q(`select remaining_customer_balance_usd from public.v_file_financials where id=$1`, [reg.id]))[0].remaining_customer_balance_usd;
await q(`select public.close_file($1::uuid)`, [reg.id]);
const after = (await q(`select status, remaining_customer_balance_usd from public.v_file_financials where id=$1`, [reg.id]))[0];
ok('closing kept the remaining balance', Number(after.remaining_customer_balance_usd) === Number(before), { before, after });
ok('closing set the status', after.status === 'closed', after.status);
await q(`select public.reopen_file($1::uuid)`, [reg.id]);
const reopened = (await q(`select status from public.files where id=$1`, [reg.id]))[0].status;
ok('reopen works and is logged', reopened === 'open', reopened);
const reopenLog = (await q(`select count(*)::int n from public.audit_log where table_name='files' and record_id=$1`, [reg.id]))[0].n;
ok('reopen wrote an audit row', reopenLog > 0, reopenLog);

// ---- 'completed' is a real file state
await q(`select public.update_file($1::uuid, $2::jsonb, null)`, [reg.id, JSON.stringify({ status: 'completed' })]);
const done = (await q(`select status from public.files where id=$1`, [reg.id]))[0].status;
ok('a file can be marked completed', done === 'completed', done);
await q(`select public.update_file($1::uuid, $2::jsonb, null)`, [reg.id, JSON.stringify({ status: 'open' })]);

// ---- cash book survives the generated-column rebuild
// drop column ... cascade removes every view built on cash_usd/cash_egp; 0014
// must recreate them or the whole migration fails on a clean database.
const bookFn = (await q(`select public.treasury_ledger_book($1::jsonb) r`, ['{}']))[0].r as any[];
ok('treasury ledger book is callable', Array.isArray(bookFn), typeof bookFn);
ok('ledger rows carry withdrawal_kind', bookFn.length === 0 || has(bookFn[0], 'withdrawal_kind'), bookFn[0] && Object.keys(bookFn[0]));

// ---- both withdrawal kinds exist and are separable
const box = (await q(`select id from public.treasuries where name='خزينة الدولار' limit 1`))[0].id;
// 'adjustment' is the one inflow that may stand without a file (capital in).
// Measure the delta: other scenarios already moved this box.
const balBefore = Number((await q(`select current_balance from public.v_treasury_balances where id=$1`, [box]))[0].current_balance);
await q(`select public.add_transaction($1::jsonb)`,
  [JSON.stringify({ type:'adjustment', subtype:'in', amount:1000, currency:'USD', treasury_id:box, tx_date:'2026-11-01' })]);
await q(`select public.add_personal_withdrawal($1::jsonb)`,
  [JSON.stringify({ person_name:'O', amount:150, currency:'USD', treasury_id:box, tx_date:'2026-11-02' })]);
await q(`select public.add_regular_withdrawal($1::jsonb)`,
  [JSON.stringify({ person_name:'B', amount:50, currency:'USD', treasury_id:box, tx_date:'2026-11-03' })]);
const wd = (await q(`select public.treasury_ledger_book($1::jsonb) r`,
  [JSON.stringify({ type:'withdrawal' })]))[0].r as any[];
const personal = wd.filter((x:any)=>x.withdrawal_kind==='personal');
const normal = wd.filter((x:any)=>x.withdrawal_kind!=='personal');
ok('personal withdrawal is tagged personal', personal.length===1 && Number(personal[0].amount)===150, wd);
ok('regular withdrawal stays normal', normal.length===1 && Number(normal[0].amount)===50, wd);
const wdBal = Number((await q(`select current_balance from public.v_treasury_balances where id=$1`, [box]))[0].current_balance);
ok('both withdrawals left the treasury (+1000 -150 -50)', Math.round((wdBal - balBefore) * 100) === 80000, { balBefore, wdBal });

// ---- a file's cost lines are readable through file_detail
const fd = (await q(`select public.file_detail($1::uuid) r`, [reg.id]))[0].r;
ok('file_detail returns the cost lines', Array.isArray(fd.costs) && fd.costs.length >= 1, fd.costs);
ok('file_detail cost line has paid_amount', has(fd.costs[0], 'paid_amount'), Object.keys(fd.costs[0]));

// ---- 0015: «عبد المقصود» is a USD-only box that never reaches the dashboard
const abBox = (await q(`select id, currency, kind, is_default, account_code
                          from public.treasuries where name='عبد المقصود'`))[0];
ok('عبد المقصود exists', !!abBox, abBox);
ok('عبد المقصود is USD-only', abBox?.currency === 'USD', abBox);
ok('عبد المقصود has its own ledger account', abBox?.account_code === '1125', abBox);
ok('عبد المقصود is not a default box', abBox?.is_default === false, abBox);

let egpOnAbRefused = false;
try {
  await q(`select public.add_transaction($1::jsonb)`, [JSON.stringify({
    type: 'adjustment', subtype: 'in', amount: 1000, currency: 'EGP',
    treasury_id: abBox.id, tx_date: '2026-11-01' })]);
} catch { egpOnAbRefused = true; }
ok('an EGP movement on عبد المقصود is refused', egpOnAbRefused);

await q(`select public.add_transaction($1::jsonb)`, [JSON.stringify({
  type: 'adjustment', subtype: 'in', amount: 5000, currency: 'USD',
  treasury_id: box, tx_date: '2026-11-01' })]);
await q(`select public.transfer_funds($1::jsonb)`, [JSON.stringify({
  from_treasury: box, to_treasury: abBox.id, amount: 1000, tx_date: '2026-11-02' })]);
const abBal = async () => Number((await q(
  `select current_balance from public.v_treasury_balances where id=$1`, [abBox.id]))[0].current_balance);
ok('a USD transfer funds عبد المقصود', (await abBal()) === 1000, await abBal());

const dashBeforeTransfer = (await q(`select public.dashboard_report('{}'::jsonb) r`))[0].r;
await q(`select public.transfer_funds($1::jsonb)`, [JSON.stringify({
  from_treasury: box, to_treasury: abBox.id, amount: 500, tx_date: '2026-11-02' })]);
const dashAb = (await q(`select public.dashboard_report('{}'::jsonb) r`))[0].r;
ok('عبد المقصود is absent from the dashboard balances',
  !(dashAb.treasuries as any[]).some((t: any) => t.name === 'عبد المقصود'),
  (dashAb.treasuries as any[]).map((t: any) => t.name));
ok('an internal transfer changes neither revenue nor cost',
  Number(dashAb.totals.total_collections_usd) === Number(dashBeforeTransfer.totals.total_collections_usd) &&
  Number(dashAb.totals.total_actual_cost_usd) === Number(dashBeforeTransfer.totals.total_actual_cost_usd) &&
  Number(dashAb.totals.net_profit_usd) === Number(dashBeforeTransfer.totals.net_profit_usd),
  { before: dashBeforeTransfer.totals, after: dashAb.totals });

// ---- 0015: archiving removes a file from every active number
const arch = (await q(`select public.create_file($1::jsonb) r`, [JSON.stringify({
  file_name: 'ARCHIVE-ME', customer_name: 'A', file_type: 'regular', scope: 'EG',
  nationality: 'in', arrival_date: '2026-11-01', file_date: '2026-11-01',
  persons: 1, selling_price: 6000, selling_currency: 'USD' })]))[0].r;
const keep = (await q(`select public.create_file($1::jsonb) r`, [JSON.stringify({
  file_name: 'KEEP-ME', customer_name: 'K', file_type: 'regular', scope: 'EG',
  nationality: 'in', arrival_date: '2026-11-01', file_date: '2026-11-01',
  persons: 1, selling_price: 4000, selling_currency: 'USD' })]))[0].r;

await q(`select public.record_receipt($1::jsonb)`, [JSON.stringify({
  file_id: arch.id, amount: 2500, currency: 'USD', country_code: 'EG', method: 'cash', tx_date: '2026-11-03' })]);
await q(`select public.record_receipt($1::jsonb)`, [JSON.stringify({
  file_id: keep.id, amount: 1500, currency: 'USD', country_code: 'EG', method: 'cash', tx_date: '2026-11-03' })]);
const archCost = (await q(`select public.add_file_cost($1::jsonb) r`, [JSON.stringify({
  file_id: arch.id, cost_type: 'visa', country_code: 'EG', supplier: 'S',
  amount: 800, currency: 'USD', cost_date: '2026-11-03' })]))[0].r;
await q(`select public.pay_file_cost($1::jsonb)`, [JSON.stringify({
  cost_id: archCost.id, amount: 800, method: 'cash', tx_date: '2026-11-04' })]);

const beforeArch = Number((await q(
  `select current_balance from public.v_treasury_balances where id=$1`, [box]))[0].current_balance);
const dBefore = (await q(`select public.dashboard_report('{}'::jsonb) r`))[0].r;

const preview = (await q(`select public.archive_preview($1::uuid) r`, [arch.id]))[0].r;
ok('the archive preview names the boxes it will move',
  Array.isArray(preview.treasury_effects) && preview.treasury_effects.length >= 1, preview.treasury_effects);

await q(`select public.archive_file($1::uuid)`, [arch.id]);
const afterArch = Number((await q(
  `select current_balance from public.v_treasury_balances where id=$1`, [box]))[0].current_balance);
ok('archiving removes the receipt and the cost from the box', beforeArch - afterArch === 1700, { beforeArch, afterArch });

const dAfter = (await q(`select public.dashboard_report('{}'::jsonb) r`))[0].r;
ok('archiving removes the file revenue from the dashboard',
  Number(dBefore.totals.total_collections_usd) - Number(dAfter.totals.total_collections_usd) === 2500,
  { before: dBefore.totals.total_collections_usd, after: dAfter.totals.total_collections_usd });
ok('archiving removes the file cost from the dashboard',
  Number(dBefore.totals.total_actual_cost_usd) - Number(dAfter.totals.total_actual_cost_usd) === 800,
  { before: dBefore.totals.total_actual_cost_usd, after: dAfter.totals.total_actual_cost_usd });

const archView = (await q(
  `select received_total_usd, actual_cost_usd, actual_profit_usd from public.v_file_financials where id=$1`, [arch.id]))[0];
ok('an archived file reports zero revenue, cost and profit',
  Number(archView.received_total_usd) === 0 && Number(archView.actual_cost_usd) === 0 &&
  Number(archView.actual_profit_usd) === 0, archView);
ok('an archived file has no rows in the cash book',
  (await q(`select count(*)::int n from public.v_treasury_ledger where file_id=$1`, [arch.id]))[0].n === 0);
ok('an archived file has no rows in the general ledger',
  (await q(`select count(*)::int n from public.v_general_ledger where file_id=$1`, [arch.id]))[0].n === 0);
ok('an archived file is absent from أحدث الحركات',
  !( (await q(`select public.recent_activity(200) r`))[0].r as any[] )
    .some((r: any) => r.file_number === preview.file_number));
ok('the live file is untouched by the archive',
  Number((await q(`select received_total_usd from public.v_file_financials where id=$1`, [keep.id]))[0].received_total_usd) === 1500);

// idempotency: a status flip cannot double-count
await q(`select public.archive_file($1::uuid)`, [arch.id]);
await q(`select public.archive_file($1::uuid)`, [arch.id]);
ok('archiving three times still subtracts once',
  Number((await q(`select current_balance from public.v_treasury_balances where id=$1`, [box]))[0].current_balance) === afterArch);

await q(`select public.restore_file($1::uuid)`, [arch.id]);
ok('restoring brings the exact money back',
  Number((await q(`select current_balance from public.v_treasury_balances where id=$1`, [box]))[0].current_balance) === beforeArch);
await q(`select public.restore_file($1::uuid)`, [arch.id]);
ok('restoring twice does not add twice',
  Number((await q(`select current_balance from public.v_treasury_balances where id=$1`, [box]))[0].current_balance) === beforeArch);
for (let i = 0; i < 2; i += 1) {
  await q(`select public.archive_file($1::uuid)`, [arch.id]);
  await q(`select public.restore_file($1::uuid)`, [arch.id]);
}
ok('two archive/restore cycles leave the balance exactly where it started',
  Number((await q(`select current_balance from public.v_treasury_balances where id=$1`, [box]))[0].current_balance) === beforeArch);

await q(`select public.archive_file($1::uuid)`, [arch.id]);
let archivedLocked = false;
try {
  await q(`select public.record_receipt($1::jsonb)`, [JSON.stringify({
    file_id: arch.id, amount: 100, currency: 'USD', country_code: 'EG', method: 'cash', tx_date: '2026-11-05' })]);
} catch { archivedLocked = true; }
ok('an archived file refuses new money', archivedLocked);

const restored = (await q(`select status, status_before_archive from public.files where id=$1`, [arch.id]))[0];
ok('the pre-archive status is remembered for the restore',
  restored.status === 'archived' && restored.status_before_archive === 'open', restored);

// ---- file months feed the month switcher
const fm=(await q(`select public.file_months() r`))[0].r as any[];
ok('file_months lists 11/2026', fm.some(m=>m.month_start==='2026-11-01'), fm);

console.log(`\n${pass} passed, ${fail} failed`);
await db.close();
process.exit(fail?1:0);
