-- =============================================================================
-- 0003_views.sql — Single source of truth for per-file financials.
--
-- Cash, incurred cost and recognized revenue are deliberately separate measures:
--   spent_*      = actual cash paid out  (never confused with incurred cost)
--   actual_*     = incurred cost         (paid + unpaid payables)
--   revenue_*    = recognized revenue    (posted by the invoice engine)
--   payments_*   = cash actually collected from the customer
-- All aggregates use the signed generated columns, so reversals net out and
-- voided rows are excluded.
-- =============================================================================

create or replace view public.v_file_financials as
with tx as (
  select
    file_id,
    -- cash in from customer receipts
    coalesce(sum(cash_usd) filter (where type = 'income'), 0)::numeric(18,2) as received_total_usd,
    coalesce(sum(cash_egp) filter (where type = 'income'), 0)::numeric(18,2) as received_total_egp,
    coalesce(sum(cash_usd) filter (where type = 'income' and currency = 'USD'), 0)::numeric(18,2) as received_usd,
    coalesce(sum(cash_egp) filter (where type = 'income' and currency = 'EGP'), 0)::numeric(18,2) as received_egp,
    -- customer refunds (cash back out)
    coalesce(-sum(cash_usd) filter (where type = 'refund'), 0)::numeric(18,2) as refunds_usd,
    -- actual cash spending on costs/expenses/supplier payments
    coalesce(-sum(cash_usd) filter (where type in ('expense', 'cost', 'payment')), 0)::numeric(18,2) as spent_total_usd,
    coalesce(-sum(cash_egp) filter (where type in ('expense', 'cost', 'payment')), 0)::numeric(18,2) as spent_total_egp,
    coalesce(-sum(cash_usd) filter (where type in ('expense', 'cost', 'payment') and currency = 'USD'), 0)::numeric(18,2) as spent_usd,
    coalesce(-sum(cash_egp) filter (where type in ('expense', 'cost', 'payment') and currency = 'EGP'), 0)::numeric(18,2) as spent_egp,
    -- incurred cost (paid + unpaid)
    coalesce(sum(cost_usd), 0)::numeric(18,2) as actual_cost_usd,
    coalesce(sum(cost_egp), 0)::numeric(18,2) as actual_cost_egp,
    -- accrued but unpaid supplier costs
    coalesce(sum(payable_usd), 0)::numeric(18,2) as payable_usd,
    coalesce(sum(payable_egp), 0)::numeric(18,2) as payable_egp,
    coalesce(count(*) filter (where type = 'cost' and payable_usd > 0), 0) as unpaid_cost_count,
    coalesce(sum(case when type = 'income' then 1 else 0 end), 0) as payment_count
  from public.transactions
  where is_posted and voided_at is null
  group by file_id
),
alloc as (
  select
    ct.file_id,
    coalesce(sum(al.amount_usd) filter (where pt.voided_at is null), 0)::numeric(18,2) as supplier_paid_usd,
    coalesce(sum(al.amount_egp) filter (where pt.voided_at is null), 0)::numeric(18,2) as supplier_paid_egp
  from public.cost_allocations al
  join public.transactions ct on ct.id = al.cost_tx_id
  join public.transactions pt on pt.id = al.payment_tx_id
  group by ct.file_id
),
base as (
  select
    f.id,
    f.file_number,
    f.file_seq,
    f.file_name,
    f.file_type,
    f.customer_id,
    coalesce(nullif(f.customer_name, ''), c.name, '')::text as customer_name,
    f.file_date,
    f.status,
    f.notes,
    f.selling_currency,
    f.selling_price,
    f.selling_rate,
    f.selling_price_usd,
    f.selling_price_egp,
    f.estimated_currency,
    f.estimated_cost,
    f.estimated_rate,
    f.estimated_cost_usd,
    f.estimated_cost_egp,
    f.invoice_posted_usd,
    coalesce(t.spent_usd, 0)::numeric(18,2) as spent_usd,
    coalesce(t.spent_egp, 0)::numeric(18,2) as spent_egp,
    coalesce(t.spent_total_usd, 0)::numeric(18,2) as spent_total_usd,
    coalesce(t.spent_total_egp, 0)::numeric(18,2) as spent_total_egp,
    coalesce(t.received_usd, 0)::numeric(18,2) as received_usd,
    coalesce(t.received_egp, 0)::numeric(18,2) as received_egp,
    coalesce(t.received_total_usd, 0)::numeric(18,2) as received_total_usd,
    coalesce(t.received_total_egp, 0)::numeric(18,2) as received_total_egp,
    coalesce(t.received_total_usd, 0)::numeric(18,2) as payments_usd,
    coalesce(t.refunds_usd, 0)::numeric(18,2) as refunds_usd,
    case when f.invoice_posted_usd <> 0
         then f.invoice_posted_usd else f.selling_price_usd end::numeric(18,2) as revenue_usd,
    case when f.invoice_posted_usd <> 0
         then round(f.invoice_posted_usd * public.reporting_rate(), 2)
         else f.selling_price_egp end::numeric(18,2) as revenue_egp,
    coalesce(t.actual_cost_usd, 0)::numeric(18,2) as actual_cost_usd,
    coalesce(t.actual_cost_egp, 0)::numeric(18,2) as actual_cost_egp,
    greatest(coalesce(t.payable_usd, 0) - coalesce(a.supplier_paid_usd, 0), 0)::numeric(18,2) as remaining_unpaid_costs_usd,
    greatest(coalesce(t.payable_egp, 0) - coalesce(a.supplier_paid_egp, 0), 0)::numeric(18,2) as remaining_unpaid_costs_egp,
    coalesce(t.unpaid_cost_count, 0) as unpaid_cost_count,
    coalesce(t.payment_count, 0) as payment_count,
    f.closed_at,
    f.created_at,
    f.updated_at,
    f.row_version
  from public.files f
  left join public.customers c on c.id = f.customer_id
  left join tx t on t.file_id = f.id
  left join alloc a on a.file_id = f.id
)
select
  b.*,
  round(b.selling_price_usd - b.estimated_cost_usd, 2)::numeric(18,2) as expected_profit_usd,
  round(b.selling_price_egp - b.estimated_cost_egp, 2)::numeric(18,2) as expected_profit_egp,
  -- Actual gross profit = recognized revenue - actual incurred direct costs
  round(b.revenue_usd - b.actual_cost_usd, 2)::numeric(18,2) as actual_profit_usd,
  round(b.revenue_egp - b.actual_cost_egp, 2)::numeric(18,2) as actual_profit_egp,
  -- Cost variance: positive = savings, negative = overrun
  round(b.estimated_cost_usd - b.actual_cost_usd, 2)::numeric(18,2) as cost_variance_usd,
  greatest(round(b.actual_cost_usd - b.estimated_cost_usd, 2), 0)::numeric(18,2) as cost_deficit_usd,
  greatest(round(b.estimated_cost_usd - b.actual_cost_usd, 2), 0)::numeric(18,2) as cost_surplus_usd,
  greatest(round(b.actual_cost_usd - b.revenue_usd, 2), 0)::numeric(18,2) as actual_loss_usd,
  -- Collection position (net of refunds)
  greatest(round(b.revenue_usd - b.payments_usd + b.refunds_usd, 2), 0)::numeric(18,2) as remaining_customer_balance_usd,
  greatest(round(b.payments_usd - b.refunds_usd - b.revenue_usd, 2), 0)::numeric(18,2) as customer_overpayment_usd,
  greatest(round(b.selling_price_usd - b.payments_usd + b.refunds_usd, 2), 0)::numeric(18,2) as collection_deficit_usd,
  greatest(round(b.payments_usd - b.refunds_usd - b.selling_price_usd, 2), 0)::numeric(18,2) as collection_surplus_usd,
  -- Net operational cash flow for this file
  round((b.payments_usd - b.refunds_usd) - b.spent_total_usd, 2)::numeric(18,2) as net_cash_flow_usd,
  round(b.received_total_egp - b.spent_total_egp, 2)::numeric(18,2) as net_cash_flow_egp,
  -- Visual status flags
  (b.status in ('closed', 'archived')) as is_finished,
  (round(b.revenue_usd - b.actual_cost_usd, 2) >= 0) as is_profitable,
  (round(b.revenue_usd - b.actual_cost_usd, 2) < 0) as is_loss,
  (b.actual_cost_usd > b.estimated_cost_usd) as is_over_budget,
  (b.estimated_cost_usd > b.actual_cost_usd) as has_cost_savings,
  (round(b.revenue_usd - b.payments_usd + b.refunds_usd, 2) > 0.004) as has_customer_balance,
  (round(b.payments_usd - b.refunds_usd - b.revenue_usd, 2) > 0.004) as has_overpayment,
  (b.revenue_usd > 0 and round(b.payments_usd - b.refunds_usd - b.revenue_usd, 2) = 0) as is_fully_paid
from base b;

-- Treasury balances in both currencies.
create or replace view public.v_treasury_balances as
select
  t.id,
  t.name,
  t.currency,
  t.opening_balance,
  t.is_active,
  t.is_default,
  coalesce(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end), 0)::numeric(18,2) as net_movement,
  round(t.opening_balance + coalesce(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end), 0), 2)::numeric(18,2) as current_balance,
  coalesce(sum(tr.cash_usd), 0)::numeric(18,2) as usd_equivalent_movement
from public.treasuries t
left join public.transactions tr
  on tr.treasury_id = t.id and tr.is_posted and tr.voided_at is null
group by t.id;

-- Personal withdrawals / advances / returns by person, per currency.
create or replace view public.v_person_balances as
select
  lower(btrim(person_name)) as person_key,
  min(btrim(person_name)) as person_name,
  coalesce(-sum(cash_usd) filter (where type = 'withdrawal' and currency = 'USD'), 0)::numeric(18,2) as withdrawn_usd,
  coalesce(-sum(cash_egp) filter (where type = 'withdrawal' and currency = 'EGP'), 0)::numeric(18,2) as withdrawn_egp,
  coalesce(sum(cash_usd) filter (where type = 'return' and currency = 'USD'), 0)::numeric(18,2) as returned_usd,
  coalesce(sum(cash_egp) filter (where type = 'return' and currency = 'EGP'), 0)::numeric(18,2) as returned_egp,
  coalesce(-sum(cash_usd) filter (where type = 'withdrawal') - sum(cash_usd) filter (where type = 'return'), 0)::numeric(18,2) as net_usd,
  coalesce(-sum(cash_egp) filter (where type = 'withdrawal') - sum(cash_egp) filter (where type = 'return'), 0)::numeric(18,2) as net_egp,
  count(*) filter (where type = 'withdrawal') as withdrawal_count
from public.transactions
where is_posted and voided_at is null and person_name is not null and type in ('withdrawal', 'return')
group by lower(btrim(person_name));

-- Chronological cash book with running balance per treasury.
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
from public.transactions tr
left join public.files f on f.id = tr.file_id
left join public.expense_categories fc on fc.code = tr.category
where tr.is_posted and tr.voided_at is null;

-- Journal ledger lines joined to accounts (general ledger view).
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
left join public.files f on f.id = jl.file_id;
