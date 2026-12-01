-- =============================================================================
-- 0005_transactions_api.sql — Cash + cost posting engine.
--
-- Users only ever supply: amount, currency, exchange rate (optional),
-- treasury, date, description. Debit/credit accounts, journals, treasury
-- movements and allocation of supplier payments are all generated here.
-- =============================================================================

create or replace function public.assert_treasury(p_id uuid, p_currency text)
returns void language plpgsql stable as $$
declare t record;
begin
  select * into t from public.treasuries where id = p_id;
  if t is null then raise exception 'VALIDATION: الخزينة غير موجودة'; end if;
  if not t.is_active then raise exception 'VALIDATION: الخزينة غير نشطة'; end if;
  if t.currency <> p_currency then
    raise exception 'VALIDATION: عملة الحركة (%) لا تطابق عملة الخزينة (%)', p_currency, t.currency;
  end if;
end $$;

-- A user never has to pick a treasury: fall back to the active default for
-- that currency, then to the first active treasury of that currency.
create or replace function public.default_treasury(p_currency text)
returns uuid language sql stable as $$
  select id from public.treasuries
   where is_active and currency = p_currency
   order by is_default desc, created_at
   limit 1
$$;

-- FIFO-allocation of a supplier payment against that file's unpaid costs.
create or replace function public.allocate_supplier_payment(p_payment_id uuid)
returns void language plpgsql as $$
declare
  pay record;
  c record;
  v_left_usd numeric;
  v_left_egp numeric;
  v_take_usd numeric;
  v_take_egp numeric;
  v_allocated_usd numeric;
begin
  select * into pay from public.transactions where id = p_payment_id;
  if pay is null or pay.type <> 'payment' then return; end if;
  select coalesce(sum(al.amount_usd), 0) into v_allocated_usd
    from public.cost_allocations al where al.payment_tx_id = p_payment_id;
  v_left_usd := round(pay.amount_usd - v_allocated_usd, 2);
  v_left_egp := pay.amount_egp;

  for c in
    select tr.id, tr.amount_usd, tr.amount_egp,
           coalesce((select sum(amount_usd) from public.cost_allocations where cost_tx_id = tr.id), 0) as paid_usd,
           coalesce((select sum(amount_egp) from public.cost_allocations where cost_tx_id = tr.id), 0) as paid_egp
      from public.transactions tr
     where tr.file_id = pay.file_id and tr.type = 'cost' and tr.is_paid = false
       and tr.is_posted and tr.voided_at is null
     order by tr.tx_date, tr.tx_no
  loop
    exit when v_left_usd <= 0.004;
    v_take_usd := least(v_left_usd, round(c.amount_usd - c.paid_usd, 2));
    v_take_egp := least(v_left_egp, round(c.amount_egp - c.paid_egp, 2));
    if v_take_usd <= 0.004 then continue; end if;
    if v_take_egp <= 0.004 then v_take_egp := v_take_usd; end if;
    insert into public.cost_allocations(cost_tx_id, payment_tx_id, amount_usd, amount_egp)
    values (c.id, p_payment_id, v_take_usd, v_take_egp)
    on conflict (cost_tx_id, payment_tx_id) do update
      set amount_usd = public.cost_allocations.amount_usd + excluded.amount_usd,
          amount_egp = public.cost_allocations.amount_egp + excluded.amount_egp;
    v_left_usd := round(v_left_usd - v_take_usd, 2);
    v_left_egp := round(v_left_egp - v_take_egp, 2);
  end loop;
end $$;

-- ---------------------------------------------------------- add_transaction ---
-- Single entry point for every cash / cost movement.
-- p: {file_id?, type, subtype?, category?, description, amount, currency,
--     exchange_rate?, treasury_id, tx_date, is_paid?, person_name?, customer_id?,
--     idempotency_key?}
create or replace function public.add_transaction(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_type text := p->>'type';
  v_cur text := coalesce(p->>'currency', 'USD');
  v_amount numeric := round(coalesce((p->>'amount')::numeric, 0), 2);
  v_date date := coalesce(nullif(p->>'tx_date', '')::date, current_date);
  v_rate numeric;
  v_id uuid;
  v_pair record;
  v_file record;
  v_customer uuid;
  v_tx_no bigint;
  v_existing uuid;
  v_treasury uuid;
  v_key text := nullif(p->>'idempotency_key', '');
begin
  perform public.require_user();
  if v_type not in ('income', 'expense', 'cost', 'payment', 'withdrawal', 'return', 'refund', 'adjustment') then
    raise exception 'VALIDATION: نوع الحركة غير صحيح (%)', v_type;
  end if;
  if v_amount <= 0 then raise exception 'VALIDATION: المبلغ يجب أن يكون أكبر من صفر'; end if;
  if v_cur not in ('USD', 'EGP') then raise exception 'VALIDATION: العملة غير صحيحة'; end if;
  perform public.assert_period_open(v_date);

  -- Idempotency: a repeated submit returns the original row instead of a duplicate.
  if v_key is not null then
    select id into v_existing from public.transactions where idempotency_key = v_key;
    if v_existing is not null then
      return jsonb_build_object('id', v_existing, 'duplicate', true);
    end if;
  end if;

  if v_type in ('withdrawal', 'return') then
    if nullif(btrim(coalesce(p->>'person_name', '')), '') is null then
      raise exception 'VALIDATION: اسم الشخص مطلوب';
    end if;
  end if;

  if v_type in ('income', 'expense', 'cost', 'payment', 'refund') and nullif(p->>'file_id', '') is null then
    raise exception 'VALIDATION: الملف مطلوب لهذا النوع من الحركات';
  end if;

  if nullif(p->>'file_id', '') is not null then
    select * into v_file from public.files where id = (p->>'file_id')::uuid for update;
    if v_file is null then raise exception 'FILE_NOT_FOUND'; end if;
    v_customer := v_file.customer_id;
    if v_file.status in ('archived', 'draft') then
      raise exception 'LOCKED: لا يمكن إضافة حركات مالية لملف مؤرشف أو مسودة';
    end if;
  end if;

  v_treasury := coalesce(nullif(p->>'treasury_id', '')::uuid, public.default_treasury(v_cur));
  perform public.assert_treasury(v_treasury, v_cur);
  v_rate := public.resolve_rate(v_date, nullif(p->>'exchange_rate', '')::numeric);
  select * into v_pair from public.money_pair(v_amount, v_cur, v_rate);

  insert into public.transactions (
    file_id, customer_id, type, subtype, category, description, amount, currency,
    exchange_rate, amount_usd, amount_egp, treasury_id, tx_date, is_paid, is_posted,
    person_name, counterparty, idempotency_key, created_by, updated_by)
  values (
    nullif(p->>'file_id', '')::uuid,
    coalesce(nullif(p->>'customer_id', '')::uuid, v_customer),
    v_type, nullif(p->>'subtype', ''), nullif(p->>'category', ''),
    nullif(btrim(coalesce(p->>'description', '')), ''),
    v_amount, v_cur, v_rate, v_pair.usd, v_pair.egp,
    v_treasury, v_date,
    coalesce((p->>'is_paid')::boolean, true), true,
    nullif(btrim(coalesce(p->>'person_name', '')), ''),
    nullif(btrim(coalesce(p->>'counterparty', '')), ''),
    v_key, public.current_user_id(), public.current_user_id())
  returning id, tx_no into v_id, v_tx_no;

  if v_type = 'payment' then
    perform public.allocate_supplier_payment(v_id);
  end if;

  perform public.post_cash_journal(v_id);
  perform public.audit('transactions', v_id::text, 'create', null, to_jsonb(p));

  return (select jsonb_build_object(
            'id', tr.id, 'tx_no', tr.tx_no, 'amount_usd', tr.amount_usd,
            'amount_egp', tr.amount_egp, 'exchange_rate', tr.exchange_rate,
            'cash_direction', tr.cash_direction, 'type', tr.type)
          from public.transactions tr where tr.id = v_id);
end $$;

-- Bulk entry (multiple expenses / receipts at once) — each row independent,
-- wrapped in its own subtransaction so one bad row does not abort the batch.
create or replace function public.add_transactions_bulk(p_rows jsonb)
returns jsonb language plpgsql as $$
declare
  v_row jsonb; v_ok jsonb := '[]'; v_errors jsonb := '[]'; v_i int := 0; v_res jsonb;
begin
  perform public.require_user();
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'VALIDATION: bulk payload must be an array'; end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_i := v_i + 1;
    begin
      v_res := public.add_transaction(v_row);
      v_ok := v_ok || jsonb_build_object('row', v_i, 'id', v_res->>'id', 'duplicate', coalesce((v_res->>'duplicate')::boolean, false));
    exception when others then
      v_errors := v_errors || jsonb_build_object('row', v_i, 'message', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('created', jsonb_array_length(v_ok), 'rows', v_ok, 'errors', v_errors);
end $$;

-- Void a posted transaction: writes a linked reversal (never deletes history)
-- and releases any supplier-payment allocation it created.
create or replace function public.void_transaction(p_id uuid, p_reason text default null)
returns jsonb language plpgsql as $$
declare t record;
begin
  perform public.require_user();
  select * into t from public.transactions where id = p_id for update;
  if t is null then raise exception 'TRANSACTION_NOT_FOUND'; end if;
  if t.voided_at is not null then raise exception 'ALREADY_VOIDED: تم إلغاء هذه الحركة بالفعل'; end if;
  perform public.assert_period_open(t.tx_date);

  -- Release any FIFO allocations this row created or consumed.
  if t.type = 'payment' then
    delete from public.cost_allocations where payment_tx_id = p_id;
  end if;
  if t.type = 'cost' then
    delete from public.cost_allocations where cost_tx_id = p_id;
  end if;

  -- The cash views exclude voided rows, so the treasury returns to its prior
  -- state automatically. The double-entry side gets an explicit linked
  -- reversal entry so the general ledger stays complete and auditable.
  perform public.reverse_cash_journal(p_id, 'إلغاء حركة #' || t.tx_no);

  update public.transactions
     set voided_at = now(), voided_by = public.current_user_id(),
         updated_at = now(), updated_by = public.current_user_id()
   where id = p_id;

  perform public.audit('transactions', p_id::text, 'void', to_jsonb(t),
                       jsonb_build_object('reason', p_reason));
  return jsonb_build_object('voided', p_id, 'tx_no', t.tx_no);
end $$;

-- Correct a posted transaction: void the original and post a corrected row.
create or replace function public.correct_transaction(p_id uuid, p jsonb, p_reason text default null)
returns jsonb language plpgsql as $$
declare t record; v_new jsonb;
begin
  perform public.require_user();
  select * into t from public.transactions where id = p_id;
  if t is null then raise exception 'TRANSACTION_NOT_FOUND'; end if;
  perform public.void_transaction(p_id, coalesce(p_reason, 'تصحيح حركة'));
  v_new := public.add_transaction(jsonb_build_object(
    'file_id', coalesce(p->>'file_id', t.file_id::text),
    'type', coalesce(p->>'type', t.type),
    'subtype', coalesce(p->>'subtype', t.subtype),
    'category', coalesce(p->>'category', t.category),
    'description', coalesce(p->>'description', t.description),
    'amount', coalesce(p->>'amount', t.amount),
    'currency', coalesce(p->>'currency', t.currency),
    'exchange_rate', coalesce(p->>'exchange_rate', t.exchange_rate),
    'treasury_id', coalesce(p->>'treasury_id', t.treasury_id::text),
    'tx_date', coalesce(p->>'tx_date', t.tx_date),
    'is_paid', coalesce((p->>'is_paid')::boolean, t.is_paid),
    'person_name', coalesce(p->>'person_name', t.person_name),
    'counterparty', coalesce(p->>'counterparty', t.counterparty),
    'idempotency_key', 'correct:' || p_id::text || ':' || extract(epoch from now())::bigint));
  update public.transactions set reversal_of = p_id
   where id = (v_new->>'id')::uuid and reversal_of is null;
  perform public.audit('transactions', p_id::text, 'correct', to_jsonb(t), v_new);
  return v_new;
end $$;

-- Mark an accrued cost as paid (creates the supplier payment + allocation).
create or replace function public.pay_cost(p jsonb)
returns jsonb language plpgsql as $$
declare t record; v_amount numeric; v_cur text;
begin
  perform public.require_user();
  select * into t from public.transactions where id = (p->>'cost_id')::uuid;
  if t is null or t.type <> 'cost' then raise exception 'VALIDATION: التكلفة غير موجودة'; end if;
  v_amount := coalesce(nullif(p->>'amount', '')::numeric, round(t.amount_usd - coalesce(
    (select sum(amount_usd) from public.cost_allocations where cost_tx_id = t.id), 0), 2));
  v_cur := coalesce(nullif(p->>'currency', ''), 'USD');
  return public.add_transaction(jsonb_build_object(
    'file_id', t.file_id,
    'type', 'payment',
    'category', t.category,
    'description', coalesce(nullif(p->>'description', ''), 'سداد تكلفة: ' || coalesce(t.description, '')),
    'amount', v_amount,
    'currency', v_cur,
    'exchange_rate', nullif(p->>'exchange_rate', '')::numeric,
    'treasury_id', p->>'treasury_id',
    'tx_date', coalesce(nullif(p->>'tx_date', '')::date, current_date),
    'idempotency_key', nullif(p->>'idempotency_key', '')));
end $$;

-- ------------------------------------------------------ personal withdrawal ---
create or replace function public.add_withdrawal(p jsonb)
returns jsonb language plpgsql as $$
begin
  perform public.require_user();
  return public.add_transaction(p || jsonb_build_object('type', 'withdrawal'));
end $$;

create or replace function public.add_withdrawal_return(p jsonb)
returns jsonb language plpgsql as $$
begin
  perform public.require_user();
  return public.add_transaction(p || jsonb_build_object('type', 'return'));
end $$;

-- ------------------------------------------------------------- FX exchange ---
-- Convert between treasuries. Creates a linked pair: USD out / EGP in (or the
-- reverse). Never counted as income or expense.
create or replace function public.exchange_currency(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_date date := coalesce(nullif(p->>'tx_date', '')::date, current_date);
  v_rate numeric := public.resolve_rate(v_date, nullif(p->>'exchange_rate', '')::numeric);
  v_from_id uuid := (p->>'from_treasury')::uuid;
  v_to_id uuid := (p->>'to_treasury')::uuid;
  v_from record; v_to record;
  v_amount numeric := round((p->>'amount')::numeric, 2);
  v_pair record;
  v_group uuid := gen_random_uuid();
  v_usd_tx uuid; v_egp_tx uuid;
  v_usd_amount numeric; v_egp_amount numeric;
begin
  perform public.require_user();
  if v_amount <= 0 then raise exception 'VALIDATION: المبلغ يجب أن يكون أكبر من صفر'; end if;
  perform public.assert_period_open(v_date);
  select * into v_from from public.treasuries where id = v_from_id;
  select * into v_to from public.treasuries where id = v_to_id;
  if v_from is null or v_to is null then raise exception 'VALIDATION: الخزينة غير موجودة'; end if;
  if v_from.currency = v_to.currency then raise exception 'VALIDATION: يجب أن تختلف عملة الخزينتين'; end if;
  if v_amount > public.treasury_balance(v_from.id) + 0.004 then
    raise exception 'VALIDATION: الرصيد غير كافٍ في خزينة %', v_from.name;
  end if;

  if v_from.currency = 'USD' then
    v_usd_amount := v_amount; v_egp_amount := round(v_amount * v_rate, 2);
    insert into public.transactions(file_id, type, description, amount, currency, exchange_rate,
      amount_usd, amount_egp, treasury_id, tx_date, fx_group, fx_direction, created_by, updated_by)
    values (null, 'exchange', coalesce(p->>'description', 'تحويل عملة'), v_usd_amount, 'USD', v_rate,
      v_usd_amount, v_egp_amount, v_from.id, v_date, v_group, 'out', public.current_user_id(), public.current_user_id())
    returning id into v_usd_tx;
    insert into public.transactions(file_id, type, description, amount, currency, exchange_rate,
      amount_usd, amount_egp, treasury_id, tx_date, fx_group, fx_direction, created_by, updated_by)
    values (null, 'exchange', coalesce(p->>'description', 'تحويل عملة'), v_egp_amount, 'EGP', v_rate,
      v_usd_amount, v_egp_amount, v_to.id, v_date, v_group, 'in', public.current_user_id(), public.current_user_id())
    returning id into v_egp_tx;
    perform public.post_exchange_journal(v_egp_tx);
    perform public.post_exchange_journal(v_usd_tx);
    -- both legs share one journal; keep only one to stay balanced
    perform public.reverse_journal('exchange', v_usd_tx, 'dedupe');
    perform public.post_exchange_journal(v_usd_tx);
  else
    v_egp_amount := v_amount; v_usd_amount := round(v_amount / v_rate, 2);
    insert into public.transactions(file_id, type, description, amount, currency, exchange_rate,
      amount_usd, amount_egp, treasury_id, tx_date, fx_group, fx_direction, created_by, updated_by)
    values (null, 'exchange', coalesce(p->>'description', 'تحويل عملة'), v_egp_amount, 'EGP', v_rate,
      v_usd_amount, v_egp_amount, v_from.id, v_date, v_group, 'out', public.current_user_id(), public.current_user_id())
    returning id into v_egp_tx;
    insert into public.transactions(file_id, type, description, amount, currency, exchange_rate,
      amount_usd, amount_egp, treasury_id, tx_date, fx_group, fx_direction, created_by, updated_by)
    values (null, 'exchange', coalesce(p->>'description', 'تحويل عملة'), v_usd_amount, 'USD', v_rate,
      v_usd_amount, v_egp_amount, v_to.id, v_date, v_group, 'in', public.current_user_id(), public.current_user_id())
    returning id into v_usd_tx;
    perform public.post_exchange_journal(v_usd_tx);
    perform public.post_exchange_journal(v_egp_tx);
    perform public.reverse_journal('exchange', v_egp_tx, 'dedupe');
    perform public.post_exchange_journal(v_egp_tx);
  end if;

  perform public.audit('transactions', v_group::text, 'exchange', null, p);
  return jsonb_build_object('fx_group', v_group, 'usd_tx', v_usd_tx, 'egp_tx', v_egp_tx,
                            'usd_amount', v_usd_amount, 'egp_amount', v_egp_amount, 'rate', v_rate);
end $$;

-- Reverse a whole FX exchange pair.
create or replace function public.void_exchange(p_group uuid, p_reason text default null)
returns jsonb language plpgsql as $$
declare r record; n int := 0;
begin
  perform public.require_user();
  for r in select id from public.transactions where fx_group = p_group and voided_at is null and is_reversal = false loop
    perform public.void_transaction(r.id, coalesce(p_reason, 'إلغاء تحويل عملة'));
    n := n + 1;
  end loop;
  return jsonb_build_object('voided', n);
end $$;


-- Opening capital: cash introduced into a treasury (equity, not income).
create or replace function public.add_capital(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_cur text := coalesce(nullif(p->>'currency', ''), 'USD');
  v_amount numeric := round(coalesce((p->>'amount')::numeric, 0), 2);
  v_date date := coalesce(nullif(p->>'tx_date', '')::date, current_date);
  v_rate numeric;
  v_pair record;
  v_id uuid;
  v_treasury_code text;
begin
  perform public.require_user();
  if v_amount <= 0 then raise exception 'VALIDATION: المبلغ يجب أن يكون أكبر من صفر'; end if;
  perform public.assert_period_open(v_date);
  perform public.assert_treasury((p->>'treasury_id')::uuid, v_cur);
  v_rate := public.resolve_rate(v_date, nullif(p->>'exchange_rate', '')::numeric);
  select * into v_pair from public.money_pair(v_amount, v_cur, v_rate);

  insert into public.transactions(file_id, type, subtype, description, amount, currency,
    exchange_rate, amount_usd, amount_egp, treasury_id, tx_date, is_paid, is_posted, created_by, updated_by)
  values (null, 'adjustment', 'in', coalesce(nullif(btrim(p->>'description'), ''), 'رأس مال / إيداع نقدي'),
          v_amount, v_cur, v_rate, v_pair.usd, v_pair.egp, (p->>'treasury_id')::uuid, v_date, true, true,
          public.current_user_id(), public.current_user_id())
  returning id into v_id;

  v_treasury_code := case v_cur when 'USD' then '1010' else '1020' end;
  perform public.post_journal(v_date, 'Opening capital', 'capital', v_id, null, jsonb_build_array(
    jsonb_build_object('account', v_treasury_code, 'debit', v_pair.usd, 'credit', 0,
                       'memo', 'رأس مال / إيداع', 'orig_amount', v_amount, 'orig_currency', v_cur),
    jsonb_build_object('account', '3100', 'debit', 0, 'credit', v_pair.usd,
                       'memo', 'رأس مال', 'orig_amount', v_amount, 'orig_currency', v_cur)));
  perform public.audit('transactions', v_id::text, 'capital', null, p);
  return jsonb_build_object('id', v_id, 'amount_usd', v_pair.usd, 'amount_egp', v_pair.egp);
end $$;
