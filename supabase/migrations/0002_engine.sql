-- =============================================================================
-- 0002_engine.sql — Authoritative accounting engine (PL/pgSQL)
--
-- Design rules encoded here:
--   * Exact NUMERIC arithmetic only. No floating point anywhere.
--   * Historical exchange rates are captured on every transaction and never
--     recalculated later. only the *current reporting rate* is a live setting.
--   * Recognized revenue is posted through customer invoices. An invoice is
--     created once per file (on posting a confirmed sale); later selling-price
--     edits on an open file post a linked invoice adjustment.
--   * Unpaid costs are tracked as payables and settled FIFO by supplier
--     payments (type 'payment'), so "remaining unpaid costs" is exact.
--   * Every posting writes balanced double-entry journal lines.
--   * Posted financial rows are never edited in place: corrections are linked
--     reversals + corrected rows (full audit trail).
-- =============================================================================

-- pgcrypto is available on Supabase and created by the platform when needed.

-- ---------------------------------------------------------------- helpers ---
create or replace function public.current_user_id()
returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

create or replace function public.setting(p_key text)
returns text language sql stable as $$
  select value from public.app_settings where key = p_key
$$;

create or replace function public.setting_num(p_key text, p_default numeric)
returns numeric language sql stable as $$
  select coalesce((select value::numeric from public.app_settings where key = p_key), p_default)
$$;

create or replace function public.require_user()
returns uuid language plpgsql stable as $$
declare v uuid := public.current_user_id();
begin
  if v is null then
    raise exception 'AUTH_REQUIRED: session expired or missing' using errcode = '42501';
  end if;
  return v;
end $$;

create or replace function public.latest_rate()
returns numeric language sql stable as $$
  select coalesce(
    (select egp_per_usd from public.exchange_rates order by rate_date desc limit 1),
    public.setting_num('default_egp_per_usd', 50))
$$;

create or replace function public.rate_on(p_date date)
returns numeric language sql stable as $$
  select coalesce(
    (select egp_per_usd from public.exchange_rates where rate_date <= p_date order by rate_date desc limit 1),
    (select egp_per_usd from public.exchange_rates order by rate_date asc limit 1),
    public.setting_num('default_egp_per_usd', 50))
$$;

create or replace function public.reporting_rate()
returns numeric language sql stable as $$
  select coalesce(
    (select value::numeric from public.app_settings where key = 'reporting_egp_per_usd'),
    public.latest_rate())
$$;

-- Convert an amount into USD/EGP using an explicit historical rate.
create or replace function public.money_pair(p_amount numeric, p_currency text, p_rate numeric)
returns table (usd numeric, egp numeric) language sql immutable as $$
  select
    case when p_currency = 'USD' then round(p_amount, 2) else round(p_amount / p_rate, 2) end,
    case when p_currency = 'EGP' then round(p_amount, 2) else round(p_amount * p_rate, 2) end
$$;

-- ------------------------------------------------------------ audit trail ---
create or replace function public.audit(
  p_table text, p_record_id text, p_action text, p_old jsonb, p_new jsonb)
returns void language sql as $$
  insert into public.audit_log(table_name, record_id, action, old_data, new_data, user_id)
  values (p_table, p_record_id, p_action, p_old, p_new, public.current_user_id())
$$;

-- ------------------------------------------------------------------- dates ---
create or replace function public.ensure_period(p_date date)
returns uuid language plpgsql as $$
declare v_id uuid; v_month date := date_trunc('month', p_date)::date;
begin
  select id into v_id from public.accounting_periods where period_start = v_month;
  if v_id is null then
    insert into public.accounting_periods(period_start, period_end, status)
    values (v_month, (v_month + interval '1 month - 1 day')::date, 'open')
    returning id into v_id;
  end if;
  return v_id;
end $$;

create or replace function public.assert_period_open(p_date date)
returns void language plpgsql stable as $$
declare v_start date := date_trunc('month', p_date)::date; v_status text;
begin
  select status into v_status from public.accounting_periods where period_start = v_start;
  if v_status = 'locked' then
    raise exception 'PERIOD_LOCKED: المحاسبة مقفلة للشهر %', to_char(v_start, 'YYYY-MM')
      using errcode = 'P0001';
  end if;
end $$;

-- -------------------------------------------------------- journal postings ---
-- post_journal: writes one balanced entry from a jsonb array of lines.
-- Each line: {"account": "1000", "debit": 100.00, "credit": 0, "memo": "...",
--             "orig_amount": 100, "orig_currency": "USD", "file_id": "..."}
create or replace function public.post_journal(
  p_date date,
  p_memo text,
  p_source_type text,
  p_source_id uuid,
  p_file_id uuid,
  p_lines jsonb,
  p_reversal_of uuid default null)
returns uuid language plpgsql as $$
declare
  v_entry uuid;
  v_period uuid;
  v_line jsonb;
  v_no int := 0;
  v_debit numeric := 0;
  v_credit numeric := 0;
  v_reversal boolean := p_reversal_of is not null;
begin
  if p_lines is null or jsonb_array_length(p_lines) = 0 then
    return null;
  end if;
  perform public.assert_period_open(p_date);
  v_period := public.ensure_period(p_date);

  insert into public.journal_entries(entry_date, memo, source_type, source_id, file_id,
                                     is_reversal, reversal_of, period_id, created_by)
  values (p_date, p_memo, p_source_type, p_source_id, p_file_id, v_reversal, p_reversal_of,
          v_period, public.current_user_id())
  returning id into v_entry;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_no := v_no + 1;
    v_debit := v_debit + coalesce((v_line->>'debit')::numeric, 0);
    v_credit := v_credit + coalesce((v_line->>'credit')::numeric, 0);
    insert into public.journal_lines(entry_id, line_no, account_code, debit, credit, memo,
                                     orig_amount, orig_currency, file_id)
    values (v_entry, v_no, v_line->>'account',
            round(coalesce((v_line->>'debit')::numeric, 0), 2),
            round(coalesce((v_line->>'credit')::numeric, 0), 2),
            v_line->>'memo',
            nullif(v_line->>'orig_amount', '')::numeric,
            nullif(v_line->>'orig_currency', ''),
            coalesce(nullif(v_line->>'file_id', '')::uuid, p_file_id));
  end loop;

  if round(v_debit, 2) <> round(v_credit, 2) then
    raise exception 'UNBALANCED_ENTRY: debit % <> credit % (source %)', v_debit, v_credit, p_source_type
      using errcode = 'P0001';
  end if;
  return v_entry;
end $$;

-- Reverses every journal entry linked to a source document (idempotent).
create or replace function public.reverse_journal(p_source_type text, p_source_id uuid, p_memo text)
returns integer language plpgsql as $$
declare
  r record; n int := 0; v_lines jsonb;
begin
  for r in
    select * from public.journal_entries
     where source_type = p_source_type and source_id = p_source_id and is_reversal = false
       and not exists (select 1 from public.journal_entries x where x.reversal_of = journal_entries.id)
  loop
    select jsonb_agg(jsonb_build_object(
             'account', account_code,
             'debit', credit,
             'credit', debit,
             'memo', coalesce(memo, ''),
             'file_id', coalesce(file_id::text, '')))
      into v_lines
      from public.journal_lines where entry_id = r.id;
    perform public.post_journal(r.entry_date, coalesce(p_memo, 'Reverse: ' || coalesce(r.memo, '')),
                                p_source_type, p_source_id, r.file_id, v_lines, r.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ------------------------------------------------------- file invoice (AR) ---
-- Ensures recognized revenue equals the current net selling price.
-- First call posts the sale invoice; later calls post an adjustment for the delta.
create or replace function public.post_invoice_delta(p_file_id uuid, p_reason text default null)
returns void language plpgsql as $$
declare
  f record;
  v_target numeric;
  v_delta numeric;
  v_lines jsonb;
  v_source uuid;
begin
  select * into f from public.files where id = p_file_id for update;
  if f is null then raise exception 'FILE_NOT_FOUND'; end if;
  if f.status = 'draft' then return; end if;
  v_target := f.selling_price_usd;
  v_delta := round(v_target - f.invoice_posted_usd, 2);
  if v_delta = 0 then return; end if;

  v_source := gen_random_uuid();
  if v_delta > 0 then
    v_lines := jsonb_build_array(
      jsonb_build_object('account', '1100', 'debit', v_delta, 'credit', 0,
                         'memo', coalesce(p_reason, 'فاتورة عميل ' || f.file_number),
                         'orig_amount', abs(v_delta), 'orig_currency', 'USD'),
      jsonb_build_object('account', '4000', 'debit', 0, 'credit', v_delta,
                         'memo', coalesce(p_reason, 'إيراد ملف ' || f.file_number)));
  else
    v_lines := jsonb_build_array(
      jsonb_build_object('account', '4000', 'debit', abs(v_delta), 'credit', 0,
                         'memo', coalesce(p_reason, 'تخفيض إيراد ' || f.file_number)),
      jsonb_build_object('account', '1100', 'debit', 0, 'credit', abs(v_delta),
                         'memo', coalesce(p_reason, 'تخفيض فاتورة ' || f.file_number)));
  end if;

  perform public.post_journal(f.file_date, 'Invoice ' || f.file_number, 'invoice', v_source, f.id, v_lines);
  update public.files set invoice_posted_usd = v_target, updated_at = now() where id = f.id;
end $$;

-- ------------------------------------------------------------- FX posting ---
-- The general ledger is maintained in the functional currency (USD). Every
-- line keeps its original amount + currency for the historical record, while
-- debit/credit are expressed in USD so the books always balance.
create or replace function public.post_exchange_journal(p_tx_id uuid)
returns void language plpgsql as $$
declare t record; v_lines jsonb;
begin
  select * into t from public.transactions where id = p_tx_id;
  if t is null then return; end if;
  if t.currency = 'USD' then
    if t.fx_direction = 'in' then
      v_lines := jsonb_build_array(
        jsonb_build_object('account', '1010', 'debit', t.amount_usd, 'credit', 0,
                           'memo', 'شراء دولار', 'orig_amount', t.amount, 'orig_currency', 'USD'),
        jsonb_build_object('account', '1020', 'debit', 0, 'credit', t.amount_usd,
                           'memo', 'مقابل بالجنيه', 'orig_amount', t.amount_egp, 'orig_currency', 'EGP'));
    else
      v_lines := jsonb_build_array(
        jsonb_build_object('account', '1020', 'debit', t.amount_usd, 'credit', 0,
                           'memo', 'بيع دولار', 'orig_amount', t.amount_egp, 'orig_currency', 'EGP'),
        jsonb_build_object('account', '1010', 'debit', 0, 'credit', t.amount_usd,
                           'memo', 'بيع دولار', 'orig_amount', t.amount, 'orig_currency', 'USD'));
    end if;
  else
    if t.fx_direction = 'out' then
      v_lines := jsonb_build_array(
        jsonb_build_object('account', '1010', 'debit', t.amount_usd, 'credit', 0,
                           'memo', 'شراء دولار', 'orig_amount', t.amount_usd, 'orig_currency', 'USD'),
        jsonb_build_object('account', '1020', 'debit', 0, 'credit', t.amount_usd,
                           'memo', 'مقابل بالجنيه', 'orig_amount', t.amount, 'orig_currency', 'EGP'));
    else
      v_lines := jsonb_build_array(
        jsonb_build_object('account', '1020', 'debit', t.amount_usd, 'credit', 0,
                           'memo', 'بيع دولار', 'orig_amount', t.amount, 'orig_currency', 'EGP'),
        jsonb_build_object('account', '1010', 'debit', 0, 'credit', t.amount_usd,
                           'memo', 'بيع دولار', 'orig_amount', t.amount_usd, 'orig_currency', 'USD'));
    end if;
  end if;
  perform public.post_journal(t.tx_date, 'Currency exchange', 'exchange', t.id, null, v_lines);
end $$;

-- --------------------------------------------------------- cash documents ---
-- Posts balanced double-entry (in USD functional currency) for a cash
-- movement. Original currency/amount is preserved on each line.
create or replace function public.post_cash_journal(p_tx_id uuid)
returns void language plpgsql as $$
declare
  t record;
  v_treasury_code text;
  v_lines jsonb;
  v_usd numeric;
  v_desc text;
begin
  select * into t from public.transactions where id = p_tx_id;
  if t is null then return; end if;
  if t.type = 'exchange' then perform public.post_exchange_journal(p_tx_id); return; end if;
  if t.is_posted is not true then return; end if;

  select case currency when 'USD' then '1010' else '1020' end
    into v_treasury_code from public.treasuries where id = t.treasury_id;
  v_usd := t.amount_usd;
  v_desc := coalesce(nullif(t.description, ''), t.type);

  if t.cash_direction = 'none' then
    -- Incurred but unpaid cost (accrual) — no cash account involved.
    if t.type = 'cost' then
      v_lines := jsonb_build_array(
        jsonb_build_object('account', '5100', 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                           'orig_amount', t.amount, 'orig_currency', t.currency),
        jsonb_build_object('account', '2000', 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                           'orig_amount', t.amount, 'orig_currency', t.currency));
    end if;
  elsif t.cash_direction = 'in' then
    case t.type
      when 'income' then
        v_lines := jsonb_build_array(
          jsonb_build_object('account', v_treasury_code, 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', '1100', 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency));
      when 'return' then
        v_lines := jsonb_build_array(
          jsonb_build_object('account', v_treasury_code, 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', '1300', 'debit', 0, 'credit', v_usd, 'memo', 'إرجاع سحب',
                             'orig_amount', t.amount, 'orig_currency', t.currency));
      else -- adjustment in (cash discovered, profit share)
        v_lines := jsonb_build_array(
          jsonb_build_object('account', v_treasury_code, 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', '4950', 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency));
    end case;
  else -- out
    case t.type
      when 'expense' then
        v_lines := jsonb_build_array(
          jsonb_build_object('account', case when t.category in ('salaries', 'rent', 'utilities', 'admin', 'other_opex')
                                             then '5200' else '5100' end,
                             'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', v_treasury_code, 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency));
      when 'cost' then
        v_lines := jsonb_build_array(
          jsonb_build_object('account', '5100', 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', v_treasury_code, 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency));
      when 'payment' then
        v_lines := jsonb_build_array(
          jsonb_build_object('account', '2000', 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', v_treasury_code, 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency));
      when 'withdrawal' then
        v_lines := jsonb_build_array(
          jsonb_build_object('account', '1300', 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', v_treasury_code, 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency));
      when 'refund' then
        v_lines := jsonb_build_array(
          jsonb_build_object('account', '4000', 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', v_treasury_code, 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency));
      else -- adjustment out
        v_lines := jsonb_build_array(
          jsonb_build_object('account', '4950', 'debit', v_usd, 'credit', 0, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency),
          jsonb_build_object('account', v_treasury_code, 'debit', 0, 'credit', v_usd, 'memo', v_desc,
                             'orig_amount', t.amount, 'orig_currency', t.currency));
    end case;
  end if;

  perform public.post_journal(t.tx_date, v_desc, 'transaction', t.id, t.file_id, v_lines);
end $$;

create or replace function public.reverse_cash_journal(p_tx_id uuid, p_memo text)
returns void language plpgsql as $$
begin
  perform public.reverse_journal('transaction', p_tx_id, p_memo);
  perform public.reverse_journal('exchange', p_tx_id, p_memo);
end $$;

-- --------------------------------------------------------- seq generation ---
create or replace function public.next_file_number()
returns text language plpgsql as $$
declare v bigint;
begin
  select coalesce(max(file_seq), 1000) + 1 into v from public.files;
  return 'F-' || lpad(v::text, 4, '0');
end $$;

create or replace function public.resolve_customer(p_name text)
returns uuid language plpgsql as $$
declare v_id uuid; v_name text := btrim(coalesce(p_name, ''));
begin
  if v_name = '' then return null; end if;
  select id into v_id from public.customers where lower(btrim(name)) = lower(v_name);
  if v_id is null then
    insert into public.customers(name) values (v_name) returning id into v_id;
  end if;
  return v_id;
end $$;

-- ------------------------------------------------------------ file status ---
create or replace function public.set_file_status(p_file_id uuid, p_status text)
returns void language plpgsql as $$
declare f record; v_old text;
begin
  select * into f from public.files where id = p_file_id for update;
  if f is null then raise exception 'FILE_NOT_FOUND'; end if;
  if p_status not in ('draft', 'open', 'closed', 'archived') then
    raise exception 'INVALID_STATUS: %', p_status;
  end if;
  v_old := f.status;
  update public.files
     set status = p_status,
         status_before_archive = case when p_status = 'archived' then v_old else status_before_archive end,
         archived_at = case when p_status = 'archived' then now() else null end,
         closed_at = case when p_status = 'closed' then now() else closed_at end,
         closed_by = case when p_status = 'closed' then public.current_user_id() else closed_by end,
         updated_at = now(),
         updated_by = public.current_user_id()
   where id = p_file_id;
  perform public.audit('files', p_file_id::text, 'status', jsonb_build_object('status', v_old),
                       jsonb_build_object('status', p_status));
end $$;

-- -------------------------------------------------------------- treasury ---
create or replace function public.treasury_balance(p_treasury_id uuid)
returns numeric language sql stable as $$
  select round(coalesce(t.opening_balance, 0) + coalesce(sum(x.cash_bal), 0), 2)
    from public.treasuries t
    left join lateral (
      select case when tr.currency = 'USD' then tr.cash_usd else tr.cash_egp end as cash_bal
        from public.transactions tr
       where tr.treasury_id = t.id and tr.is_posted and tr.voided_at is null
    ) x on true
   where t.id = p_treasury_id
   group by t.opening_balance
$$;
