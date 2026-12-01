-- =============================================================================
-- 0012 — user management.
--
-- Until now there was exactly one way to create an account: the first-run
-- setup screen. This adds a proper admin surface:
--
--   * list users (never exposing the digest)
--   * create a user with a role and a PIN
--   * change a user's role / display name / active state
--   * reset a user's PIN (forces a change on next login)
--   * deactivate instead of deleting, so the audit trail keeps its author
--
-- Every write requires an active admin. The first account is protected: it can
-- never be deactivated or demoted by a later admin, so the system cannot lock
-- itself out.
-- =============================================================================

-- ---------------------------------------------------------------- helpers ---

/** The session user, but only when they are an active admin. */
create or replace function public.require_admin()
returns uuid language plpgsql stable as $$
declare
  v uuid := public.require_user();
  v_role text;
  v_active boolean;
begin
  select role, is_active into v_role, v_active from public.app_users where id = v;
  if v_role is distinct from 'admin' or v_active is not true then
    raise exception 'FORBIDDEN: هذه العملية متاحة لمدير النظام فقط' using errcode = '42501';
  end if;
  return v;
end $$;

/** The oldest active account — the owner. It cannot be removed or demoted. */
create or replace function public.owner_user_id()
returns uuid language sql stable as $$
  select id from public.app_users where is_active order by created_at, id limit 1
$$;

-- ------------------------------------------------------------------ read ---

create or replace function public.list_users()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_owner uuid;
begin
  perform public.require_admin();
  v_owner := public.owner_user_id();
  return coalesce((
    select jsonb_agg(x.row order by x.sort_key)
      from (
        select jsonb_build_object(
                 'id', u.id,
                 'username', u.username,
                 'display_name', u.display_name,
                 'role', u.role,
                 'is_active', u.is_active,
                 'must_change_pin', u.must_change_pin,
                 'is_owner', u.id = v_owner,
                 'is_me', u.id = public.current_user_id(),
                 'last_login_at', u.last_login_at,
                 'created_at', u.created_at,
                 'is_locked', u.locked_until is not null and u.locked_until > now()
               ) as row,
               (u.id <> v_owner)::int as sort_key
          from public.app_users u
      ) x
  ), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------- create ---

/**
 * Creates an account. p carries username, pin_digest, display_name, role and
 * must_change_pin. The digest is computed in the app (the pepper never reaches
 * the database), exactly like the setup screen.
 *
 * Returns { id } or raises USERNAME_TAKEN.
 */
create or replace function public.admin_create_user(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text := lower(btrim(coalesce(p->>'username', '')));
  v_digest text := p->>'pin_digest';
  v_role text := coalesce(nullif(p->>'role', ''), 'accountant');
  v_id uuid;
begin
  perform public.require_admin();

  if v_name !~ '^[a-z0-9._-]{3,32}$' then
    raise exception 'VALIDATION: اسم المستخدم يجب أن يكون 3–32 حرفًا (a-z, 0-9, . _ -)';
  end if;
  if v_digest is null or length(v_digest) < 32 then
    raise exception 'VALIDATION: الرقم السري مطلوب';
  end if;
  if v_role not in ('admin', 'accountant', 'viewer') then
    raise exception 'VALIDATION: صلاحية غير معروفة (%)', v_role;
  end if;
  if exists (select 1 from public.app_users where username = v_name) then
    raise exception 'CONFLICT: اسم المستخدم % مستخدم بالفعل', v_name using errcode = '23505';
  end if;

  insert into public.app_users(username, pin_hash, display_name, role, must_change_pin, is_active)
  values (v_name, v_digest,
          nullif(btrim(coalesce(p->>'display_name', '')), ''),
          v_role,
          coalesce((p->>'must_change_pin')::boolean, true),
          true)
  returning id into v_id;

  perform public.audit('app_users', v_id::text, 'create',
                       null,
                       jsonb_build_object('username', v_name, 'role', v_role));
  return jsonb_build_object('id', v_id, 'username', v_name);
end $$;

-- ---------------------------------------------------------------- update ---

/**
 * Updates display name, role and active state. Guard rails:
 *   * nobody can deactivate themselves
 *   * the owner cannot be deactivated or demoted
 *   * the last active admin cannot be demoted or deactivated
 */
create or replace function public.admin_update_user(p_id uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_me      uuid := public.require_admin();
  v_owner   uuid := public.owner_user_id();
  v_user    record;
  v_role    text := nullif(p->>'role', '');
  v_display text;
  v_active  boolean := case when p ? 'is_active' then (p->>'is_active')::boolean else null end;
  v_admins  int;
begin
  select * into v_user from public.app_users where id = p_id;
  if v_user is null then raise exception 'NOT_FOUND: المستخدم غير موجود'; end if;

  if v_role is not null and v_role not in ('admin', 'accountant', 'viewer') then
    raise exception 'VALIDATION: صلاحية غير معروفة (%)', v_role;
  end if;

  if p_id = v_me and v_active = false then
    raise exception 'VALIDATION: لا يمكنك تعطيل حسابك الحالي';
  end if;
  if p_id = v_owner and (v_active = false or (v_role is not null and v_role <> 'admin')) then
    raise exception 'LOCKED: الحساب الرئيسي لا يمكن تعطيله أو تخفيض صلاحيته';
  end if;
  if v_user.role = 'admin' and v_user.is_active
     and (v_active = false or (v_role is not null and v_role <> 'admin')) then
    select count(*) into v_admins from public.app_users
     where role = 'admin' and is_active and id <> p_id;
    if v_admins = 0 then
      raise exception 'LOCKED: يجب أن يبقى مدير نظام نشط واحد على الأقل';
    end if;
  end if;

  -- A missing display_name key leaves it untouched; an empty string clears it.
  v_display := case
    when p ? 'display_name' then nullif(btrim(coalesce(p->>'display_name', '')), '')
    else v_user.display_name
  end;

  update public.app_users
     set display_name = v_display,
         role         = coalesce(v_role, role),
         is_active    = coalesce(v_active, is_active)
   where id = p_id;

  perform public.audit('app_users', p_id::text, 'update',
                       jsonb_build_object('role', v_user.role, 'is_active', v_user.is_active),
                       jsonb_build_object('role', coalesce(v_role, v_user.role),
                                          'is_active', coalesce(v_active, v_user.is_active)));
  return public.list_users();
end $$;

-- ----------------------------------------------------------- reset PIN ---

/**
 * Replaces a user's PIN digest and forces a change at next login. Also clears
 * a lockout, which is the practical way to rescue a locked account.
 * Everyone's sessions except the caller's remain valid; a reset user is
 * actively logged out to make the new PIN take effect.
 */
create or replace function public.admin_reset_pin(p_id uuid, p_digest text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_me uuid := public.require_admin();
begin
  if p_digest is null or length(p_digest) < 32 then
    raise exception 'VALIDATION: الرقم السري مطلوب';
  end if;
  if not exists (select 1 from public.app_users where id = p_id) then
    raise exception 'NOT_FOUND: المستخدم غير موجود';
  end if;

  update public.app_users
     set pin_hash = p_digest,
         must_change_pin = true,
         failed_attempts = 0,
         locked_until = null
   where id = p_id;

  -- Force the affected user to sign in again with the new PIN.
  delete from public.auth_sessions where user_id = p_id;

  perform public.audit('app_users', p_id::text, 'reset_pin', null, null);
  return public.list_users();
end $$;

-- ---------------------------------------------------------- my profile ---

/** Self-service: the signed-in user edits their own display name. */
create or replace function public.update_my_profile(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_me uuid := public.require_user();
begin
  update public.app_users
     set display_name = nullif(btrim(coalesce(p->>'display_name', '')), '')
   where id = v_me;
  perform public.audit('app_users', v_me::text, 'update_profile', null, null);
  return (select to_jsonb(u) from (
    select id, username, display_name, role, must_change_pin from public.app_users where id = v_me
  ) u);
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.list_users() to service_role';
    execute 'grant execute on function public.admin_create_user(jsonb) to service_role';
    execute 'grant execute on function public.admin_update_user(uuid, jsonb) to service_role';
    execute 'grant execute on function public.admin_reset_pin(uuid, text) to service_role';
    execute 'grant execute on function public.update_my_profile(jsonb) to service_role';
  end if;
  execute 'revoke all on function public.list_users() from public';
  execute 'revoke all on function public.admin_create_user(jsonb) from public';
  execute 'revoke all on function public.admin_update_user(uuid, jsonb) from public';
  execute 'revoke all on function public.admin_reset_pin(uuid, text) from public';
  execute 'revoke all on function public.update_my_profile(jsonb) from public';
end $$;

-- ---------------------------------------------------------------------------
-- api() redefined only to route the five new user-management calls; every
-- other branch is copied verbatim from 0011.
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
