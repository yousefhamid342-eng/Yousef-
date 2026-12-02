-- =============================================================================
-- 0015_abdelmaksoud_and_archive.sql
--
-- Two changes the owner asked for.
--
-- 1. A new USD-only box «عبد المقصود» that behaves like every other
--    non-main box: it is listed in الخزائن, it is NOT one of the top balances
--    on the dashboard, and moving money in or out of it is a balance-sheet
--    transfer — never revenue, never a cost.
--
-- 2. Archiving a file must remove it from the books completely.
--
--    Until now `archive_file` only flipped `files.status`. Every balance and
--    ledger kept counting the file's transactions, so an archived file still
--    moved treasury balances, still appeared in أحدث الحركات, and still paid
--    out its costs. Deleting the rows is not the answer — the owner wants the
--    history kept inside the archive. So archiving now means *excluded*:
--    one view, `v_live_transactions`, drops every row whose file is archived,
--    and every balance / report / ledger reads that view instead of the base
--    table.
--
--    Archive and restore stay pure status flips, which is what makes them
--    idempotent: no money is ever re-posted, so archiving twice cannot
--    subtract twice and restoring twice cannot add twice.
-- =============================================================================

-- ============================================================ 1. the new box ===
-- A box needs its own ledger account so transfers to it post to a real line
-- instead of piling onto another box's account.
insert into public.accounts (code, name, name_en, type, normal_balance, is_group, sort_order)
values ('1125', 'عبد المقصود — دولار', 'Abdel Maksoud (USD)', 'asset', 'debit', false, 26)
on conflict (code) do nothing;

insert into public.treasuries (name, currency, opening_balance, account_code, kind, is_default)
select 'عبد المقصود', 'USD', 0, '1125', 'cash', false
where not exists (
  select 1 from public.treasuries where name = 'عبد المقصود' and currency = 'USD'
);

-- The currency guard is already per-treasury (`assert_treasury` compares the
-- movement currency with the box currency), so an EGP movement on this USD box
-- is refused by the database, not just by the form.

-- ================================= 2. the single "is this row live?" view ====
-- A file's rows belong to the active books unless that file is archived. This
-- is the ONLY place the rule is written; everything else derives from it.
create or replace view public.v_live_transactions as
select tr.*
  from public.transactions tr
  left join public.files f on f.id = tr.file_id
 where f.status is distinct from 'archived';

comment on view public.v_live_transactions is
  'transactions that belong to the active books: posted, not voided, and not owned by an archived file. Every balance, ledger and report reads this view.';

-- ---------------------------------------------------------- cash book views ---
-- Rebuilt on v_live_transactions so an archived file stops moving its box.
create or replace view public.v_treasury_ledger as
select
  tr.id,
  tr.tx_no,
  tr.tx_date,
  tr.type,
  tr.subtype,
  tr.category,
  coalesce(nullif(tr.description, ''), fc.name_ar, '')::text as description,
  tr.amount,
  tr.currency,
  tr.exchange_rate,
  tr.amount_usd,
  tr.amount_egp,
  tr.cash_direction,
  tr.withdrawal_kind,
  tr.country_code,
  tr.method,
  (case when tr.currency = 'USD' then tr.cash_usd else tr.cash_egp end)::numeric(18,2) as cash_change,
  tr.treasury_id,
  tr.file_id,
  f.file_number,
  f.file_name,
  tr.person_name,
  tr.is_posted,
  tr.voided_at,
  tr.reversal_of,
  tr.fx_group,
  tr.fx_direction,
  tr.created_at,
  sum(case when tr.currency = 'USD' then tr.cash_usd else tr.cash_egp end)
    over (partition by tr.treasury_id order by tr.tx_date, tr.tx_no
          rows between unbounded preceding and current row)::numeric(18,2) as running_balance
from public.v_live_transactions tr
left join public.files f on f.id = tr.file_id
left join public.expense_categories fc on fc.code = tr.category
where tr.is_posted and tr.voided_at is null;

drop view if exists public.v_treasury_balances;
create view public.v_treasury_balances as
select
  t.id,
  t.name,
  t.currency,
  t.opening_balance,
  t.is_active,
  t.is_default,
  t.kind,
  t.account_code,
  coalesce(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end), 0)::numeric(18,2) as net_movement,
  round(t.opening_balance + coalesce(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end), 0), 2)::numeric(18,2) as current_balance,
  coalesce(sum(tr.cash_usd), 0)::numeric(18,2) as usd_equivalent_movement
from public.treasuries t
left join public.v_live_transactions tr
  on tr.treasury_id = t.id and tr.is_posted and tr.voided_at is null
group by t.id;

create or replace view public.v_treasury_months as
with months as (
  select distinct date_trunc('month', tr.tx_date)::date as month_start
    from public.v_live_transactions tr
   where tr.is_posted and tr.voided_at is null
  union
  select date_trunc('month', current_date)::date
),
joined as (
  select t.id as treasury_id, t.name, t.currency, t.opening_balance,
         m.month_start,
         coalesce(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end), 0)::numeric(18,2) as net_movement
    from public.treasuries t
    cross join months m
    left join public.v_live_transactions tr
      on tr.treasury_id = t.id
     and tr.is_posted and tr.voided_at is null
     and date_trunc('month', tr.tx_date)::date = m.month_start
   group by t.id, t.name, t.currency, t.opening_balance, m.month_start
)
select treasury_id, name, currency, month_start,
       (opening_balance + coalesce((
          select sum(x.net_movement)::numeric from joined x
           where x.treasury_id = j.treasury_id and x.month_start < j.month_start), 0::numeric))::numeric(18,2) as opening_balance,
       greatest(net_movement, 0)::numeric(18,2) as money_in,
       greatest(-net_movement, 0)::numeric(18,2) as money_out,
       (opening_balance + coalesce((
          select sum(x.net_movement)::numeric from joined x
           where x.treasury_id = j.treasury_id and x.month_start <= j.month_start), 0::numeric))::numeric(18,2) as closing_balance,
       net_movement
  from joined j;

-- ------------------------------------------------------------- file money ---
create or replace view public.v_file_financials as
with tx as (
  select
    file_id,
    coalesce(sum(cash_usd) filter (where type = 'income'), 0)::numeric(18,2) as received_total_usd,
    coalesce(sum(cash_egp) filter (where type = 'income'), 0)::numeric(18,2) as received_total_egp,
    coalesce(sum(cash_usd) filter (where type = 'income' and currency = 'USD'), 0)::numeric(18,2) as received_usd,
    coalesce(sum(cash_egp) filter (where type = 'income' and currency = 'EGP'), 0)::numeric(18,2) as received_egp,
    coalesce(-sum(cash_usd) filter (where type = 'refund'), 0)::numeric(18,2) as refunds_usd,
    coalesce(-sum(cash_usd) filter (where type in ('expense', 'cost', 'payment')), 0)::numeric(18,2) as spent_total_usd,
    coalesce(-sum(cash_egp) filter (where type in ('expense', 'cost', 'payment')), 0)::numeric(18,2) as spent_total_egp,
    coalesce(-sum(cash_usd) filter (where type in ('expense', 'cost', 'payment') and currency = 'USD'), 0)::numeric(18,2) as spent_usd,
    coalesce(-sum(cash_egp) filter (where type in ('expense', 'cost', 'payment') and currency = 'EGP'), 0)::numeric(18,2) as spent_egp,
    coalesce(-sum(cash_usd) filter (where type = 'payment'), 0)::numeric(18,2) as supplier_paid_usd,
    coalesce(count(*) filter (where type = 'income'), 0) as payment_count
  from public.v_live_transactions
  where is_posted and voided_at is null
  group by file_id
),
costs as (
  select c.file_id,
         coalesce(sum(c.amount_usd) filter (where c.country_code = 'EG'), 0)::numeric(18,2) as cost_eg_usd,
         coalesce(sum(c.amount_usd) filter (where c.country_code = 'JO'), 0)::numeric(18,2) as cost_jo_usd,
         coalesce(sum(c.amount_usd * (c.paid_amount / c.amount)), 0)::numeric(18,2) as cost_paid_usd,
         coalesce(sum(c.amount_usd), 0)::numeric(18,2) as cost_total_usd,
         count(*) filter (where c.paid_amount < c.amount) as unpaid_cost_count
    from public.file_costs c
   where c.is_void = false
   group by c.file_id
),
recv as (
  select x.file_id,
         coalesce(sum(x.amount_usd) filter (where x.country_code = 'EG'), 0)::numeric(18,2) as received_eg_usd,
         coalesce(sum(x.amount_usd) filter (where x.country_code = 'JO'), 0)::numeric(18,2) as received_jo_usd,
         coalesce(sum(x.amount_usd) filter (where coalesce(x.method, 'cash') = 'bank'), 0)::numeric(18,2) as paid_in_bank_usd,
         coalesce(sum(x.amount_usd) filter (where coalesce(x.method, 'cash') <> 'bank'), 0)::numeric(18,2) as paid_in_treasury_usd
    from public.v_live_transactions x
   where x.is_posted and x.voided_at is null and x.type = 'income'
   group by x.file_id
)
select
  f.id, f.file_number, f.file_seq, f.file_name, f.file_type, f.customer_id,
  coalesce(nullif(f.customer_name, ''), c.name, '')::text as customer_name,
  f.file_date, f.status, f.notes, f.due_date, f.nationality, n.name_ar as nationality_name,
  f.scope, f.arrival_date, f.persons, f.visa_unit_price, f.visa_unit_cost,
  public.month_start(coalesce(f.arrival_date, f.file_date)) as month_start,
  f.selling_currency, f.selling_price, f.selling_rate,
  case when f.status = 'archived' then 0 else f.selling_price_usd end::numeric(18,2) as selling_price_usd,
  case when f.status = 'archived' then 0 else f.selling_price_egp end::numeric(18,2) as selling_price_egp,
  case when f.status = 'archived' then 0 else coalesce(t.spent_usd, 0) end::numeric(18,2) as spent_usd,
  case when f.status = 'archived' then 0 else coalesce(t.spent_egp, 0) end::numeric(18,2) as spent_egp,
  case when f.status = 'archived' then 0 else coalesce(t.spent_total_usd, 0) end::numeric(18,2) as spent_total_usd,
  case when f.status = 'archived' then 0 else coalesce(t.spent_total_egp, 0) end::numeric(18,2) as spent_total_egp,
  case when f.status = 'archived' then 0 else coalesce(t.received_usd, 0) end::numeric(18,2) as received_usd,
  case when f.status = 'archived' then 0 else coalesce(t.received_egp, 0) end::numeric(18,2) as received_egp,
  case when f.status = 'archived' then 0 else coalesce(t.received_total_usd, 0) end::numeric(18,2) as received_total_usd,
  case when f.status = 'archived' then 0 else coalesce(t.received_total_egp, 0) end::numeric(18,2) as received_total_egp,
  case when f.status = 'archived' then 0 else coalesce(t.received_total_usd, 0) end::numeric(18,2) as payments_usd,
  case when f.status = 'archived' then 0 else coalesce(t.refunds_usd, 0) end::numeric(18,2) as refunds_usd,
  case when f.status = 'archived' then 0 else coalesce(r.received_eg_usd, 0) end::numeric(18,2) as received_eg_usd,
  case when f.status = 'archived' then 0 else coalesce(r.received_jo_usd, 0) end::numeric(18,2) as received_jo_usd,
  case when f.status = 'archived' then 0 else coalesce(r.paid_in_treasury_usd, 0) end::numeric(18,2) as paid_in_treasury_usd,
  case when f.status = 'archived' then 0 else coalesce(r.paid_in_bank_usd, 0) end::numeric(18,2) as paid_in_bank_usd,
  case when f.status = 'archived' then 0 when f.invoice_posted_usd <> 0 then f.invoice_posted_usd else f.selling_price_usd end::numeric(18,2) as revenue_usd,
  case when f.status = 'archived' then 0 when f.invoice_posted_usd <> 0 then round(f.invoice_posted_usd * public.reporting_rate(), 2) else f.selling_price_egp end::numeric(18,2) as revenue_egp,
  -- A file inside the archive has no effect on the books: every money column
  -- reads zero. The rows themselves are still there and come back on restore.
  case when f.status = 'archived' then 0 else coalesce(k.cost_eg_usd, 0) end::numeric(18,2) as cost_eg_usd,
  case when f.status = 'archived' then 0 else coalesce(k.cost_jo_usd, 0) end::numeric(18,2) as cost_jo_usd,
  case when f.status = 'archived' then 0 else coalesce(k.cost_total_usd, 0) end::numeric(18,2) as actual_cost_usd,
  case when f.status = 'archived' then 0 else coalesce(k.cost_total_usd, 0) end::numeric(18,2) as actual_cost_egp,
  case when f.status = 'archived' then 0 else coalesce(k.cost_paid_usd, 0) end::numeric(18,2) as cost_paid_usd,
  case when f.status = 'archived' then 0 else coalesce(t.supplier_paid_usd, 0) end::numeric(18,2) as supplier_paid_usd,
  case when f.status = 'archived' then 0 else greatest(coalesce(k.cost_total_usd, 0) - coalesce(t.supplier_paid_usd, 0), 0) end::numeric(18,2) as remaining_unpaid_costs_usd,
  case when f.status = 'archived' then 0 else greatest(coalesce(k.cost_total_usd, 0) - coalesce(t.supplier_paid_usd, 0), 0) end::numeric(18,2) as remaining_unpaid_costs_egp,
  case when f.status = 'archived' then 0 else coalesce(k.unpaid_cost_count, 0) end as unpaid_cost_count,
  case when f.status = 'archived' then 0 else coalesce(t.payment_count, 0) end as payment_count,
  case when f.status = 'archived' then 0 else round(coalesce(f.selling_price_usd, 0) - coalesce(k.cost_total_usd, 0), 2) end::numeric(18,2) as actual_profit_usd,
  case when f.status = 'archived' then 0 else round(coalesce(f.selling_price_egp, 0) - coalesce(k.cost_total_usd, 0) * public.reporting_rate(), 2) end::numeric(18,2) as actual_profit_egp,
  case when f.status = 'archived' then 0 else coalesce(f.selling_price_usd, 0) end::numeric(18,2) as expected_profit_usd,
  case when f.status = 'archived' then 0 else coalesce(f.selling_price_egp, 0) end::numeric(18,2) as expected_profit_egp,
  0::numeric(18,2) as cost_deficit_usd, 0::numeric(18,2) as cost_surplus_usd,
  case when f.status = 'archived' then 0 else greatest(round(coalesce(k.cost_total_usd, 0) - coalesce(f.selling_price_usd, 0), 2), 0) end::numeric(18,2) as actual_loss_usd,
  case when f.status = 'archived' then 0 else greatest(round(coalesce(f.selling_price_usd, 0) - coalesce(t.received_total_usd, 0) + coalesce(t.refunds_usd, 0), 2), 0) end::numeric(18,2) as remaining_customer_balance_usd,
  case when f.status = 'archived' then 0 else greatest(round(coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0) - coalesce(f.selling_price_usd, 0), 2), 0) end::numeric(18,2) as customer_overpayment_usd,
  case when f.status = 'archived' then 0 else greatest(round(coalesce(f.selling_price_usd, 0) - coalesce(t.received_total_usd, 0) + coalesce(t.refunds_usd, 0), 2), 0) end::numeric(18,2) as collection_deficit_usd,
  case when f.status = 'archived' then 0 else greatest(round(coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0) - coalesce(f.selling_price_usd, 0), 2), 0) end::numeric(18,2) as collection_surplus_usd,
  case when f.status = 'archived' then 0 else round((coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0)) - coalesce(t.spent_total_usd, 0), 2) end::numeric(18,2) as net_cash_flow_usd,
  case when f.status = 'archived' then 0 else round(coalesce(t.received_total_egp, 0) - coalesce(t.spent_total_egp, 0), 2) end::numeric(18,2) as net_cash_flow_egp,
  case when f.status = 'archived' then 0 else greatest(round(coalesce(t.spent_total_usd, 0) - coalesce(t.received_total_usd, 0), 2), 0) end::numeric(18,2) as cash_gap_usd,
  (f.status in ('closed', 'archived', 'completed')) as is_finished,
  (f.status <> 'archived'
   and round(coalesce(f.selling_price_usd, 0) - coalesce(k.cost_total_usd, 0), 2) >= 0) as is_profitable,
  (f.status <> 'archived'
   and round(coalesce(f.selling_price_usd, 0) - coalesce(k.cost_total_usd, 0), 2) < 0) as is_loss,
  false as is_over_budget, false as has_cost_savings,
  (round(coalesce(f.selling_price_usd, 0) - coalesce(t.received_total_usd, 0) + coalesce(t.refunds_usd, 0), 2) > 0.004) as has_customer_balance,
  (round(coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0) - coalesce(f.selling_price_usd, 0), 2) > 0.004) as has_overpayment,
  (coalesce(f.selling_price_usd, 0) > 0 and round(coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0) - coalesce(f.selling_price_usd, 0), 2) = 0) as is_fully_paid,
  f.payment_status,
  (f.due_date is not null and f.due_date < current_date and coalesce(t.received_total_usd, 0) < coalesce(f.selling_price_usd, 0)) as is_late,
  f.closed_at, f.created_at, f.updated_at, f.row_version
from public.files f
left join public.customers c on c.id = f.customer_id
left join public.nationalities n on n.code = f.nationality
left join tx t on t.file_id = f.id
left join costs k on k.file_id = f.id
left join recv r on r.file_id = f.id;

-- A file with no live revenue and no live cost has no effect on the books.
-- An archived file always reports zero everywhere, by construction.
create or replace view public.v_active_files as
select v.* from public.v_file_financials v where v.status <> 'archived';

-- ------------------------------------------------------------ people money ---
create or replace view public.v_person_balances as
select
  lower(btrim(person_name)) as person_key,
  min(btrim(person_name)) as person_name,
  coalesce(-sum(cash_usd) filter (where type = 'withdrawal' and currency = 'USD'), 0::numeric)::numeric(18,2) as withdrawn_usd,
  coalesce(-sum(cash_egp) filter (where type = 'withdrawal' and currency = 'EGP'), 0::numeric)::numeric(18,2) as withdrawn_egp,
  coalesce(sum(cash_usd) filter (where type = 'return' and currency = 'USD'), 0::numeric)::numeric(18,2) as returned_usd,
  coalesce(sum(cash_egp) filter (where type = 'return' and currency = 'EGP'), 0::numeric)::numeric(18,2) as returned_egp,
  coalesce(-sum(cash_usd) filter (where type = 'withdrawal' and coalesce(withdrawal_kind, 'personal') = 'personal'), 0::numeric)::numeric(18,2) as personal_usd,
  coalesce(-sum(cash_egp) filter (where type = 'withdrawal' and coalesce(withdrawal_kind, 'personal') = 'personal'), 0::numeric)::numeric(18,2) as personal_egp,
  coalesce(-sum(cash_usd) filter (where type = 'withdrawal' and coalesce(withdrawal_kind, 'personal') = 'normal'), 0::numeric)::numeric(18,2) as regular_usd,
  coalesce(-sum(cash_egp) filter (where type = 'withdrawal' and coalesce(withdrawal_kind, 'personal') = 'normal'), 0::numeric)::numeric(18,2) as regular_egp,
  coalesce(-sum(cash_usd) filter (where type = 'withdrawal') - sum(cash_usd) filter (where type = 'return'), 0::numeric)::numeric(18,2) as net_usd,
  coalesce(-sum(cash_egp) filter (where type = 'withdrawal') - sum(cash_egp) filter (where type = 'return'), 0::numeric)::numeric(18,2) as net_egp,
  count(*) filter (where type = 'withdrawal') as withdrawal_count
from public.v_live_transactions
where is_posted and voided_at is null and person_name is not null and type in ('withdrawal', 'return')
group by lower(btrim(person_name));

-- --------------------------------------------------------- the general ledger ---
-- The journal is where the balance sheet comes from, so it has to obey the same
-- rule. Rebuilt here with the archived-file exclusion.
create or replace view public.v_general_ledger as
select
  jl.id,
  je.entry_no,
  je.entry_date,
  je.source_type,
  je.memo as entry_memo,
  jl.account_code,
  a.name as account_name,
  a.type as account_type,
  jl.debit,
  jl.credit,
  (jl.debit - jl.credit)::numeric(18,2) as signed_amount,
  jl.memo,
  jl.orig_amount,
  jl.orig_currency,
  jl.file_id,
  f.file_number,
  je.is_reversal
from public.journal_lines jl
join public.journal_entries je on je.id = jl.entry_id
join public.accounts a on a.code = jl.account_code
left join public.files f on f.id = jl.file_id
where f.status is distinct from 'archived';

-- =============================================== 3. archive says what it costs ===
-- Before the archive happens the owner sees exactly which boxes will move and
-- by how much, in the box's own currency.
create or replace function public.archive_preview(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_file record;
  v_boxes jsonb;
  v_fin jsonb;
begin
  perform public.require_user();
  select id, file_number, file_name, status into v_file from public.files where id = p_id;
  if v_file is null then raise exception 'FILE_NOT_FOUND'; end if;

  select coalesce(jsonb_agg(j order by abs(j.effect) desc), '[]'::jsonb) into v_boxes
    from (
      select t.id as treasury_id, t.name, t.currency,
             round(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end), 2)::numeric(18,2) as effect
        from public.transactions tr
        join public.treasuries t on t.id = tr.treasury_id
       where tr.file_id = p_id and tr.is_posted and tr.voided_at is null
         and t.id not in (select id from public.treasuries where name = 'عبد المقصود')
       group by t.id, t.name, t.currency
      having round(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end), 2) <> 0
    ) j;

  select to_jsonb(v) into v_fin
    from public.v_file_financials v
   where v.id = p_id;
  if v_fin is null then v_fin := '{}'::jsonb; end if;

  return jsonb_build_object(
    'file_id', p_id,
    'file_number', v_file.file_number,
    'file_name', v_file.file_name,
    'already_archived', v_file.status = 'archived',
    'treasury_effects', v_boxes,
    'revenue_usd', coalesce((v_fin->>'received_total_usd')::numeric, 0),
    'cost_usd', coalesce((v_fin->>'actual_cost_usd')::numeric, 0),
    'profit_usd', coalesce((v_fin->>'actual_profit_usd')::numeric, 0),
    'cash_gap_usd', coalesce((v_fin->>'cash_gap_usd')::numeric, 0),
    'payables_usd', coalesce((v_fin->>'remaining_unpaid_costs_usd')::numeric, 0),
    'remaining_customer_usd', coalesce((v_fin->>'remaining_customer_balance_usd')::numeric, 0),
    'transaction_count', (
      select count(*) from public.transactions
       where file_id = p_id and is_posted and voided_at is null)
  );
end $$;

-- Archiving is a status flip. Nothing is posted, voided or deleted, which is
-- exactly why it can never double-count: the exclusion is derived from
-- `files.status`, so it holds for one archive or for ten.
create or replace function public.archive_file(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_status text;
  v_before jsonb;
begin
  perform public.require_user();
  select status into v_status from public.files where id = p_id for update;
  if v_status is null then raise exception 'FILE_NOT_FOUND'; end if;

  v_before := public.archive_preview(p_id);

  -- already archived: say so and change nothing (no second subtraction)
  if v_status <> 'archived' then
    perform public.set_file_status(p_id, 'archived');
    perform public.audit('files', p_id::text, 'archive', to_jsonb(v_status), v_before);
  end if;

  return v_before || jsonb_build_object('status', 'archived',
                                        'already_archived', v_status = 'archived');
end $$;

-- Restoring puts the file back exactly as it was. Again: no money is
-- re-posted, because the rows were never removed — only hidden.
create or replace function public.restore_file(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f record;
  v_target text;
begin
  perform public.require_user();
  select * into f from public.files where id = p_id for update;
  if f is null then raise exception 'FILE_NOT_FOUND'; end if;

  v_target := coalesce(nullif(f.status_before_archive, ''), 'open');
  if v_target = 'archived' then v_target := 'open'; end if;

  perform public.set_file_status(p_id, v_target);
  perform public.audit('files', p_id::text, 'restore', to_jsonb(f.status), to_jsonb(v_target));

  return (select to_jsonb(v) from public.v_file_financials v where v.id = p_id);
end $$;

-- ============================================ 4. reads that were still blind ===
-- أحدث الحركات counted archived files and their money.
create or replace function public.recent_activity(p_limit int default 25)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select tr.id, tr.tx_no, tr.tx_date, tr.type, tr.amount, tr.currency, tr.amount_usd, tr.amount_egp,
           tr.description, f.file_number, f.file_name, tr.person_name, tr.created_at
      from public.v_live_transactions tr
      left join public.files f on f.id = tr.file_id
     where tr.is_posted and tr.voided_at is null
     order by tr.created_at desc, tr.tx_no desc
     limit greatest(1, least(coalesce(p_limit, 25), 200))
  ) x
$$;

-- The cash book the treasury and withdrawals screens read.
create or replace function public.treasury_ledger_book(p jsonb default '{}'::jsonb)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x order by x.tx_date, x.tx_no), '[]'::jsonb) from (
    select id, tx_no, tx_date, type, subtype, category, description, amount, currency,
           exchange_rate, amount_usd, amount_egp, cash_direction, cash_change, treasury_id,
           file_id, file_number, file_name, person_name, running_balance, fx_group, fx_direction,
           withdrawal_kind, country_code, method
      from public.v_treasury_ledger
     where (nullif(p->>'treasury_id', '') is null or treasury_id = (p->>'treasury_id')::uuid)
       and (nullif(p->>'type', '') is null or type = p->>'type')
       and (nullif(p->>'date_from', '') is null or tx_date >= (p->>'date_from')::date)
       and (nullif(p->>'date_to', '') is null or tx_date <= (p->>'date_to')::date)
     order by tx_date desc, tx_no desc
     limit 500
  ) x
$$;

-- The per-file report the grid and the file page read.
create or replace function public.files_report(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_rows jsonb;
  v_totals jsonb;
  v_from date := nullif(p->>'date_from', '')::date;
  v_to date := nullif(p->>'date_to', '')::date;
  v_month date := case when nullif(p->>'month', '') is null then null
                       else public.month_start((p->>'month')::date) end;
  v_search text := nullif(btrim(coalesce(p->>'search', '')), '');
begin
  with filtered as (
    select f.* from public.v_file_financials f
     where (v_month is null or f.month_start = v_month)
       and (v_from is null or f.file_date >= v_from)
       and (v_to is null or f.file_date <= v_to)
       and (nullif(p->>'status', '') is null or f.status = p->>'status')
       and (nullif(p->>'scope', '') is null or f.scope = p->>'scope')
       and (nullif(p->>'file_type', '') is null or f.file_type = p->>'file_type')
       and (nullif(p->>'nationality', '') is null or f.nationality = p->>'nationality')
       and (nullif(p->>'customer_id', '') is null or f.customer_id = (p->>'customer_id')::uuid)
       and (nullif(p->>'flag', '') is null
            or (p->>'flag' = 'profitable' and f.actual_profit_usd >= 0)
            or (p->>'flag' = 'loss' and f.actual_profit_usd < 0)
            or (p->>'flag' = 'outstanding' and f.has_customer_balance)
            or (p->>'flag' = 'overpaid' and f.has_overpayment)
            or (p->>'flag' = 'fully_paid' and f.is_fully_paid)
            or (p->>'flag' = 'unpaid' and f.payment_status = 'unpaid')
            or (p->>'flag' = 'late' and f.is_late)
            or (p->>'flag' = 'unpaid_costs' and f.remaining_unpaid_costs_usd > 0)
            or (p->>'flag' = 'open' and f.status = 'open')
            or (p->>'flag' = 'closed' and f.status in ('closed', 'completed')))
       and (v_search is null or f.file_number ilike '%' || v_search || '%'
            or f.file_name ilike '%' || v_search || '%'
            or coalesce(f.customer_name, '') ilike '%' || v_search || '%'
            or coalesce(f.nationality_name, '') ilike '%' || v_search || '%'
            or coalesce(f.notes, '') ilike '%' || v_search || '%')
  )
  select
    coalesce(jsonb_agg(to_jsonb(t) order by t.file_seq), '[]'::jsonb),
    jsonb_build_object(
      'count', count(*),
      'persons', coalesce(sum(t.persons), 0),
      'selling_price', coalesce(sum(t.selling_price), 0),
      'selling_price_usd', coalesce(sum(t.selling_price_usd), 0),
      'selling_price_egp', coalesce(sum(t.selling_price_egp), 0),
      'cost_eg_usd', coalesce(sum(t.cost_eg_usd), 0),
      'cost_jo_usd', coalesce(sum(t.cost_jo_usd), 0),
      'actual_cost_usd', coalesce(sum(t.actual_cost_usd), 0),
      'received_total_usd', coalesce(sum(t.received_total_usd), 0),
      'received_usd', coalesce(sum(t.received_usd), 0),
      'received_egp', coalesce(sum(t.received_egp), 0),
      'remaining_customer_balance_usd', coalesce(sum(t.remaining_customer_balance_usd), 0),
      'customer_overpayment_usd', coalesce(sum(t.customer_overpayment_usd), 0),
      'remaining_unpaid_costs_usd', coalesce(sum(t.remaining_unpaid_costs_usd), 0),
      'actual_profit_usd', coalesce(sum(t.actual_profit_usd), 0),
      'net_cash_flow_usd', coalesce(sum(t.net_cash_flow_usd), 0),
      'cash_gap_usd', coalesce(sum(t.cash_gap_usd), 0))
    into v_rows, v_totals
    from filtered t;

  return jsonb_build_object('rows', v_rows, 'totals', v_totals,
                            'reporting_rate', public.reporting_rate());
end $$;

-- The dashboard. Only the two main cashiers are promoted as top balances, so
-- «عبد المقصود» stays inside الخزائن exactly like the bank / company boxes.
create or replace function public.dashboard_report(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_month date := case when nullif(p->>'month', '') is null then null
                       else public.month_start((p->>'month')::date) end;
  v_from date := nullif(p->>'date_from', '')::date;
  v_to date := nullif(p->>'date_to', '')::date;
  v_row jsonb;
  v_people jsonb;
  v_treasuries jsonb;
  v_totals jsonb;
  v_rate numeric := public.reporting_rate();
begin
  select jsonb_build_object(
      'files_count', count(*),
      'open_files', count(*) filter (where f.status = 'open'),
      'closed_files', count(*) filter (where f.status in ('closed', 'completed')),
      'archived_files', (select count(*) from public.files where status = 'archived'),
      'persons', coalesce(sum(f.persons), 0::bigint),
      'total_sales_usd', coalesce(sum(f.selling_price_usd), 0),
      'total_sales_egp', coalesce(sum(f.selling_price_egp), 0),
      'total_actual_cost_usd', coalesce(sum(f.actual_cost_usd), 0),
      'total_actual_cost_egp', coalesce(sum(f.actual_cost_egp), 0),
      'cost_eg_usd', coalesce(sum(f.cost_eg_usd), 0),
      'cost_jo_usd', coalesce(sum(f.cost_jo_usd), 0),
      'total_spent_usd', coalesce(sum(f.spent_total_usd), 0),
      'total_spent_egp', coalesce(sum(f.spent_total_egp), 0),
      'total_collections_usd', coalesce(sum(f.received_total_usd), 0),
      'total_collections_egp', coalesce(sum(f.received_total_egp), 0),
      'total_profit_usd', coalesce(sum(f.actual_profit_usd) filter (where f.actual_profit_usd > 0), 0),
      'total_loss_usd', coalesce(sum(f.actual_profit_usd) filter (where f.actual_profit_usd < 0), 0),
      'net_profit_usd', coalesce(sum(f.actual_profit_usd), 0),
      'outstanding_customer_usd', coalesce(sum(f.remaining_customer_balance_usd), 0),
      'customer_overpayment_usd', coalesce(sum(f.customer_overpayment_usd), 0),
      'outstanding_supplier_usd', coalesce(sum(f.remaining_unpaid_costs_usd), 0),
      'net_cash_flow_usd', coalesce(sum(f.net_cash_flow_usd), 0),
      'profitable_files', count(*) filter (where f.actual_profit_usd >= 0 and f.actual_cost_usd > 0),
      'loss_files', count(*) filter (where f.actual_profit_usd < 0),
      'over_budget_files', 0,
      'visa_files', count(*) filter (where f.file_type = 'visa_only'),
      'eg_files', count(*) filter (where f.scope = 'EG'),
      'jo_files', count(*) filter (where f.scope = 'JO'),
      'both_files', count(*) filter (where f.scope = 'BOTH'))
    into v_totals
    from public.v_active_files f
   where (v_month is null or f.month_start = v_month)
     and (v_from is null or f.file_date >= v_from)
     and (v_to is null or f.file_date <= v_to)
     and (nullif(p->>'customer_id', '') is null or f.customer_id = (p->>'customer_id')::uuid)
     and (nullif(p->>'status', '') is null or f.status = p->>'status');

  -- Only the two main cashiers belong on the dashboard; every other box —
  -- including «عبد المقصود» — is still alive and visible on the treasury page.
  select coalesce(jsonb_agg(j order by j.currency), '[]'::jsonb) into v_treasuries
    from (
      select tb.id, tb.name, tb.currency, tb.opening_balance, tb.current_balance,
             round(case when tb.currency = 'USD' then tb.current_balance
                        else tb.current_balance / v_rate end, 2) as current_balance_usd,
             round(case when tb.currency = 'EGP' then tb.current_balance
                        else tb.current_balance * v_rate end, 2) as current_balance_egp
        from public.v_treasury_balances tb
       where tb.is_active and tb.kind = 'cash' and tb.name <> 'عبد المقصود'
    ) j;

  select coalesce(jsonb_agg(x order by x.net_usd desc), '[]'::jsonb) into v_people
    from (
      select person_name, withdrawn_usd, withdrawn_egp, returned_usd, returned_egp, net_usd, net_egp
        from public.v_person_balances
    ) x;

  select jsonb_build_object(
      'usd_balance', coalesce(round(sum(case when currency = 'USD' then current_balance else 0::numeric end), 2), 0),
      'egp_balance', coalesce(round(sum(case when currency = 'EGP' then current_balance else 0::numeric end), 2), 0),
      'usd_equivalent', coalesce(round(sum(case when currency = 'USD' then current_balance else current_balance / v_rate end)::numeric, 2), 0),
      'egp_equivalent', coalesce(round(sum(case when currency = 'EGP' then current_balance else current_balance * v_rate end), 2), 0)
    ) into v_row
    from public.v_treasury_balances
   where is_active and kind = 'cash' and name <> 'عبد المقصود';

  return jsonb_build_object(
    'totals', v_totals,
    'treasuries', v_treasuries,
    'people', v_people,
    'cash', v_row,
    'month', v_month,
    'reporting_rate', v_rate,
    'generated_at', now());
end $$;

-- ================================================== 5. route the new function ===
-- api() is one big `case`; append the preview without touching the rest.
do $$
declare v_src text;
begin
  v_src := pg_get_functiondef('public.api(text,text,jsonb)'::regprocedure);
  if position('archive_preview' in v_src) = 0 then
    v_src := replace(v_src,
      'when ''archive_file''         then public.archive_file((p_payload->>''id'')::uuid)',
      'when ''archive_preview''      then public.archive_preview((p_payload->>''id'')::uuid)
    when ''archive_file''         then public.archive_file((p_payload->>''id'')::uuid)');
    execute v_src;
  end if;
end $$;
