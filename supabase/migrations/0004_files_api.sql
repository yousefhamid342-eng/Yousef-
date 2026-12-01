-- =============================================================================
-- 0004_files_api.sql — File lifecycle API used by the Excel-like grid.
-- =============================================================================

-- Resolve a historical rate: explicit > rate for the date > latest.
create or replace function public.resolve_rate(p_date date, p_rate numeric)
returns numeric language sql stable as $$
  select coalesce(nullif(p_rate, 0), public.rate_on(p_date), public.latest_rate())
$$;

-- Validate a draft/new file payload before any write.
create or replace function public.validate_file_payload(p jsonb)
returns jsonb language plpgsql immutable as $$
declare
  v_name text := btrim(coalesce(p->>'file_name', ''));
  v_sp numeric := coalesce((p->>'selling_price')::numeric, 0);
  v_ec numeric := coalesce((p->>'estimated_cost')::numeric, 0);
  v_sc text := coalesce(p->>'selling_currency', 'USD');
  v_ec_cur text := coalesce(p->>'estimated_currency', 'USD');
  v_date date := coalesce(nullif(p->>'file_date', '')::date, current_date);
begin
  if v_name = '' and btrim(coalesce(p->>'file_number', '')) = '' then
    raise exception 'VALIDATION: اسم أو رقم الملف مطلوب / file name or number is required';
  end if;
  if v_sp < 0 then raise exception 'VALIDATION: السعر لا يمكن أن يكون سالبًا'; end if;
  if v_ec < 0 then raise exception 'VALIDATION: التكلفة لا يمكن أن تكون سالبة'; end if;
  if v_sc not in ('USD', 'EGP') then raise exception 'VALIDATION: عملة البيع غير صحيحة'; end if;
  if v_ec_cur not in ('USD', 'EGP') then raise exception 'VALIDATION: عملة التكلفة غير صحيحة'; end if;
  if v_date > current_date + 365 then raise exception 'VALIDATION: تاريخ الملف بعيد جدًا في المستقبل'; end if;
  return jsonb_build_object('ok', true);
end $$;

-- Create one file. Returns the created row from the financial view.
create or replace function public.create_file(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_id uuid;
  v_number text;
  v_date date := coalesce(nullif(p->>'file_date', '')::date, current_date);
  v_seq bigint;
  v_sell_cur text := coalesce(nullif(p->>'selling_currency', ''), 'USD');
  v_est_cur text := coalesce(nullif(p->>'estimated_currency', ''), 'USD');
  v_customer uuid;
  v_initial numeric := coalesce(nullif(p->>'initial_payment_amount', '')::numeric, 0);
begin
  perform public.require_user();
  perform public.validate_file_payload(p);
  perform public.assert_period_open(v_date);

  v_customer := public.resolve_customer(p->>'customer_name');
  v_seq := nextval('public.file_number_seq');
  v_number := coalesce(nullif(btrim(p->>'file_number'), ''), 'F-' || lpad(v_seq::text, 4, '0'));

  insert into public.files (
    file_number, file_seq, file_name, file_type, customer_id, customer_name, file_date,
    selling_currency, selling_price, selling_rate,
    estimated_currency, estimated_cost, estimated_rate,
    initial_payment_amount, initial_payment_currency, initial_payment_rate,
    initial_payment_treasury, notes, status, created_by, updated_by
  ) values (
    v_number, v_seq, btrim(p->>'file_name'), coalesce(nullif(p->>'file_type', ''), 'general'),
    v_customer, nullif(btrim(coalesce(p->>'customer_name', '')), ''), v_date,
    v_sell_cur, coalesce(nullif(p->>'selling_price', '')::numeric, 0),
    public.resolve_rate(v_date, nullif(p->>'selling_rate', '')::numeric),
    v_est_cur, coalesce(nullif(p->>'estimated_cost', '')::numeric, 0),
    public.resolve_rate(v_date, nullif(p->>'estimated_rate', '')::numeric),
    greatest(v_initial, 0), coalesce(nullif(p->>'initial_payment_currency', ''), v_sell_cur),
    case when v_initial > 0 then public.resolve_rate(v_date, nullif(p->>'initial_payment_rate', '')::numeric) end,
    nullif(p->>'initial_payment_treasury', '')::uuid,
    nullif(btrim(coalesce(p->>'notes', '')), ''),
    case when coalesce(p->>'status', 'open') in ('open', 'draft') then coalesce(p->>'status', 'open') else 'open' end,
    public.current_user_id(), public.current_user_id()
  ) returning id into v_id;

  -- Post the sale invoice immediately for open files (recognized revenue).
  perform public.post_invoice_delta(v_id, 'فاتورة أولية');

  -- Optional cash collected at creation.
  if v_initial > 0 and (p->>'initial_payment_treasury') is not null then
    perform public.add_transaction(jsonb_build_object(
      'file_id', v_id, 'type', 'income', 'amount', v_initial,
      'currency', coalesce(nullif(p->>'initial_payment_currency', ''), v_sell_cur),
      'exchange_rate', public.resolve_rate(v_date, nullif(p->>'initial_payment_rate', '')::numeric),
      'treasury_id', p->>'initial_payment_treasury', 'tx_date', v_date,
      'description', 'دفعة مقدمة عند إنشاء الملف',
      'idempotency_key', 'file-initial:' || v_id::text));
    update public.files set initial_payment_posted = true where id = v_id;
  end if;

  perform public.audit('files', v_id::text, 'create', null, p);
  return (select to_jsonb(v) from public.v_file_financials v where v.id = v_id);
end $$;

-- Bulk create from an Excel paste. All-or-nothing: validated, then inserted
-- inside a single subtransaction so a bad row cannot partially import.
create or replace function public.create_files_bulk(p_rows jsonb)
returns jsonb language plpgsql as $$
declare
  v_row jsonb;
  v_i int := 0;
  v_ids uuid[] := '{}';
  v_errors jsonb := '[]';
  v_id uuid;
begin
  perform public.require_user();
  if jsonb_typeof(p_rows) <> 'array' then
    raise exception 'VALIDATION: bulk payload must be an array';
  end if;
  if jsonb_array_length(p_rows) > 500 then
    raise exception 'VALIDATION: الحد الأقصى 500 صف في المرة الواحدة';
  end if;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_i := v_i + 1;
    begin
      perform public.validate_file_payload(v_row);
      v_id := (public.create_file(v_row)->>'id')::uuid;
      v_ids := v_ids || v_id;
    exception when others then
      v_errors := v_errors || jsonb_build_object('row', v_i, 'message', sqlerrm);
    end;
  end loop;

  return jsonb_build_object(
    'created', coalesce(array_length(v_ids, 1), 0),
    'ids', to_jsonb(v_ids),
    'errors', v_errors);
end $$;

-- Update editable header fields. Posted financial transactions are untouched:
-- selling-price changes post a linked invoice adjustment instead.
create or replace function public.update_file(p_id uuid, p jsonb, p_expected_version int default null)
returns jsonb language plpgsql as $$
declare
  f record;
  v_date date;
  v_sell numeric;
  v_est numeric;
  v_old jsonb;
  v_price_changed boolean := false;
begin
  perform public.require_user();
  select * into f from public.files where id = p_id for update;
  if f is null then raise exception 'FILE_NOT_FOUND'; end if;
  if f.status = 'archived' then raise exception 'LOCKED: الملف مؤرشف ولا يمكن تعديله'; end if;
  if p_expected_version is not null and f.row_version <> p_expected_version then
    raise exception 'CONFLICT: تم تعديل الملف من مكان آخر، أعد التحميل'
      using errcode = '40001';
  end if;

  v_old := to_jsonb(f);
  v_date := coalesce(nullif(p->>'file_date', '')::date, f.file_date);
  v_sell := coalesce(nullif(p->>'selling_price', '')::numeric, f.selling_price);
  v_est := coalesce(nullif(p->>'estimated_cost', '')::numeric, f.estimated_cost);
  if v_sell < 0 or v_est < 0 then raise exception 'VALIDATION: القيم المالية لا يمكن أن تكون سالبة'; end if;
  if btrim(coalesce(p->>'file_name', f.file_name)) = '' then
    raise exception 'VALIDATION: اسم الملف مطلوب';
  end if;
  perform public.assert_period_open(v_date);
  v_price_changed := p ? 'selling_price' or p ? 'selling_currency';

  update public.files set
    file_name = coalesce(nullif(btrim(p->>'file_name'), ''), file_name),
    file_type = coalesce(nullif(p->>'file_type', ''), file_type),
    customer_id = case when p ? 'customer_name' then public.resolve_customer(p->>'customer_name') else customer_id end,
    customer_name = case when p ? 'customer_name'
                         then nullif(btrim(coalesce(p->>'customer_name', '')), '') else customer_name end,
    file_date = v_date,
    selling_currency = coalesce(nullif(p->>'selling_currency', ''), selling_currency),
    selling_price = v_sell,
    selling_rate = case when p ? 'selling_rate' then public.resolve_rate(v_date, nullif(p->>'selling_rate', '')::numeric) else selling_rate end,
    estimated_currency = coalesce(nullif(p->>'estimated_currency', ''), estimated_currency),
    estimated_cost = v_est,
    estimated_rate = case when p ? 'estimated_rate' then public.resolve_rate(v_date, nullif(p->>'estimated_rate', '')::numeric) else estimated_rate end,
    notes = case when p ? 'notes' then nullif(btrim(coalesce(p->>'notes', '')), '') else notes end,
    status = case when p ? 'status' and coalesce(p->>'status', '') in ('draft', 'open', 'closed')
                  then p->>'status' else status end,
    closed_at = case when p ? 'status' and p->>'status' = 'closed' then coalesce(closed_at, now()) else closed_at end,
    row_version = row_version + 1,
    updated_at = now(),
    updated_by = public.current_user_id()
  where id = p_id;

  if v_price_changed then
    perform public.post_invoice_delta(p_id, 'تعديل سعر البيع');
  end if;

  perform public.audit('files', p_id::text, 'update', v_old,
                       (select to_jsonb(x) from public.files x where x.id = p_id));
  return (select to_jsonb(v) from public.v_file_financials v where v.id = p_id);
end $$;

-- Bulk inline edits coming from spreadsheet copy/paste into existing rows.
create or replace function public.update_files_bulk(p_patches jsonb)
returns jsonb language plpgsql as $$
declare
  v_patch jsonb;
  v_id uuid;
  v_errors jsonb := '[]';
  v_updated int := 0;
  v_row jsonb;
begin
  perform public.require_user();
  for v_patch in select * from jsonb_array_elements(p_patches) loop
    begin
      v_id := (v_patch->>'id')::uuid;
      v_row := public.update_file(v_id, v_patch - 'id', nullif(v_patch->>'row_version', '')::int);
      v_updated := v_updated + 1;
    exception when others then
      v_errors := v_errors || jsonb_build_object('id', v_patch->>'id', 'message', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('updated', v_updated, 'errors', v_errors);
end $$;

create or replace function public.close_file(p_id uuid)
returns jsonb language plpgsql as $$
begin
  perform public.require_user();
  perform public.set_file_status(p_id, 'closed');
  return (select to_jsonb(v) from public.v_file_financials v where v.id = p_id);
end $$;

create or replace function public.reopen_file(p_id uuid)
returns jsonb language plpgsql as $$
begin
  perform public.require_user();
  perform public.set_file_status(p_id, 'open');
  return (select to_jsonb(v) from public.v_file_financials v where v.id = p_id);
end $$;

create or replace function public.archive_file(p_id uuid)
returns jsonb language plpgsql as $$
begin
  perform public.require_user();
  perform public.set_file_status(p_id, 'archived');
  return (select to_jsonb(v) from public.v_file_financials v where v.id = p_id);
end $$;

create or replace function public.restore_file(p_id uuid)
returns jsonb language plpgsql as $$
declare f record;
begin
  perform public.require_user();
  select * into f from public.files where id = p_id;
  if f is null then raise exception 'FILE_NOT_FOUND'; end if;
  perform public.set_file_status(p_id, coalesce(f.status_before_archive, 'open'));
  return (select to_jsonb(v) from public.v_file_financials v where v.id = p_id);
end $$;

-- Delete is only allowed for files with no posted financial activity.
create or replace function public.delete_file(p_id uuid)
returns jsonb language plpgsql as $$
declare v_count int;
begin
  perform public.require_user();
  select count(*) into v_count from public.transactions where file_id = p_id;
  if v_count > 0 then
    raise exception 'LOCKED: لا يمكن حذف ملف له حركات مالية — أرشفه بدلًا من ذلك';
  end if;
  perform public.reverse_journal('invoice', p_id, 'حذف ملف');
  delete from public.files where id = p_id;
  perform public.audit('files', p_id::text, 'delete', null, null);
  return jsonb_build_object('deleted', p_id);
end $$;

-- Full file detail: summary + chronological transactions with running balance.
create or replace function public.file_detail(p_id uuid)
returns jsonb language plpgsql stable as $$
declare
  v_file jsonb;
  v_tx jsonb;
  v_costs jsonb;
  v_journal jsonb;
  v_alloc jsonb;
begin
  select to_jsonb(v) into v_file from public.v_file_financials v where v.id = p_id;
  if v_file is null then raise exception 'FILE_NOT_FOUND'; end if;

  select coalesce(jsonb_agg(t order by t.tx_date, t.tx_no), '[]'::jsonb) into v_tx
    from (
      select tr.id, tr.tx_no, tr.tx_date, tr.type, tr.subtype, tr.category,
             coalesce(nullif(tr.description, ''), fc.name_ar, '') as description,
             tr.amount, tr.currency, tr.exchange_rate, tr.amount_usd, tr.amount_egp,
             tr.is_paid, tr.cash_direction,
             (case when tr.currency = 'USD' then tr.cash_usd else tr.cash_egp end) as cash_change,
             tr.treasury_id, tw.name as treasury_name,
             tr.person_name,
             sum(tr.cash_usd) over (order by tr.tx_date, tr.tx_no rows between unbounded preceding and current row) as running_usd,
             sum(tr.cash_egp) over (order by tr.tx_date, tr.tx_no rows between unbounded preceding and current row) as running_egp,
             tr.cost_usd, tr.payable_usd, tr.is_reversal, tr.reversal_of, tr.created_at
        from public.transactions tr
        left join public.treasuries tw on tw.id = tr.treasury_id
        left join public.expense_categories fc on fc.code = tr.category
       where tr.file_id = p_id and tr.is_posted and tr.voided_at is null
    ) t;

  select coalesce(jsonb_agg(c order by c.tx_date, c.tx_no), '[]'::jsonb) into v_costs
    from (
      select tr.id, tr.tx_no, tr.tx_date, tr.category, coalesce(fc.name_ar, tr.description) as category_name,
             tr.amount, tr.currency, tr.exchange_rate, tr.amount_usd, tr.amount_egp,
             tr.is_paid, greatest(tr.payable_usd - coalesce(al.paid_usd, 0), 0) as unpaid_usd,
             coalesce(al.paid_usd, 0) as paid_usd, tr.description, tw.name as treasury_name,
             coalesce(nullif(tr.counterparty, ''), tr.description) as supplier
        from public.transactions tr
        left join public.expense_categories fc on fc.code = tr.category
        left join public.treasuries tw on tw.id = tr.treasury_id
        left join lateral (
          select sum(amount_usd) as paid_usd from public.cost_allocations where cost_tx_id = tr.id
        ) al on true
       where tr.file_id = p_id and tr.type in ('expense', 'cost') and tr.is_posted and tr.voided_at is null
    ) c;

  select coalesce(jsonb_agg(j order by j.entry_no, j.line_no), '[]'::jsonb) into v_journal
    from (
      select je.entry_no, je.entry_date, jl.line_no, jl.account_code, a.name as account_name,
             jl.debit, jl.credit, jl.memo, je.source_type, je.is_reversal
        from public.journal_entries je
        join public.journal_lines jl on jl.entry_id = je.id
        join public.accounts a on a.code = jl.account_code
       where je.file_id = p_id
    ) j;

  select coalesce(jsonb_agg(a), '[]'::jsonb) into v_alloc
    from (
      select al.id, al.cost_tx_id, al.payment_tx_id, al.amount_usd, al.amount_egp,
             pt.tx_date as payment_date, pt.description
        from public.cost_allocations al
        join public.transactions ct on ct.id = al.cost_tx_id
        join public.transactions pt on pt.id = al.payment_tx_id
       where ct.file_id = p_id
    ) a;

  return jsonb_build_object(
    'file', v_file,
    'transactions', v_tx,
    'costs', v_costs,
    'journal', v_journal,
    'allocations', v_alloc,
    'reporting_rate', public.reporting_rate());
end $$;
