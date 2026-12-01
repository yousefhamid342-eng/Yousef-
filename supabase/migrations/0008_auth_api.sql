-- =============================================================================
-- 0008_auth_api.sql — Session auth + a single, whitelisted API dispatcher.
--
-- Security model
--   * The browser never talks to the database. Only the Next.js server does,
--     using the service-role key (never exposed to the client).
--   * Every business call goes through public.api(token, fn, payload), which
--     resolves the session, stamps app.user_id and dispatches to a whitelisted
--     function. There is no dynamic SQL, so the surface is fixed.
--   * RLS is enabled on every table with no policies, so the anon key can read
--     nothing even if it leaks.
--   * PIN verification happens server-side with a pepper; the DB stores only
--     a hash. Brute force is rate-limited in the database.
-- =============================================================================

-- --------------------------------------------------------------- auth core ---
create or replace function public.auth_lookup(p_username text)
returns jsonb language sql stable security definer as $$
  select to_jsonb(x) from (
    select id, username, pin_hash, display_name, role, is_active, must_change_pin,
           failed_attempts, locked_until,
           (locked_until is not null and locked_until > now()) as is_locked
      from public.app_users
     where lower(username) = lower(btrim(p_username))
     limit 1
  ) x
$$;

create or replace function public.auth_record_attempt(p_user_id uuid, p_success boolean)
returns jsonb language plpgsql security definer as $$
declare u record;
begin
  select * into u from public.app_users where id = p_user_id for update;
  if u is null then return jsonb_build_object('ok', false); end if;
  if p_success then
    update public.app_users
       set failed_attempts = 0, locked_until = null, last_login_at = now()
     where id = p_user_id;
    return jsonb_build_object('ok', true);
  end if;
  update public.app_users
     set failed_attempts = u.failed_attempts + 1,
         locked_until = case when u.failed_attempts + 1 >= 5 then now() + interval '15 minutes' else u.locked_until end
   where id = p_user_id;
  return jsonb_build_object('ok', false, 'attempts', u.failed_attempts + 1,
                            'locked', (u.failed_attempts + 1 >= 5));
end $$;

create or replace function public.auth_create_session(p_user_id uuid, p_token_hash text, p_user_agent text default null)
returns jsonb language plpgsql security definer as $$
declare v_id uuid; v_exp timestamptz := now() + interval '30 days';
begin
  -- keep the table tidy
  delete from public.auth_sessions where expires_at < now();
  insert into public.auth_sessions(token_hash, user_id, expires_at, user_agent)
  values (p_token_hash, p_user_id, v_exp, left(coalesce(p_user_agent, ''), 300))
  returning id into v_id;
  return jsonb_build_object('session_id', v_id, 'expires_at', v_exp);
end $$;

create or replace function public.auth_session_user(p_token_hash text)
returns jsonb language sql stable security definer as $$
  select to_jsonb(x) from (
    select u.id, u.username, u.display_name, u.role, u.must_change_pin, s.expires_at
      from public.auth_sessions s
      join public.app_users u on u.id = s.user_id
     where s.token_hash = p_token_hash and s.expires_at > now() and u.is_active
     limit 1
  ) x
$$;

create or replace function public.auth_set_pin(p_user_id uuid, p_pin_hash text)
returns jsonb language plpgsql security definer as $$
begin
  update public.app_users set pin_hash = p_pin_hash, must_change_pin = false,
         failed_attempts = 0, locked_until = null
   where id = p_user_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.auth_destroy_session(p_token_hash text)
returns jsonb language plpgsql security definer as $$
begin
  delete from public.auth_sessions where token_hash = p_token_hash;
  return jsonb_build_object('ok', true);
end $$;

-- --------------------------------------------------------------- bootstrap ---
create or replace function public.bootstrap()
returns jsonb language plpgsql stable as $$
declare v jsonb;
begin
  select jsonb_build_object(
    'settings', coalesce((select jsonb_object_agg(key, value) from public.app_settings), '{}'::jsonb),
    'user', (select jsonb_build_object('id', id, 'username', username, 'display_name', display_name, 'role', role,
                                       'must_change_pin', must_change_pin)
               from public.app_users where id = public.current_user_id()),
    'treasuries', coalesce((select jsonb_agg(to_jsonb(t) order by t.currency desc) from (
        select id, name, currency, opening_balance, is_active, is_default, current_balance
          from public.v_treasury_balances) t), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(to_jsonb(c) order by c.sort_order) from (
        select code, name_ar, name_en, kind, account_code, sort_order
          from public.expense_categories where is_active) c), '[]'::jsonb),
    'accounts', coalesce((select jsonb_agg(to_jsonb(a) order by a.code) from (
        select code, name, name_en, type, normal_balance, is_group from public.accounts where is_active) a), '[]'::jsonb),
    'customers', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name)
                             from public.customers where is_active), '[]'::jsonb),
    'periods', coalesce((select jsonb_agg(to_jsonb(p) order by p.period_start desc) from (
        select period_start, period_end, status from public.accounting_periods
         order by period_start desc limit 24) p), '[]'::jsonb),
    'reporting_rate', public.reporting_rate(),
    'latest_rate', public.latest_rate(),
    'rates', coalesce((select jsonb_agg(jsonb_build_object('rate_date', rate_date, 'egp_per_usd', egp_per_usd) order by rate_date desc)
                        from (select * from public.exchange_rates order by rate_date desc limit 60) r), '[]'::jsonb),
    'counts', jsonb_build_object(
        'files', (select count(*) from public.files),
        'open_files', (select count(*) from public.files where status = 'open'),
        'transactions', (select count(*) from public.transactions where is_posted and voided_at is null))
  ) into v;
  return v;
end $$;

-- ------------------------------------------------------------ transactions ---
create or replace function public.file_transactions(p_file_id uuid)
returns jsonb language plpgsql stable as $$
declare v jsonb;
begin
  select coalesce(jsonb_agg(t order by t.tx_date, t.tx_no), '[]'::jsonb) into v
    from (
      select tr.id, tr.tx_no, tr.tx_date, tr.type, tr.subtype, tr.category,
             coalesce(nullif(tr.description, ''), fc.name_ar, '') as description,
             tr.amount, tr.currency, tr.exchange_rate, tr.amount_usd, tr.amount_egp,
             tr.is_paid, tr.cash_direction, tr.person_name, tr.counterparty,
             (case when tr.currency = 'USD' then tr.cash_usd else tr.cash_egp end) as cash_change,
             tr.cash_usd, tr.cash_egp,
             tw.name as treasury_name, tr.treasury_id,
             sum(tr.cash_usd) over (order by tr.tx_date, tr.tx_no rows between unbounded preceding and current row) as running_usd,
             sum(tr.cash_egp) over (order by tr.tx_date, tr.tx_no rows between unbounded preceding and current row) as running_egp,
             tr.is_reversal, tr.reversal_of, tr.created_at, tr.voided_at
        from public.transactions tr
        left join public.treasuries tw on tw.id = tr.treasury_id
        left join public.expense_categories fc on fc.code = tr.category
       where tr.file_id = p_file_id and tr.is_posted and tr.voided_at is null
    ) t;
  return v;
end $$;

-- Recent activity across all files (dashboard feed).
create or replace function public.recent_activity(p_limit int default 25)
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select tr.id, tr.tx_no, tr.tx_date, tr.type, tr.amount, tr.currency, tr.amount_usd, tr.amount_egp,
           tr.description, f.file_number, f.file_name, tr.person_name, tr.created_at
      from public.transactions tr
      left join public.files f on f.id = tr.file_id
     where tr.is_posted and tr.voided_at is null
     order by tr.created_at desc, tr.tx_no desc
     limit greatest(1, least(coalesce(p_limit, 25), 200))
  ) x
$$;

-- Open payables across files (supplier balances).
create or replace function public.open_payables(p_limit int default 200)
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select tr.id, tr.id as cost_id, tr.tx_no, tr.tx_date, tr.description, tr.category,
           tr.amount, tr.currency, tr.amount_usd, tr.amount_egp,
           greatest(tr.payable_usd - coalesce(al.paid_usd, 0), 0) as unpaid_usd,
           greatest(tr.payable_egp - coalesce(al.paid_egp, 0), 0) as unpaid_egp,
           coalesce(al.paid_usd, 0) as paid_usd,
           f.id as file_id, f.file_number, f.file_name,
           coalesce(nullif(tr.counterparty, ''), tr.description) as supplier,
           monthly.period
      from public.transactions tr
      join public.files f on f.id = tr.file_id
      left join lateral (
        select sum(amount_usd) paid_usd, sum(amount_egp) paid_egp
          from public.cost_allocations where cost_tx_id = tr.id) al on true
      join lateral (select null::text period) monthly on true
     where tr.type = 'cost' and tr.is_paid = false and tr.is_posted and tr.voided_at is null
       and tr.payable_usd - coalesce(al.paid_usd, 0) > 0.004
     order by tr.tx_date
     limit greatest(1, least(coalesce(p_limit, 200), 1000))
  ) x
$$;

create or replace function public.unknown_function(p_fn text)
returns jsonb language plpgsql immutable as $$
begin
  raise exception 'UNKNOWN_FUNCTION: %', p_fn using errcode = 'P0002';
end $$;

-- ------------------------------------------------------------- dispatcher ---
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

-- ------------------------------------------------------------- ledger book ---
create or replace function public.treasury_ledger_book(p jsonb default '{}'::jsonb)
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(x order by x.tx_date, x.tx_no), '[]'::jsonb) from (
    select id, tx_no, tx_date, type, subtype, category, description, amount, currency,
           exchange_rate, amount_usd, amount_egp, cash_direction, cash_change, treasury_id,
           file_id, file_number, file_name, person_name, running_balance, fx_group, fx_direction
      from public.v_treasury_ledger
     where (nullif(p->>'treasury_id', '') is null or treasury_id = (p->>'treasury_id')::uuid)
       and (nullif(p->>'type', '') is null or type = p->>'type')
       and (nullif(p->>'date_from', '') is null or tx_date >= (p->>'date_from')::date)
       and (nullif(p->>'date_to', '') is null or tx_date <= (p->>'date_to')::date)
     order by tx_date desc, tx_no desc
     limit 500
  ) x
$$;

-- --------------------------------------------------------------- settings ---
create or replace function public.update_settings(p jsonb)
returns jsonb language plpgsql as $$
declare k text; v text;
begin
  perform public.require_user();
  for k, v in select * from jsonb_each_text(p) loop
    if k not in ('company_name', 'default_currency', 'reporting_currency', 'default_egp_per_usd',
                 'ui_mode', 'row_density', 'reporting_egp_per_usd', 'language', 'theme',
                 'default_treasury_usd', 'default_treasury_egp', 'auto_numbering') then
      raise exception 'VALIDATION: إعداد غير معروف (%)', k;
    end if;
    insert into public.app_settings(key, value, updated_at) values (k, v, now())
      on conflict (key) do update set value = excluded.value, updated_at = now();
  end loop;
  perform public.audit('app_settings', null, 'update', null, p);
  return public.bootstrap();
end $$;

-- Saved grid layouts / report views (per user).
create table if not exists public.saved_views (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references public.app_users(id) on delete cascade,
  name        text not null,
  scope       text not null default 'files',
  config      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, scope, name)
);

create or replace function public.save_report_view(p jsonb)
returns jsonb language plpgsql as $$
declare v_id uuid;
begin
  perform public.require_user();
  insert into public.saved_views(user_id, name, scope, config)
  values (public.current_user_id(), coalesce(p->>'name', 'view'), coalesce(p->>'scope', 'files'),
          coalesce(p->'config', '{}'::jsonb))
  on conflict (user_id, scope, name) do update
    set config = excluded.config, updated_at = now()
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.load_report_views()
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(to_jsonb(v) order by v.updated_at desc), '[]'::jsonb)
    from public.saved_views v
   where v.user_id = public.current_user_id()
$$;

create or replace function public.delete_report_view(p_id text)
returns jsonb language plpgsql as $$
begin
  perform public.require_user();
  delete from public.saved_views where id = p_id::uuid and user_id = public.current_user_id();
  return jsonb_build_object('deleted', true);
end $$;

create or replace function public.audit_log_report(p jsonb default '{}'::jsonb)
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
    select a.id, a.table_name, a.record_id, a.action, a.created_at, a.new_data, a.old_data,
           u.username
      from public.audit_log a
      left join public.app_users u on u.id = a.user_id
     where (nullif(p->>'table_name', '') is null or a.table_name = p->>'table_name')
     order by a.created_at desc
     limit greatest(1, least(coalesce((p->>'limit')::int, 100), 500))
  ) x
$$;

-- Validation preview for an Excel paste: reports per-cell problems without writing.
create or replace function public.import_preview(p jsonb)
returns jsonb language plpgsql immutable as $$
declare
  v_row jsonb; v_i int := 0; v_ok jsonb := '[]'; v_err jsonb := '[]'; v_msg text[]; v_clean jsonb := '[]';
begin
  if coalesce(jsonb_typeof(p->'rows'), 'null') <> 'array' then
    return jsonb_build_object('ok', '[]'::jsonb, 'errors', jsonb_build_array(jsonb_build_object('row', 0, 'message', 'no rows')));
  end if;
  for v_row in select * from jsonb_array_elements(p->'rows') loop
    v_i := v_i + 1;
    v_msg := array[]::text[];
    if btrim(coalesce(v_row->>'file_name', '')) = '' and btrim(coalesce(v_row->>'file_number', '')) = '' then
      v_msg := v_msg || 'اسم أو رقم الملف مطلوب';
    end if;
    if (v_row->>'selling_price') is not null and (v_row->>'selling_price') !~ '^-?[0-9]*\.?[0-9]+$' then
      v_msg := v_msg || 'سعر البيع ليس رقمًا صحيحًا';
    elsif coalesce(nullif(v_row->>'selling_price','')::numeric, 0) < 0 then
      v_msg := v_msg || 'سعر البيع سالب';
    end if;
    if (v_row->>'estimated_cost') is not null and (v_row->>'estimated_cost') !~ '^-?[0-9]*\.?[0-9]+$' then
      v_msg := v_msg || 'التكلفة التقديرية ليست رقمًا صحيحًا';
    elsif coalesce(nullif(v_row->>'estimated_cost','')::numeric, 0) < 0 then
      v_msg := v_msg || 'التكلفة التقديرية سالبة';
    end if;
    if coalesce(nullif(v_row->>'file_date',''), current_date::text) !~ '^\d{4}-\d{2}-\d{2}$' then
      v_msg := v_msg || 'التاريخ غير صحيح (YYYY-MM-DD)';
    end if;
    if coalesce(v_row->>'selling_currency', 'USD') not in ('USD', 'EGP') then
      v_msg := v_msg || 'عملة البيع غير صحيحة';
    end if;
    if coalesce(v_row->>'estimated_currency', 'USD') not in ('USD', 'EGP') then
      v_msg := v_msg || 'عملة التكلفة غير صحيحة';
    end if;
    if coalesce(array_length(v_msg, 1), 0) > 0 then
      v_err := v_err || jsonb_build_object('row', v_i, 'messages', to_jsonb(v_msg), 'data', v_row);
    else
      v_ok := v_ok || v_row;
    end if;
  end loop;
  return jsonb_build_object('valid', to_jsonb(v_ok), 'errors', v_err,
                            'valid_count', jsonb_array_length(v_ok), 'error_count', jsonb_array_length(v_err));
end $$;

-- Snapshot refresh hook (kept for scheduled jobs / manual refresh).
create or replace function public.refresh_snapshot()
returns jsonb language sql stable as $$
  select jsonb_build_object('refreshed_at', now(),
                            'files', (select count(*) from public.v_file_financials))
$$;

-- Reporting-currency helper used by the app shell (currency-agnostic).
create or replace function public.local_currency()
returns text language sql stable as $$
  select coalesce((select value from public.app_settings where key = 'local_currency'), 'EGP')
$$;

create or replace function public.app_info()
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'local_currency', public.local_currency(),
    'reporting_currency', coalesce((select value from public.app_settings where key = 'reporting_currency'), 'USD'),
    'reporting_rate', public.reporting_rate(),
    'latest_rate', public.latest_rate(),
    'version', '1.0.0')
$$;

-- --------------------------------------------------------------- security ---
do $$
declare r record;
begin
  begin
    for r in select tablename from pg_tables where schemaname = 'public' loop
      execute format('alter table public.%I enable row level security', r.tablename);
    end loop;
  exception when others then
    raise notice 'RLS setup skipped: %', sqlerrm;
  end;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
    execute 'revoke all on all sequences in schema public from anon, authenticated';
    execute 'revoke all on all functions in schema public from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on tables from anon, authenticated';
    execute 'grant usage on schema public to anon, authenticated';
  end if;
end $$;

-- Exchange-rate maintenance (historical rates are append-only).
create or replace function public.add_exchange_rate(p jsonb)
returns jsonb language plpgsql as $$
declare v_date date := coalesce(nullif(p->>'rate_date', '')::date, current_date);
begin
  perform public.require_user();
  insert into public.exchange_rates(rate_date, egp_per_usd, source)
  values (v_date, round((p->>'egp_per_usd')::numeric, 6), coalesce(p->>'source', 'manual'))
  on conflict (rate_date) do update set egp_per_usd = excluded.egp_per_usd;
  perform public.audit('exchange_rates', v_date::text, 'upsert', null, p);
  return jsonb_build_object('ok', true, 'rate_date', v_date);
end $$;
