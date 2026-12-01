-- =============================================================================
-- 0006_reports.sql — Server-side reporting API (never computed in the browser).
-- =============================================================================

-- Dashboard KPIs across all files, honoring the active filters.
create or replace function public.dashboard_report(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable as $$
declare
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
      'closed_files', count(*) filter (where f.status = 'closed'),
      'archived_files', count(*) filter (where f.status = 'archived'),
      'total_sales_usd', coalesce(sum(f.selling_price_usd), 0),
      'total_sales_egp', coalesce(sum(f.selling_price_egp), 0),
      'total_estimated_cost_usd', coalesce(sum(f.estimated_cost_usd), 0),
      'total_estimated_cost_egp', coalesce(sum(f.estimated_cost_egp), 0),
      'total_actual_cost_usd', coalesce(sum(f.actual_cost_usd), 0),
      'total_actual_cost_egp', coalesce(sum(f.actual_cost_egp), 0),
      'total_spent_usd', coalesce(sum(f.spent_total_usd), 0),
      'total_spent_egp', coalesce(sum(f.spent_total_egp), 0),
      'total_collections_usd', coalesce(sum(f.payments_usd), 0),
      'total_collections_egp', coalesce(sum(f.received_total_egp), 0),
      'total_expected_profit_usd', coalesce(sum(f.expected_profit_usd), 0),
      'total_profit_usd', coalesce(sum(f.actual_profit_usd) filter (where f.actual_profit_usd > 0), 0),
      'total_loss_usd', coalesce(sum(f.actual_profit_usd) filter (where f.actual_profit_usd < 0), 0),
      'net_profit_usd', coalesce(sum(f.actual_profit_usd), 0),
      'total_cost_deficit_usd', coalesce(sum(f.cost_deficit_usd), 0),
      'total_cost_savings_usd', coalesce(sum(f.cost_surplus_usd), 0),
      'outstanding_customer_usd', coalesce(sum(f.remaining_customer_balance_usd), 0),
      'customer_overpayment_usd', coalesce(sum(f.customer_overpayment_usd), 0),
      'outstanding_supplier_usd', coalesce(sum(f.remaining_unpaid_costs_usd), 0),
      'net_cash_flow_usd', coalesce(sum(f.net_cash_flow_usd), 0),
      'profitable_files', count(*) filter (where f.actual_profit_usd >= 0 and f.actual_cost_usd > 0),
      'loss_files', count(*) filter (where f.actual_profit_usd < 0),
      'over_budget_files', count(*) filter (where f.is_over_budget)
    )
    into v_totals
    from public.v_file_financials f
   where f.status <> 'archived'
     and (v_from is null or f.file_date >= v_from)
     and (v_to is null or f.file_date <= v_to)
     and (nullif(p->>'customer_id', '') is null or f.customer_id = (p->>'customer_id')::uuid)
     and (nullif(p->>'status', '') is null or f.status = p->>'status');

  select coalesce(jsonb_agg(j order by j.current_balance_usd desc), '[]'::jsonb) into v_treasuries
    from (
      select tb.id, tb.name, tb.currency, tb.opening_balance, tb.current_balance,
             round(case when tb.currency = 'USD' then tb.current_balance
                        else tb.current_balance / v_rate end, 2) as current_balance_usd,
             round(case when tb.currency = 'EGP' then tb.current_balance
                        else tb.current_balance * v_rate end, 2) as current_balance_egp
        from public.v_treasury_balances tb
    ) j;

  select coalesce(jsonb_agg(x order by x.net_usd desc), '[]'::jsonb) into v_people
    from (
      select person_name, withdrawn_usd, withdrawn_egp, returned_usd, returned_egp, net_usd, net_egp
        from public.v_person_balances
    ) x;

  select jsonb_build_object(
      'usd_balance', coalesce(round(sum(case when currency = 'USD' then current_balance else 0 end), 2), 0),
      'egp_balance', coalesce(round(sum(case when currency = 'EGP' then current_balance else 0 end), 2), 0),
      'usd_equivalent', coalesce(round(sum(case when currency = 'USD' then current_balance else current_balance / v_rate end), 2), 0),
      'egp_equivalent', coalesce(round(sum(case when currency = 'EGP' then current_balance else current_balance * v_rate end), 2), 0)
    ) into v_row
    from public.v_treasury_balances;

  return jsonb_build_object(
    'totals', v_totals,
    'treasuries', v_treasuries,
    'people', v_people,
    'cash', v_row,
    'reporting_rate', v_rate,
    'generated_at', now());
end $$;

-- Worksheet-style grid: one row per file with every derived column, plus
-- automatic column totals computed in SQL.
create or replace function public.files_report(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable as $$
declare
  v_rows jsonb;
  v_totals jsonb;
  v_from date := nullif(p->>'date_from', '')::date;
  v_to date := nullif(p->>'date_to', '')::date;
  v_search text := nullif(btrim(coalesce(p->>'search', '')), '');
begin
  with filtered as (
    select f.* from public.v_file_financials f
     where (v_from is null or f.file_date >= v_from)
       and (v_to is null or f.file_date <= v_to)
       and (nullif(p->>'status', '') is null or f.status = p->>'status')
       and (nullif(p->>'customer_id', '') is null or f.customer_id = (p->>'customer_id')::uuid)
       and (nullif(p->>'flag', '') is null
            or (p->>'flag' = 'profitable' and f.actual_profit_usd >= 0)
            or (p->>'flag' = 'loss' and f.actual_profit_usd < 0)
            or (p->>'flag' = 'over_budget' and f.is_over_budget)
            or (p->>'flag' = 'outstanding' and f.has_customer_balance)
            or (p->>'flag' = 'overpaid' and f.has_overpayment)
            or (p->>'flag' = 'fully_paid' and f.is_fully_paid)
            or (p->>'flag' = 'unpaid_costs' and f.remaining_unpaid_costs_usd > 0)
            or (p->>'flag' = 'open' and f.status = 'open')
            or (p->>'flag' = 'closed' and f.status = 'closed'))
       and (v_search is null or f.file_number ilike '%' || v_search || '%'
            or f.file_name ilike '%' || v_search || '%'
            or coalesce(f.customer_name, '') ilike '%' || v_search || '%'
            or coalesce(f.notes, '') ilike '%' || v_search || '%')
  )
  select
    coalesce(jsonb_agg(to_jsonb(t) order by t.file_seq), '[]'::jsonb),
    jsonb_build_object(
      'count', count(*),
      'selling_price', coalesce(sum(t.selling_price), 0),
      'selling_price_usd', coalesce(sum(t.selling_price_usd), 0),
      'selling_price_egp', coalesce(sum(t.selling_price_egp), 0),
      'estimated_cost_usd', coalesce(sum(t.estimated_cost_usd), 0),
      'actual_cost_usd', coalesce(sum(t.actual_cost_usd), 0),
      'spent_usd', coalesce(sum(t.spent_usd), 0),
      'spent_egp', coalesce(sum(t.spent_egp), 0),
      'spent_total_usd', coalesce(sum(t.spent_total_usd), 0),
      'spent_total_egp', coalesce(sum(t.spent_total_egp), 0),
      'received_usd', coalesce(sum(t.received_usd), 0),
      'received_egp', coalesce(sum(t.received_egp), 0),
      'received_total_usd', coalesce(sum(t.received_total_usd), 0),
      'received_total_egp', coalesce(sum(t.received_total_egp), 0),
      'remaining_customer_balance_usd', coalesce(sum(t.remaining_customer_balance_usd), 0),
      'remaining_unpaid_costs_usd', coalesce(sum(t.remaining_unpaid_costs_usd), 0),
      'expected_profit_usd', coalesce(sum(t.expected_profit_usd), 0),
      'actual_profit_usd', coalesce(sum(t.actual_profit_usd), 0),
      'cost_deficit_usd', coalesce(sum(t.cost_deficit_usd), 0),
      'cost_surplus_usd', coalesce(sum(t.cost_surplus_usd), 0),
      'collection_deficit_usd', coalesce(sum(t.collection_deficit_usd), 0),
      'collection_surplus_usd', coalesce(sum(t.collection_surplus_usd), 0),
      'net_cash_flow_usd', coalesce(sum(t.net_cash_flow_usd), 0),
      'net_cash_flow_egp', coalesce(sum(t.net_cash_flow_egp), 0))
    into v_rows, v_totals
    from filtered t;

  return jsonb_build_object('rows', v_rows, 'totals', v_totals,
                            'reporting_rate', public.reporting_rate());
end $$;

-- Cash-flow / P&L report by date range, split by currency and type.
create or replace function public.financial_report(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable as $$
declare
  v_from date := coalesce(nullif(p->>'date_from', '')::date, date_trunc('month', current_date)::date);
  v_to date := coalesce(nullif(p->>'date_to', '')::date, current_date);
  v_by_type jsonb;
  v_by_month jsonb;
  v_company jsonb;
begin
  select coalesce(jsonb_agg(x order by x.type), '[]'::jsonb) into v_by_type
    from (
      select type,
             coalesce(sum(case when currency = 'USD' then amount else 0 end), 0) as amount_usd,
             coalesce(sum(case when currency = 'EGP' then amount else 0 end), 0) as amount_egp,
             coalesce(sum(amount_usd), 0) as equivalent_usd,
             coalesce(sum(amount_egp), 0) as equivalent_egp,
             count(*) as cnt
        from public.transactions
       where is_posted and voided_at is null and tx_date between v_from and v_to
         and (nullif(p->>'file_id', '') is null or file_id = (p->>'file_id')::uuid)
       group by type
    ) x;

  select coalesce(jsonb_agg(x order by x.month), '[]'::jsonb) into v_by_month
    from (
      select to_char(date_trunc('month', tx_date), 'YYYY-MM') as month,
             coalesce(sum(case when type = 'income' then cash_usd else 0 end), 0) as income_usd,
             coalesce(-sum(case when type in ('expense', 'cost', 'payment') then cash_usd else 0 end), 0) as expense_usd,
             coalesce(sum(cash_usd), 0) as net_usd,
             coalesce(sum(case when type = 'income' then cash_egp else 0 end), 0) as income_egp,
             coalesce(-sum(case when type in ('expense', 'cost', 'payment') then cash_egp else 0 end), 0) as expense_egp,
             coalesce(sum(cash_egp), 0) as net_egp
        from public.transactions
       where is_posted and voided_at is null and tx_date between v_from and v_to
       group by 1
    ) x;

  select jsonb_build_object(
      'revenue_usd', coalesce(sum(case when type = 'income' then amount_usd else 0 end), 0),
      'operating_cost_usd', coalesce(sum(case when type in ('expense', 'cost') then amount_usd else 0 end), 0),
      'supplier_payments_usd', coalesce(sum(case when type = 'payment' then amount_usd else 0 end), 0),
      'withdrawals_usd', coalesce(sum(case when type = 'withdrawal' then amount_usd else 0 end), 0),
      'withdrawals_returned_usd', coalesce(sum(case when type = 'return' then amount_usd else 0 end), 0),
      'refunds_usd', coalesce(sum(case when type = 'refund' then amount_usd else 0 end), 0)
    ) into v_company
    from public.transactions
   where is_posted and voided_at is null and tx_date between v_from and v_to;

  return jsonb_build_object('date_from', v_from, 'date_to', v_to,
                            'by_type', v_by_type, 'by_month', v_by_month, 'company', v_company,
                            'reporting_rate', public.reporting_rate());
end $$;

-- Trial balance: debits == credits per account.
create or replace function public.trial_balance(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable as $$
declare
  v_from date := nullif(p->>'date_from', '')::date;
  v_to date := coalesce(nullif(p->>'date_to', '')::date, current_date);
  v_rows jsonb; v_totals jsonb;
begin
  select coalesce(jsonb_agg(x order by x.account_code), '[]'::jsonb),
         jsonb_build_object('debit', coalesce(sum(x.debit), 0), 'credit', coalesce(sum(x.credit), 0))
    into v_rows, v_totals
    from (
      select a.code as account_code, a.name as account_name, a.type as account_type,
             a.normal_balance,
             coalesce(sum(jl.debit) filter (where (v_from is null or je.entry_date >= v_from) and je.entry_date <= v_to), 0)::numeric(18,2) as debit,
             coalesce(sum(jl.credit) filter (where (v_from is null or je.entry_date >= v_from) and je.entry_date <= v_to), 0)::numeric(18,2) as credit,
             coalesce(sum(jl.debit - jl.credit) filter (where (v_from is null or je.entry_date >= v_from) and je.entry_date <= v_to), 0)::numeric(18,2) as balance
        from public.accounts a
        left join public.journal_lines jl on jl.account_code = a.code
        left join public.journal_entries je on je.id = jl.entry_id
       where a.is_group = false
       group by a.code, a.name, a.type, a.normal_balance
    ) x;
  return jsonb_build_object('rows', v_rows, 'totals', v_totals);
end $$;

-- Balance sheet as of a date.
create or replace function public.balance_sheet(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable as $$
declare
  v_to date := coalesce(nullif(p->>'date_to', '')::date, current_date);
  v_assets jsonb; v_liab jsonb; v_equity jsonb;
  v_total_assets numeric; v_total_liab numeric; v_total_equity numeric;
  v_pl numeric;
begin
  with b as (
    select a.type, a.normal_balance,
           coalesce(sum(case when a.normal_balance = 'debit' then jl.debit - jl.credit
                             else jl.credit - jl.debit end), 0) as bal
      from public.accounts a
      left join public.journal_lines jl on jl.account_code = a.code
      left join public.journal_entries je on je.id = jl.entry_id and je.entry_date <= v_to
     where a.is_group = false
     group by a.type, a.normal_balance
  ), grouped as (
    select
      coalesce(sum(case when type = 'asset' then bal else 0 end), 0) as assets,
      coalesce(sum(case when type = 'liability' then bal else 0 end), 0) as liabilities,
      coalesce(sum(case when type = 'equity' then bal else 0 end), 0) as equity,
      coalesce(sum(case when type = 'income' then bal else 0 end), 0) as income,
      coalesce(sum(case when type = 'expense' then bal else 0 end), 0) as expense
    from b
  )
  select assets, liabilities, equity, income - expense
    into v_total_assets, v_total_liab, v_total_equity, v_pl
    from grouped;

  select coalesce(jsonb_agg(x order by x.account_code), '[]'::jsonb) into v_assets
    from (
      select a.code as account_code, a.name as account_name,
             sum(case when a.normal_balance = 'debit' then jl.debit - jl.credit else jl.credit - jl.debit end)::numeric(18,2) as balance
        from public.accounts a
        join public.journal_lines jl on jl.account_code = a.code
        join public.journal_entries je on je.id = jl.entry_id and je.entry_date <= v_to
       where a.type = 'asset' and not a.is_group
       group by a.code, a.name
      having sum(case when a.normal_balance = 'debit' then jl.debit - jl.credit else jl.credit - jl.debit end) <> 0
    ) x;

  select coalesce(jsonb_agg(x order by x.account_code), '[]'::jsonb) into v_liab
    from (
      select a.code as account_code, a.name as account_name,
             sum(case when a.normal_balance = 'credit' then jl.credit - jl.debit else jl.debit - jl.credit end)::numeric(18,2) as balance
        from public.accounts a
        join public.journal_lines jl on jl.account_code = a.code
        join public.journal_entries je on je.id = jl.entry_id and je.entry_date <= v_to
       where a.type = 'liability' and not a.is_group
       group by a.code, a.name
      having sum(case when a.normal_balance = 'credit' then jl.credit - jl.debit else jl.debit - jl.credit end) <> 0
    ) x;

  select coalesce(jsonb_agg(x order by x.account_code), '[]'::jsonb) into v_equity
    from (
      select a.code as account_code, a.name as account_name,
             sum(case when a.normal_balance = 'credit' then jl.credit - jl.debit else jl.debit - jl.credit end)::numeric(18,2) as balance
        from public.accounts a
        join public.journal_lines jl on jl.account_code = a.code
        join public.journal_entries je on je.id = jl.entry_id and je.entry_date <= v_to
       where a.type = 'equity' and not a.is_group
       group by a.code, a.name
      having sum(case when a.normal_balance = 'credit' then jl.credit - jl.debit else jl.debit - jl.credit end) <> 0
    ) x;

  return jsonb_build_object(
    'as_of', v_to,
    'assets', v_assets, 'liabilities', v_liab, 'equity', v_equity,
    'totals', jsonb_build_object(
      'assets', v_total_assets, 'liabilities', v_total_liab, 'equity', v_total_equity,
      'net_profit', v_pl, 'liabilities_and_equity', round(v_total_liab + v_total_equity + v_pl, 2),
      'balanced', round(v_total_assets - (v_total_liab + v_total_equity + v_pl), 2)));
end $$;

-- General ledger for one account with running balance.
create or replace function public.general_ledger(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable as $$
declare v_rows jsonb; v_opening numeric := 0;
begin
  select coalesce(sum(jl.debit - jl.credit), 0) into v_opening
    from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id
   where jl.account_code = p->>'account_code'
     and je.entry_date < coalesce(nullif(p->>'date_from', '')::date, '1900-01-01');

  select coalesce(jsonb_agg(x order by x.entry_date, x.entry_no), '[]'::jsonb) into v_rows
    from (
      select je.entry_no, je.entry_date, jl.memo, jl.debit, jl.credit,
             sum(jl.debit - jl.credit) over (order by je.entry_date, je.entry_no, jl.line_no
               rows between unbounded preceding and current row) + v_opening as running_balance,
             je.source_type, f.file_number
        from public.journal_lines jl
        join public.journal_entries je on je.id = jl.entry_id
        left join public.files f on f.id = jl.file_id
       where jl.account_code = p->>'account_code'
         and (nullif(p->>'date_from', '') is null or je.entry_date >= (p->>'date_from')::date)
         and (nullif(p->>'date_to', '') is null or je.entry_date <= (p->>'date_to')::date)
    ) x;
  return jsonb_build_object('account_code', p->>'account_code', 'opening_balance', v_opening, 'rows', v_rows);
end $$;


-- Printable customer/supplier statement for one file.
create or replace function public.file_statement(p_id uuid)
returns jsonb language plpgsql stable as $$
declare v_file jsonb; v_lines jsonb;
begin
  select to_jsonb(f) into v_file from public.v_file_financials f where f.id = p_id;
  if v_file is null then raise exception 'FILE_NOT_FOUND'; end if;
  select coalesce(jsonb_agg(x order by x.tx_date, x.tx_no), '[]'::jsonb) into v_lines from (
    select tr.tx_no, tr.tx_date, tr.type, tr.category,
           coalesce(nullif(tr.description,''), fc.name_ar, '') as description,
           tr.amount, tr.currency, tr.exchange_rate, tr.amount_usd, tr.amount_egp,
           (case when tr.currency = 'USD' then tr.cash_usd else tr.cash_egp end) as cash_change,
           sum(tr.cash_usd) over (order by tr.tx_date, tr.tx_no rows between unbounded preceding and current row) as running_usd
      from public.transactions tr
      left join public.expense_categories fc on fc.code = tr.category
     where tr.file_id = p_id and tr.is_posted and tr.voided_at is null
  ) x;
  return jsonb_build_object('file', v_file, 'lines', v_lines,
    'company', coalesce((select value from public.app_settings where key = 'company_name'), ''),
    'reporting_rate', public.reporting_rate(), 'printed_at', now());
end $$;
