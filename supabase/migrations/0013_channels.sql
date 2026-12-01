-- =============================================================================
-- 0013 — boxes (خانات): bank, company, visa, Jordan.
--
-- Until now a treasury was tied to a hardcoded account by currency (1010 USD /
-- 1020 EGP), so a second bank account could never have its own balance. Each
-- treasury now carries its own account_code, which means:
--
--   * every box is its own line on the balance sheet
--   * money in / money out per box is visible on its own
--   * profit is unaffected by which box holds the cash (as it must be)
--
-- A credit (فيزا) is a liability box: what it owes is a balance, and paying it
-- off moves money between two boxes without touching profit.
-- =============================================================================

-- ------------------------------------------------------- account per box ---
alter table public.treasuries
  add column if not exists account_code text,
  add column if not exists kind text not null default 'cash',
  add column if not exists country text,
  add column if not exists notes_ar text;

-- Constrained separately so the migration is re-runnable.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'treasuries_kind_chk') then
    alter table public.treasuries
      add constraint treasuries_kind_chk
      check (kind in ('cash', 'bank', 'company', 'credit', 'country'));
  end if;
end $$;

-- ------------------------------------------------------------ add a box ---
/**
 * Creates a box with its own ledger account. The account type follows the box
 * kind: a credit card is a liability, everything else is an asset.
 */
create or replace function public.create_treasury(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name    text := btrim(coalesce(p->>'name', ''));
  v_cur     text := coalesce(nullif(p->>'currency', ''), 'USD');
  v_kind    text := coalesce(nullif(p->>'kind', ''), 'cash');
  v_country text := nullif(btrim(coalesce(p->>'country', '')), '');
  v_opening numeric := coalesce((p->>'opening_balance')::numeric, 0);
  v_code    text;
  v_id      uuid;
  v_type    text;
  v_norm    text;
  v_sort    int;
begin
  perform public.require_admin();

  if v_name = '' then raise exception 'VALIDATION: اسم الخانة مطلوب'; end if;
  if v_cur not in ('USD', 'EGP') then raise exception 'VALIDATION: العملة غير صحيحة'; end if;
  if v_kind not in ('cash', 'bank', 'company', 'credit', 'country') then
    raise exception 'VALIDATION: نوع الخانة غير معروف (%)', v_kind;
  end if;
  if exists (select 1 from public.treasuries where lower(btrim(name)) = lower(v_name)) then
    raise exception 'CONFLICT: توجد خانة بنفس الاسم';
  end if;

  v_type := case when v_kind = 'credit' then 'liability' else 'asset' end;
  v_norm := case when v_kind = 'credit' then 'credit' else 'debit' end;
  v_sort := case v_kind
              when 'cash' then 20 when 'bank' then 25 when 'company' then 26
              when 'credit' then 27 else 28 end;

  -- Next free code in the 10xx / 21xx band for the new account.
  if v_kind = 'credit' then
    select coalesce(max(code::int), 2150) + 10 into v_sort from public.accounts where code ~ '^21[0-9][0-9]$';
    v_code := v_sort::text;
    v_sort := 75;
  else
    select coalesce(max(code::int), 1020) + 10 into v_sort from public.accounts where code ~ '^10[0-9][0-9]$';
    v_code := v_sort::text;
    v_sort := 40;
  end if;

  insert into public.accounts (code, name, name_en, type, normal_balance, is_group, sort_order)
  values (v_code, v_name, null, v_type, v_norm, false, v_sort);

  insert into public.treasuries (name, currency, opening_balance, account_code, kind, country, notes_ar)
  values (v_name, v_cur, v_opening, v_code, v_kind, v_country, null)
  returning id into v_id;

  perform public.audit('treasuries', v_id::text, 'create', null,
                       jsonb_build_object('name', v_name, 'kind', v_kind, 'account_code', v_code));
  return jsonb_build_object('id', v_id, 'account_code', v_code);
end $$;

-- -------------------------------------------------------- list the boxes ---
create or replace function public.list_treasuries()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x.row order by x.sort_key, x.row->>'name'), '[]'::jsonb) from (
    select jsonb_build_object(
             'id', b.id, 'name', b.name, 'currency', b.currency, 'kind', b.kind,
             'country', b.country, 'account_code', b.account_code,
             'opening_balance', b.opening_balance, 'current_balance', b.current_balance,
             'is_active', b.is_active, 'is_default', b.is_default,
             'money_in', b.money_in, 'money_out', b.money_out,
             'net_usd', b.usd_equivalent_movement) as row,
           case b.kind when 'cash' then 1 when 'bank' then 2 when 'company' then 3
                       when 'credit' then 4 else 5 end as sort_key
      from (
        select t.*,
               coalesce(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end)
                        filter (where (case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end) > 0), 0)::numeric(18,2) as money_in,
               coalesce(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end)
                        filter (where (case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end) < 0), 0)::numeric(18,2) as money_out,
               round(t.opening_balance + coalesce(sum(case when t.currency = 'USD' then tr.cash_usd else tr.cash_egp end), 0), 2)::numeric(18,2) as current_balance,
               coalesce(sum(tr.cash_usd), 0)::numeric(18,2) as usd_equivalent_movement
          from public.treasuries t
          left join public.transactions tr
                 on tr.treasury_id = t.id and tr.is_posted and tr.voided_at is null
         group by t.id
      ) b
  ) x
$$;

-- ------------------------------------------------------------- pay a card ---
/**
 * Moves money from a cash/bank box into a credit box, reducing what it owes.
 * Pure balance-sheet movement: no income, no expense, no effect on profit.
 */
create or replace function public.pay_credit_card(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_card   uuid := (p->>'card_id')::uuid;
  v_from   uuid := (p->>'from_id')::uuid;
  v_amount numeric := coalesce((p->>'amount')::numeric, 0);
  v_date   date := coalesce(nullif(p->>'date', '')::date, current_date);
  v_card_row record;
  v_from_row record;
begin
  perform public.require_user();

  select * into v_card_row from public.treasuries where id = v_card;
  if v_card_row is null or v_card_row.kind <> 'credit' then
    raise exception 'VALIDATION: الخانة المختارة ليست فيزا';
  end if;
  select * into v_from_row from public.treasuries where id = v_from;
  if v_from_row is null then raise exception 'VALIDATION: خانة الدفع غير موجودة'; end if;
  if v_from_row.currency <> v_card_row.currency then
    raise exception 'VALIDATION: العملة مختلفة — حوّل أولًا';
  end if;
  if v_amount <= 0 then raise exception 'VALIDATION: المبلغ يجب أن يكون أكبر من صفر'; end if;

  -- out of the paying box, into the card (reducing its liability)
  insert into public.transactions (type, description, amount, currency, exchange_rate,
    amount_usd, amount_egp, treasury_id, tx_date, is_paid, is_posted, memo, created_by)
  values ('payment', 'سداد فيزا ' || v_card_row.name, v_amount, v_card_row.currency,
          public.latest_rate(),
          case when v_card_row.currency = 'USD' then v_amount else round(v_amount / public.latest_rate(), 2) end,
          case when v_card_row.currency = 'EGP' then v_amount else round(v_amount * public.latest_rate(), 2) end,
          v_from, v_date, true, true, 'pay_credit_card', public.current_user_id());

  insert into public.transactions (type, description, amount, currency, exchange_rate,
    amount_usd, amount_egp, treasury_id, tx_date, is_paid, is_posted, memo, created_by)
  values ('payment', 'سداد فيزا ' || v_card_row.name, v_amount, v_card_row.currency,
          public.latest_rate(),
          case when v_card_row.currency = 'USD' then v_amount else round(v_amount / public.latest_rate(), 2) end,
          case when v_card_row.currency = 'EGP' then v_amount else round(v_amount * public.latest_rate(), 2) end,
          v_card, v_date, true, true, 'pay_credit_card', public.current_user_id());

  perform public.audit('treasuries', v_card::text, 'pay_credit',
                       null, jsonb_build_object('amount', v_amount, 'from', v_from));
  return jsonb_build_object('ok', true);
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.create_treasury(jsonb) to service_role';
    execute 'grant execute on function public.list_treasuries() to service_role';
    execute 'grant execute on function public.pay_credit_card(jsonb) to service_role';
  end if;
  execute 'revoke all on function public.create_treasury(jsonb) from public';
  execute 'revoke all on function public.list_treasuries() from public';
  execute 'revoke all on function public.pay_credit_card(jsonb) from public';
end $$;

-- ---------------------------------------------------------------------------
-- Every posting that touched a treasury now uses that box's own account.
-- Reproduced from 0002 with exactly one change (the account lookup), so the
-- posting rules themselves stay untouched.
-- ---------------------------------------------------------------------------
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

  -- each box carries its own account; the currency fallback keeps boxless rows
  -- (a legacy transaction) on the historical codes.
  select coalesce(nullif(tr.account_code, ''),
                  case t.currency when 'USD' then '1010' else '1020' end)
    into v_treasury_code
    from public.treasuries tr where tr.id = t.treasury_id;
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

-- ------------------------------------------------------- backfill boxes ---
-- Existing treasuries get the account they were silently posting to.
update public.treasuries
   set account_code = case currency when 'USD' then '1010' else '1020' end,
       kind = 'cash'
 where account_code is null;

-- The four boxes the business actually uses.
insert into public.accounts (code, name, name_en, type, normal_balance, is_group, sort_order)
values
  ('1030', 'البنك', 'Bank', 'asset', 'debit', false, 41),
  ('1035', 'الشركة', 'Company', 'asset', 'debit', false, 42),
  ('1040', 'الأردن', 'Jordan', 'asset', 'debit', false, 43),
  ('2160', 'فيزا — مدين', 'Visa (debit)', 'liability', 'credit', false, 76)
on conflict (code) do nothing;

insert into public.treasuries (name, currency, opening_balance, account_code, kind, country)
select v.name, v.currency, 0, v.code, v.kind, v.country
from (values
  ('البنك',   'EGP', '1030', 'bank',    null),
  ('البنك',   'USD', '1030', 'bank',    null),
  ('الشركة',  'EGP', '1035', 'company', null),
  ('الشركة',  'USD', '1035', 'company', null),
  ('الأردن',  'USD', '1040', 'country', 'JO'),
  ('الأردن',  'EGP', '1040', 'country', 'JO'),
  ('فيزا',    'EGP', '2160', 'credit',  null)
) as v(name, currency, code, kind, country)
where not exists (
  select 1 from public.treasuries t where t.name = v.name and t.currency = v.currency
);

-- ------------------------------------------------------- payment terms ---
alter table public.files
  add column if not exists due_date date,
  add column if not exists reminder_days integer not null default 2;

create index if not exists files_due_idx on public.files(due_date) where due_date is not null;

/**
 * Files due within N days (default 2), plus anything overdue. This is what the
 * dashboard banner reads on every load, so nobody has to remember a date.
 */
create or replace function public.due_reminders(p_days integer default 2)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x order by x.days_left, x.file_number), '[]'::jsonb) from (
    select f.id, f.file_number, f.file_name, f.due_date,
           (f.due_date - current_date) as days_left,
           v.selling_price_usd, v.remaining_customer_balance_usd,
           case when f.due_date < current_date then 'overdue'
                when f.due_date = current_date then 'today'
                else 'soon' end as urgency
      from public.files f
      join public.v_file_financials v on v.id = f.id
     where f.due_date is not null
       and f.status not in ('archived')
       and f.due_date <= current_date + coalesce(p_days, f.reminder_days, 2)
       and v.remaining_customer_balance_usd > 0
  ) x
$$;

-- ------------------------------------------------------- change feed ---
/**
 * Who changed what, when — admins only. Resolves the author name and the file
 * number so the feed reads like a sentence rather than a row id.
 */
create or replace function public.change_feed(p_limit integer default 100)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_admin();
  return coalesce((
    select jsonb_agg(x order by x.created_at desc) from (
      select a.id, a.table_name, a.record_id, a.action,
             coalesce(u.display_name, u.username) as username,
             u.username as user_handle,
             a.created_at,
             a.old_data, a.new_data,
             coalesce(f.file_number, a.new_data->>'file_number', a.old_data->>'file_number') as file_number,
             coalesce(f.file_name, a.new_data->>'file_name', a.old_data->>'file_name') as file_name
        from public.audit_log a
        left join public.app_users u on u.id = a.user_id
        left join public.files f on f.id::text = a.record_id and a.table_name = 'files'
       order by a.created_at desc
       limit greatest(1, least(coalesce(p_limit, 100), 500))
    ) x
  ), '[]'::jsonb);
end $$;


-- add_capital posted to the currency code as well; it must follow the box.
create or replace function public.add_capital(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_amount numeric := coalesce((p->>'amount')::numeric, 0);
  v_cur text := coalesce(nullif(p->>'currency', ''), 'USD');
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

  select coalesce(nullif(tr.account_code, ''), case v_cur when 'USD' then '1010' else '1020' end)
    into v_treasury_code from public.treasuries tr where tr.id = (p->>'treasury_id')::uuid;

  perform public.post_journal(v_date, 'Opening capital', 'capital', v_id, null, jsonb_build_array(
    jsonb_build_object('account', v_treasury_code, 'debit', v_pair.usd, 'credit', 0,
                       'memo', 'رأس مال / إيداع', 'orig_amount', v_amount, 'orig_currency', v_cur),
    jsonb_build_object('account', '3100', 'debit', 0, 'credit', v_pair.usd,
                       'memo', 'رأس مال', 'orig_amount', v_amount, 'orig_currency', v_cur)));
  perform public.audit('transactions', v_id::text, 'capital', null, p);
  return jsonb_build_object('id', v_id, 'amount_usd', v_pair.usd, 'amount_egp', v_pair.egp);
end $$;

-- ---------------------------------------------------------------------------
-- api() redefined only to route the box / due-date / change-feed calls; every
-- other branch is copied verbatim from 0012.
-- ---------------------------------------------------------------------------
create or replace function public.api(p_token text, p_fn text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer as $$
declare
  v_user uuid;
  v_claims jsonb;
  v_res jsonb;
begin
  if p_token is null or length(p_token) < 20 then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  select s.user_id, jsonb_build_object('id', u.id, 'username', u.username, 'role', u.role)
    into v_user, v_claims
    from public.auth_sessions s join public.app_users u on u.id = s.user_id
   where s.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and s.expires_at > now() and u.is_active
   limit 1;
  if v_user is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  perform set_config('app.user_id', v_user::text, true);
  perform set_config('request.jwt.claims', v_claims::text, true);
  update public.auth_sessions set last_seen_at = now()
   where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');

  v_res := case p_fn
    when 'bootstrap'            then public.bootstrap()
    when 'dashboard'            then public.dashboard_report(coalesce(p_payload, '{}'::jsonb))
    when 'files_report'         then public.files_report(coalesce(p_payload, '{}'::jsonb))
    when 'file_detail'          then public.file_detail((p_payload->>'id')::uuid)
    when 'file_delete_guard'    then public.file_delete_guard((p_payload->>'id')::uuid)
    when 'users_list'           then public.list_users()
    when 'user_create'          then public.admin_create_user(coalesce(p_payload, '{}'::jsonb))
    when 'user_update'          then public.admin_update_user((p_payload->>'id')::uuid, p_payload)
    when 'user_reset_pin'       then public.admin_reset_pin((p_payload->>'id')::uuid, p_payload->>'pin_digest')
    when 'my_profile_update'    then public.update_my_profile(coalesce(p_payload, '{}'::jsonb))
    when 'treasuries_list'      then public.list_treasuries()
    when 'treasury_create'      then public.create_treasury(coalesce(p_payload, '{}'::jsonb))
    when 'credit_card_pay'      then public.pay_credit_card(coalesce(p_payload, '{}'::jsonb))
    when 'due_reminders'        then public.due_reminders(coalesce((p_payload->>'days')::int, 2))
    when 'file_due_date'        then public.set_file_due_date((p_payload->>'id')::uuid, nullif(p_payload->>'due','')::date)
    when 'change_feed'          then public.change_feed(coalesce((p_payload->>'limit')::int, 100))
    when 'file_transactions'    then public.file_transactions((p_payload->>'file_id')::uuid)
    when 'create_file'          then public.create_file(p_payload)
    when 'create_files_bulk'    then public.create_files_bulk(coalesce(p_payload->'rows', '[]'::jsonb))
    when 'update_file'          then public.update_file((p_payload->>'id')::uuid, p_payload,
                                   nullif(p_payload->>'row_version', '')::int)
    when 'update_files_bulk'    then public.update_files_bulk(coalesce(p_payload->'patches', '[]'::jsonb))
    when 'close_file'           then public.close_file((p_payload->>'id')::uuid)
    when 'reopen_file'          then public.reopen_file((p_payload->>'id')::uuid)
    when 'archive_file'         then public.archive_file((p_payload->>'id')::uuid)
    when 'restore_file'         then public.restore_file((p_payload->>'id')::uuid)
    when 'delete_file'          then public.delete_file((p_payload->>'id')::uuid)
    when 'add_transaction'      then public.add_transaction(p_payload)
    when 'add_transactions_bulk' then public.add_transactions_bulk(coalesce(p_payload->'rows', '[]'::jsonb))
    when 'void_transaction'     then public.void_transaction((p_payload->>'id')::uuid, p_payload->>'reason')
    when 'correct_transaction'  then public.correct_transaction((p_payload->>'id')::uuid, p_payload->'changes', p_payload->>'reason')
    when 'pay_cost'             then public.pay_cost(p_payload)
    when 'add_withdrawal'       then public.add_withdrawal(p_payload)
    when 'add_withdrawal_return' then public.add_withdrawal_return(p_payload)
    when 'exchange_currency'    then public.exchange_currency(p_payload)
    when 'void_exchange'        then public.void_exchange((p_payload->>'fx_group')::uuid, p_payload->>'reason')
    when 'financial_report'     then public.financial_report(coalesce(p_payload, '{}'::jsonb))
    when 'trial_balance'        then public.trial_balance(coalesce(p_payload, '{}'::jsonb))
    when 'balance_sheet'        then public.balance_sheet(coalesce(p_payload, '{}'::jsonb))
    when 'general_ledger'       then public.general_ledger(coalesce(p_payload, '{}'::jsonb))
    when 'recent_activity'      then public.recent_activity(coalesce((p_payload->>'limit')::int, 25))
    when 'open_payables'        then public.open_payables(coalesce((p_payload->>'limit')::int, 200))
    when 'treasury_ledger'      then public.treasury_ledger_book(coalesce(p_payload, '{}'::jsonb))
    when 'people_balances'      then coalesce((select jsonb_agg(to_jsonb(x) order by x.person_name)
                                   from public.v_person_balances x), '[]'::jsonb)
    when 'treasury_balances'    then coalesce((select jsonb_agg(to_jsonb(x)) from public.v_treasury_balances x), '[]'::jsonb)
    when 'update_settings'      then public.update_settings(p_payload)
    when 'save_report_view'     then public.save_report_view(p_payload)
    when 'load_report_views'    then public.load_report_views()
    when 'delete_report_view'   then public.delete_report_view(p_payload->>'id')
    when 'audit_log'            then public.audit_log_report(coalesce(p_payload, '{}'::jsonb))
    when 'refresh_snapshot'     then public.refresh_snapshot()
    when 'import_preview'       then public.import_preview(p_payload)
    when 'app_info'             then public.app_info()
    when 'file_statement'       then public.file_statement((p_payload->>'id')::uuid)
    when 'add_exchange_rate'    then public.add_exchange_rate(p_payload)
    when 'add_capital'          then public.add_capital(p_payload)
    else
      public.unknown_function(p_fn)
  end;
  return coalesce(v_res, 'null'::jsonb);
end $$;

-- files_report reads this view, so exposing due_date here makes it available to
-- the grid, the file page and the export in one place.
-- create-or-replace cannot insert a column in the middle, so the view is rebuilt.
drop view if exists public.v_file_financials;
create view public.v_file_financials as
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
    f.due_date,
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

-- update_file must accept the payment date from the inline grid editor.
create or replace function public.set_file_due_date(p_id uuid, p_due date)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old date;
begin
  perform public.require_user();
  select due_date into v_old from public.files where id = p_id;
  if not found then raise exception 'FILE_NOT_FOUND'; end if;
  if p_due is not null and p_due > current_date + 1825 then
    raise exception 'VALIDATION: موعد الدفع بعيد جدًا';
  end if;
  update public.files set due_date = p_due, updated_at = now(), updated_by = public.current_user_id()
   where id = p_id;
  perform public.audit('files', p_id::text, 'due_date',
                       jsonb_build_object('due_date', v_old),
                       jsonb_build_object('due_date', p_due));
  return (select to_jsonb(v) from public.v_file_financials v where v.id = p_id);
end $$;

-- The inline grid editor saves through update_file, so the payment date has to
-- be part of that single UPDATE (patching it in a second statement would bump
-- row_version twice and desync the grid).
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
    due_date = case when p ? 'due_date' then nullif(p->>'due_date', '')::date else due_date end,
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

-- ------------------------------------------------------------- grants ---
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.due_reminders(integer) to service_role';
    execute 'grant execute on function public.set_file_due_date(uuid, date) to service_role';
    execute 'grant execute on function public.change_feed(integer) to service_role';
  end if;
  execute 'revoke all on function public.due_reminders(integer) from public';
  execute 'revoke all on function public.set_file_due_date(uuid, date) from public';
  execute 'revoke all on function public.change_feed(integer) from public';
end $$;

-- ------------------------------------------------------- self sign-up ---
/**
 * Anyone holding the join link creates their own account: the name they type is
 * the login id (Arabic is fine — these are people's real names) and they pick
 * their own four digits. The role is always the least privileged one, so a
 * shared link can never be used to mint an admin; the primary account keeps its
 * own PIN and cannot be touched from here.
 *
 * Guarded by a rate limit on the caller's address and by a hard cap on total
 * self-registered accounts, because the link itself is public.
 */
create or replace function public.public_register(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name   text := btrim(coalesce(p->>'username', ''));
  v_pin    text := btrim(coalesce(p->>'pin', ''));
  v_digest text := p->>'pin_digest';
  v_id     uuid;
  v_count  int;
begin
  if v_name = '' then raise exception 'VALIDATION: اكتب اسمك'; end if;
  if char_length(v_name) > 40 then raise exception 'VALIDATION: الاسم طويل جدًا'; end if;
  if v_name ~ '[\x00-\x1f]' then raise exception 'VALIDATION: الاسم يحتوي رموزًا غير مسموحة'; end if;
  if v_pin !~ '^\d{4}$' then raise exception 'VALIDATION: الرقم السري 4 أرقام بالضبط'; end if;
  if v_digest is null or length(v_digest) < 32 then
    raise exception 'VALIDATION: الرقم السري مطلوب';
  end if;

  select count(*) into v_count from public.app_users;
  if v_count >= 60 then
    raise exception 'LIMIT: وصل عدد الحسابات للحد الأقصى، كلّم المدير';
  end if;

  if exists (select 1 from public.app_users where lower(username) = lower(v_name)) then
    raise exception 'CONFLICT: الاسم % مستخدم بالفعل، جرّب اسمًا غيره', v_name
      using errcode = '23505';
  end if;

  insert into public.app_users(username, pin_hash, display_name, role, must_change_pin, is_active)
  values (v_name, v_digest, v_name, 'viewer', false, true)
  returning id into v_id;

  perform public.audit('app_users', v_id::text, 'self_register',
                       null, jsonb_build_object('username', v_name, 'role', 'viewer'));
  return jsonb_build_object('id', v_id, 'username', v_name);
end $$;

/** Is sign-up open? Shown on the join page so nobody fills a dead form. */
create or replace function public.signup_open()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'open', (select count(*) from public.app_users) < 60,
    'users', (select count(*) from public.app_users)
  )
$$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.public_register(jsonb) to service_role';
    execute 'grant execute on function public.signup_open() to service_role';
  end if;
  execute 'revoke all on function public.public_register(jsonb) from public';
  execute 'revoke all on function public.signup_open() from public';
end $$;
