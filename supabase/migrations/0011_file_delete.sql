-- ---------------------------------------------------------------------------
-- 0011 — make file deletion actually work.
--
-- Deleting a file always failed with
--   23503 violates foreign key constraint "journal_entries_file_id_fkey"
-- because the revenue invoice posted by create_file keeps referring to the
-- file. delete_file reversed the journal and then deleted the row, which the
-- remaining entries (original + reversal) would not allow.
--
-- The ledger rows are kept for audit: their file_id is cleared before the file
-- row disappears, but the original file number and name are preserved in the
-- entry memo so nothing about the history is lost.
-- ---------------------------------------------------------------------------

create or replace function public.delete_file(p_id uuid)
returns jsonb language plpgsql as $$
declare
  v_file   record;
  v_count  int;
  v_label  text;
begin
  perform public.require_user();

  select * into v_file from public.files where id = p_id;
  if v_file is null then raise exception 'FILE_NOT_FOUND'; end if;

  -- A file with real cash/cost activity must be archived, never erased.
  select count(*) into v_count from public.transactions where file_id = p_id;
  if v_count > 0 then
    raise exception 'LOCKED: لا يمكن حذف ملف له حركات مالية — أرشفه بدلًا من ذلك';
  end if;

  v_label := coalesce(nullif(btrim(v_file.file_number), ''), '?')
             || coalesce(' — ' || nullif(btrim(v_file.file_name), ''), '');

  -- Invoice entries are keyed by a random source_id (one per delta), so they
  -- must be reversed by file_id — reverse_journal('invoice', id) finds nothing.
  perform public.reverse_invoice_for_file(p_id, 'حذف ملف ' || v_label);

  -- Keep the ledger (it is the audit trail) but release the foreign key.
  update public.journal_entries
     set memo = coalesce(memo, '') || ' [' || v_label || ']'
   where file_id = p_id;
  update public.journal_entries set file_id = null where file_id = p_id;
  update public.journal_lines   set file_id = null where file_id = p_id;

  perform public.audit('files', p_id::text, 'delete',
                       jsonb_build_object('file_number', v_file.file_number,
                                          'file_name', v_file.file_name,
                                          'selling_price', v_file.selling_price,
                                          'selling_currency', v_file.selling_currency),
                       null);
  delete from public.files where id = p_id;
  return jsonb_build_object('deleted', p_id, 'file_number', v_file.file_number);
end $$;

-- Everything a confirmation dialog needs, in one call, so the UI can warn
-- before the destructive step instead of failing after it.
create or replace function public.file_delete_guard(p_id uuid)
returns jsonb language plpgsql stable as $$
declare
  v_file   record;
  v_tx     int;
  v_linked int;
begin
  perform public.require_user();

  select * into v_file from public.files where id = p_id;
  if v_file is null then raise exception 'FILE_NOT_FOUND'; end if;

  select count(*) into v_tx from public.transactions where file_id = p_id;
  select count(*) into v_linked
    from public.transactions
   where file_id = p_id
     and (type in ('income', 'payment', 'expense', 'cost'));

  return jsonb_build_object(
    'can_delete', v_tx = 0,
    'id', p_id,
    'file_number', v_file.file_number,
    'file_name', v_file.file_name,
    'status', v_file.status,
    'transaction_count', v_tx,
    'financial_count', v_linked,
    'reason', case
      when v_tx = 0 then null
      else 'LOCKED: الملف له ' || v_tx || ' حركة مالية — استخدم الأرشفة بدل الحذف'
    end);
end $$;

-- service_role only (the embedded test database has no Supabase roles).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.delete_file(uuid) to service_role';
    execute 'grant execute on function public.file_delete_guard(uuid) to service_role';
  end if;
  execute 'revoke all on function public.delete_file(uuid) from public';
  execute 'revoke all on function public.file_delete_guard(uuid) from public';
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.delete_file(uuid) from anon';
    execute 'revoke all on function public.file_delete_guard(uuid) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.delete_file(uuid) from authenticated';
    execute 'revoke all on function public.file_delete_guard(uuid) from authenticated';
  end if;
end $$;

-- Reverses every still-open invoice entry of a file, matching on file_id
-- (source_id is a random uuid per delta, so it cannot be used for lookup).
create or replace function public.reverse_invoice_for_file(p_file_id uuid, p_memo text)
returns int language plpgsql as $$
declare
  r record;
  n int := 0;
  v_lines jsonb;
begin
  for r in
    select * from public.journal_entries je
     where je.file_id = p_file_id
       and je.source_type = 'invoice'
       and je.is_reversal = false
       and not exists (select 1 from public.journal_entries x where x.reversal_of = je.id)
  loop
    select jsonb_agg(jsonb_build_object(
             'account', account_code,
             'debit', credit,
             'credit', debit,
             'memo', coalesce(nullif(memo, ''), p_memo),
             'file_id', p_file_id))
      into v_lines
      from public.journal_lines where entry_id = r.id;
    perform public.post_journal(r.entry_date, coalesce(p_memo, 'Reverse: ' || coalesce(r.memo, '')),
                                'invoice', r.source_id, p_file_id, v_lines, r.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- api() is redefined only to route the new guard; every other branch is copied
-- verbatim from 0008.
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
