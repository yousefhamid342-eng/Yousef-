-- =============================================================================
-- 0014_accounting_v2.sql — Egypt / Jordan / Visa, nationalities, monthly books.
--
-- Additive by design: every existing table keeps its rows and every existing
-- function stays callable. New concepts are layered on top of the ledger that
-- is already there, so old transactions keep their meaning and their accounts.
--
-- Core model change: a file no longer has one selling price and one cost blob.
-- It has a nationality, a kind (regular / visa_only) and a scope (EG / JO / BOTH),
-- and its money is split into per-country *cost items* that each carry their own
-- currency, supplier and due date. A visa-only file settles only in USD.
-- =============================================================================

-- ------------------------------------------------------------- reference data ---
/** Nationalities are data, not code: the user can add one from the form. */
create table if not exists public.nationalities (
  code       text primary key,
  name_ar    text not null,
  name_en    text,
  is_active  boolean not null default true,
  sort_order integer not null default 100,
  created_at timestamptz not null default now()
);

insert into public.nationalities (code, name_ar, name_en, sort_order) values
  ('bd', 'بنجلاديشي',    'Bangladeshi',  10),
  ('ke', 'كيني',         'Kenyan',       20),
  ('in', 'هندي',         'Indian',       30),
  ('il', 'عربي إسرائيلي', 'Arab Israeli', 40),
  ('ot', 'جنسية أخرى',   'Other',        90)
on conflict (code) do nothing;

/** Countries the business actually files for. EG = EGP+USD, JO = USD only. */
create table if not exists public.file_countries (
  code         text primary key,
  name_ar      text not null,
  name_en      text,
  currency     text not null check (currency in ('USD', 'EGP')),
  treasury_id  uuid references public.treasuries(id),
  bank_id      uuid references public.treasuries(id),
  visa_id      uuid references public.treasuries(id),
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);

/** Cash / bank accounts that belong to one country (Jordan bank, Egypt bank…). */
create table if not exists public.treasury_countries (
  treasury_id  uuid primary key references public.treasuries(id) on delete cascade,
  country_code text not null references public.file_countries(code),
  created_at   timestamptz not null default now()
);

-- --------------------------------------------------------------- file columns ---
alter table public.files add column if not exists nationality text;
alter table public.files add column if not exists scope text not null default 'EG';
alter table public.files add column if not exists arrival_date date;
alter table public.files add column if not exists persons integer not null default 1;
alter table public.files add column if not exists selling_price_total numeric(18,2) not null default 0;
alter table public.files add column if not exists actual_cost_total numeric(18,2) not null default 0;
alter table public.files add column if not exists visa_unit_price numeric(18,2);
alter table public.files add column if not exists visa_unit_cost numeric(18,2);
alter table public.files add column if not exists amount_paid numeric(18,2) not null default 0;
alter table public.files add column if not exists payment_status text not null default 'unpaid';

do $$
begin
  -- file_type now means regular | visa_only. Older rows used 'general'.
  if not exists (select 1 from pg_constraint where conname = 'files_kind_chk') then
    update public.files set file_type = 'regular' where file_type = 'general';
    update public.files set file_type = 'regular' where file_type is null
                            or file_type not in ('regular', 'visa_only');
    alter table public.files add constraint files_kind_chk
      check (file_type in ('regular', 'visa_only'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'files_scope_chk') then
    alter table public.files add constraint files_scope_chk
      check (scope in ('EG', 'JO', 'BOTH'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'files_payment_chk') then
    alter table public.files add constraint files_payment_chk
      check (payment_status in ('unpaid', 'partial', 'paid', 'overpaid', 'late'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'files_persons_chk') then
    alter table public.files add constraint files_persons_chk check (persons > 0);
  end if;
end $$;

create index if not exists files_nationality_idx on public.files(nationality);
create index if not exists files_scope_idx on public.files(scope);
create index if not exists files_arrival_idx on public.files(arrival_date);
-- Month bucketing is done with an immutable expression so it can be indexed.
create or replace function public.month_start(p_date date)
returns date language sql immutable as $$
  select (p_date - (extract(day from p_date)::int - 1))
$$;
create index if not exists files_month_idx
  on public.files (public.month_start(coalesce(arrival_date, file_date)));

-- ------------------------------------------------------------------ costs ---
/**
 * One real cost line on a file: "medical for this Bangladeshi file, Egypt side,
 * 3,000 EGP, owed to X, due on the 12th". Unpaid when paid_amount < amount, and
 * paying it later is a settlement — never a second cost.
 */
create table if not exists public.file_costs (
  id             uuid primary key default gen_random_uuid(),
  file_id        uuid not null references public.files(id) on delete cascade,
  cost_type      text not null,
  country_code   text not null default 'EG' check (country_code in ('EG', 'JO')),
  supplier       text,
  amount         numeric(18,2) not null check (amount > 0),
  currency       text not null check (currency in ('USD', 'EGP')),
  exchange_rate  numeric(18,6) not null check (exchange_rate > 0),
  amount_usd     numeric(18,2) not null check (amount_usd >= 0),
  paid_amount    numeric(18,2) not null default 0 check (paid_amount >= 0),
  cost_date      date not null default current_date,
  due_date       date,
  description    text,
  status         text not null default 'unpaid' check (status in ('unpaid', 'partial', 'paid')),
  is_void        boolean not null default false,
  voided_at      timestamptz,
  created_at     timestamptz not null default now(),
  created_by     uuid references public.app_users(id),
  updated_at     timestamptz not null default now(),
  updated_by     uuid references public.app_users(id)
);
create index if not exists file_costs_file_idx on public.file_costs(file_id);
create index if not exists file_costs_country_idx on public.file_costs(country_code);
create index if not exists file_costs_due_idx on public.file_costs(due_date)
  where due_date is not null and is_void = false;

-- ------------------------------------------------------- money flow columns ---
alter table public.transactions add column if not exists country_code text;
alter table public.transactions add column if not exists method text;
alter table public.transactions add column if not exists cost_id uuid references public.file_costs(id);
alter table public.transactions add column if not exists withdrawal_kind text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_country_chk') then
    alter table public.transactions add constraint transactions_country_chk
      check (country_code is null or country_code in ('EG', 'JO'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'transactions_method_chk') then
    alter table public.transactions add constraint transactions_method_chk
      check (method is null or method in ('cash', 'bank'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'transactions_wd_kind_chk') then
    alter table public.transactions add constraint transactions_wd_kind_chk
      check (withdrawal_kind is null or withdrawal_kind in ('normal', 'personal'));
  end if;
  -- Jordan and Visa never hold EGP. Enforced here, not only in the UI.
  if not exists (select 1 from pg_constraint where conname = 'transactions_country_currency_chk') then
    alter table public.transactions add constraint transactions_country_currency_chk
      check (country_code is null or country_code = 'EG' or currency = 'USD');
  end if;
end $$;

-- A file has four live states: open, completed, closed, archived. 'completed'
-- means the work is done but the money may still be settling; 'closed' means
-- the owner has signed it off. Neither deletes a balance.
do $$
declare c record;
begin
  select conname into c from pg_constraint
   where conrelid = 'public.files'::regclass and conname = 'files_status_check';
  if c is not null then
    alter table public.files drop constraint files_status_check;
  end if;
  alter table public.files add constraint files_status_check
    check (status in ('draft', 'open', 'completed', 'closed', 'archived'));
end $$;

create index if not exists transactions_country_idx on public.transactions(country_code);
create index if not exists transactions_cost_idx on public.transactions(cost_id);

-- Jordan and Visa are USD-only. A wrong-currency twin that has never been used
-- is retired (kept, deactivated). One that already has history is NOT touched:
-- it is reported for review instead, because silently moving money would break
-- the audit trail.
-- The type list gains the two transfer kinds (both balance-sheet only).
do $$
begin
  alter table public.transactions drop constraint if exists transactions_type_check;
  alter table public.transactions add constraint transactions_type_check
    check (type in ('income', 'expense', 'cost', 'payment', 'withdrawal', 'return',
                    'exchange', 'refund', 'adjustment', 'transfer_in', 'transfer_out'));
end $$;

-- Transfers move value between two of our own boxes. They are cash for the
-- boxes, but never revenue, cost or profit — so cash_direction learns the two
-- new types while revenue/cost/payable stay blind to them.
alter table public.transactions drop column if exists cash_direction cascade;
alter table public.transactions add column cash_direction text generated always as (
    case
      when is_posted is not true then 'none'
      when type in ('income', 'return', 'transfer_in') then 'in'
      when type in ('expense', 'withdrawal', 'refund', 'payment', 'transfer_out') then 'out'
      when type = 'cost' then case when is_paid then 'out' else 'none' end
      when type = 'exchange' then coalesce(fx_direction, 'none')
      when type = 'adjustment' then case when subtype = 'in' then 'in'
                                         when subtype = 'out' then 'out' else 'none' end
      else 'none'
    end) stored;

-- cash_usd / cash_egp drive every derived balance, so the two transfer legs must
-- move money there too. Without this the pair posted and changed nothing —
-- cash_direction alone is never enough: the amounts are a separate expression.
alter table public.transactions drop column if exists cash_usd cascade;
alter table public.transactions add column cash_usd numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case
      when is_posted is not true then 0
      when type in ('income', 'return', 'transfer_in') then amount_usd
      when type in ('expense', 'withdrawal', 'refund', 'payment', 'transfer_out') then -amount_usd
      when type = 'cost' then case when is_paid then -amount_usd else 0 end
      when type = 'exchange' then case fx_direction when 'in' then amount_usd when 'out' then -amount_usd else 0 end
      when type = 'adjustment' then case subtype when 'in' then amount_usd when 'out' then -amount_usd else 0 end
      else 0 end)) stored;

alter table public.transactions drop column if exists cash_egp cascade;
alter table public.transactions add column cash_egp numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case
      when is_posted is not true then 0
      when type in ('income', 'return', 'transfer_in') then amount_egp
      when type in ('expense', 'withdrawal', 'refund', 'payment', 'transfer_out') then -amount_egp
      when type = 'cost' then case when is_paid then -amount_egp else 0 end
      when type = 'exchange' then case fx_direction when 'in' then amount_egp when 'out' then -amount_egp else 0 end
      when type = 'adjustment' then case subtype when 'in' then amount_egp when 'out' then -amount_egp else 0 end
      else 0 end)) stored;

-- Dropping the generated cash columns cascades into every view built on them,
-- so the cash book is rebuilt here — with the transfer legs counted and the
-- withdrawal kind exposed so personal drawings stay separable.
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
from public.transactions tr
left join public.files f on f.id = tr.file_id
left join public.expense_categories fc on fc.code = tr.category
where tr.is_posted and tr.voided_at is null;

/**
 * treasury_ledger_book — the cash book the treasury and withdrawals screens read.
 *
 * 0014 re-declares it so every row carries `withdrawal_kind` (normal vs personal),
 * `country_code` and `method`: the withdrawals page splits its two sections on
 * that column, and without it every personal drawing looked like a normal one.
 */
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

-- The treasury balance view has to expose the box kind so the dashboard can
-- show only the two main cashiers (column order changes, so it is rebuilt).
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
left join public.transactions tr
  on tr.treasury_id = t.id and tr.is_posted and tr.voided_at is null
group by t.id;

-- The Visa box must exist in USD (0007 only ever seeded the EGP one).
insert into public.accounts (code, name, name_en, type, normal_balance, is_group, sort_order)
values ('2165', 'فيزا — دولار', 'Visa (USD)', 'liability', 'credit', false, 77)
on conflict (code) do nothing;

insert into public.treasuries (name, currency, opening_balance, account_code, kind)
select 'فيزا', 'USD', 0, '2165', 'credit'
where not exists (select 1 from public.treasuries where kind = 'credit' and currency = 'USD');

-- ---------------------------------------------------------------- countries ---
insert into public.file_countries (code, name_ar, name_en, currency) values
  ('EG', 'مصر',  'Egypt',  'EGP'),
  ('JO', 'الأردن', 'Jordan', 'USD')
on conflict (code) do nothing;

-- Tag every existing box with the country it belongs to, where unambiguous:
-- a cashier belongs to no country (it serves both), the Jordan box belongs to JO.
insert into public.treasury_countries (treasury_id, country_code)
select t.id, 'JO' from public.treasuries t
 where t.kind = 'country' and t.country = 'JO'
on conflict do nothing;

-- Egypt and Jordan point at the boxes that already exist; no new box is made.
update public.file_countries c set
  treasury_id = coalesce(c.treasury_id, (
    select id from public.treasuries t
     where t.is_active and t.kind = 'cash' and t.currency = c.currency
     order by t.is_default desc, t.created_at limit 1)),
  bank_id = coalesce(c.bank_id, (
    select id from public.treasuries t
     where t.is_active and t.kind = 'bank' and t.currency = c.currency
       and (c.code = 'EG' or exists (select 1 from public.treasury_countries tc
                                      where tc.treasury_id = t.id and tc.country_code = 'JO'))
     order by t.created_at limit 1))
 where c.code in ('EG', 'JO');

update public.file_countries set visa_id = (
  select id from public.treasuries where kind = 'credit' and currency = 'USD' and is_active
   order by created_at limit 1)
 where code = 'EG';

--- retire the unused EGP twins (after the seeds, so they exist) ---
update public.treasuries t
   set is_active = false
 where t.currency = 'EGP'
   and t.kind in ('credit', 'country')
   and not exists (select 1 from public.transactions x where x.treasury_id = t.id);

insert into public.audit_log (table_name, record_id, action, new_data)
select 'treasuries', t.id::text, 'needs_review',
       jsonb_build_object('reason', 'EGP balance in a USD-only box',
                          'treasury', t.name, 'currency', t.currency,
                          'balance', public.treasury_balance(t.id))
  from public.treasuries t
 where t.currency = 'EGP' and t.kind in ('credit', 'country')
   and exists (select 1 from public.transactions x where x.treasury_id = t.id)
   and not exists (select 1 from public.audit_log a
                    where a.table_name = 'treasuries' and a.record_id = t.id::text
                      and a.action = 'needs_review');

-- ------------------------------------------------- monthly balance buckets ---
/**
 * A treasury never restarts per month: this view rolls the same ledger forward.
 * opening = what the box held before the month; closing = opening + in - out.
 * Both are derived, never stored, so no one can "set" a balance.
 */
create or replace view public.v_treasury_months as
with months as (
  select distinct date_trunc('month', tr.tx_date)::date as month_start
    from public.transactions tr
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
    left join public.transactions tr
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


-- =============================================================================
-- Money in: country-aware receipts.
--
-- The customer payment is recorded once, against the file, with the country it
-- belongs to and the box it landed in. Egypt and Jordan are separate buckets of
-- the same file, so a shared receipt is split into two rows rather than
-- double-counted.
-- =============================================================================

/** Resolve which box a payment must land in, from country + currency + method. */
create or replace function public.account_box(p_country text, p_currency text, p_method text)
returns uuid language plpgsql stable as $$
declare
  v_box uuid;
  v_code text := coalesce(nullif(p_country, ''), 'EG');
begin
  if v_code not in ('EG', 'JO') then
    raise exception 'VALIDATION: الدولة غير معروفة (%)', v_code;
  end if;
  if p_currency not in ('USD', 'EGP') then
    raise exception 'VALIDATION: العملة غير صحيحة';
  end if;
  if v_code = 'JO' and p_currency <> 'USD' then
    raise exception 'VALIDATION: الأردن بالدولار فقط';
  end if;
  if coalesce(p_method, 'cash') not in ('cash', 'bank') then
    raise exception 'VALIDATION: طريقة الاستلام غير صحيحة';
  end if;

  -- A box tagged to this country wins (Jordan bank, Egypt bank, ...).
  select t.id into v_box
    from public.treasuries t
    join public.treasury_countries tc on tc.treasury_id = t.id
   where tc.country_code = v_code
     and t.currency = p_currency
     and t.is_active
     and t.kind = case when p_method = 'bank' then 'bank' else 'cash' end
   order by t.is_default desc, t.created_at
   limit 1;
  if v_box is not null then return v_box; end if;

  -- A bank transfer must land in a bank, whatever the country: a cashier box
  -- would silently record it as cash in hand.
  if p_method = 'bank' then
    select id into v_box from public.treasuries t
     where t.kind = 'bank' and t.currency = p_currency and t.is_active
       and (v_code = 'EG' or exists (select 1 from public.treasury_countries tc
                                      where tc.treasury_id = t.id and tc.country_code = v_code))
     order by t.created_at limit 1;
    if v_box is not null then return v_box; end if;
    select id into v_box from public.treasuries
     where kind = 'bank' and currency = p_currency and is_active
     order by created_at limit 1;
    if v_box is not null then return v_box; end if;
    raise exception 'VALIDATION: لا يوجد حساب بنكي بعملة %', p_currency;
  end if;

  -- Jordan cash defaults to its own country box.
  if v_code = 'JO' then
    select id into v_box from public.treasuries
     where kind = 'country' and currency = 'USD' and is_active
     order by created_at limit 1;
    if v_box is not null then return v_box; end if;
  end if;

  select id into v_box from public.treasuries
   where is_active and currency = p_currency and kind = 'cash'
   order by is_default desc, created_at
   limit 1;
  if v_box is not null then return v_box; end if;

  raise exception 'VALIDATION: لا توجد خانة % بعملة %', p_method, p_currency;
end $$;

/**
 * Records a customer receipt on a file.
 *
 * p: file_id, amount, currency, country_code, method, treasury_id?, tx_date,
 *    exchange_rate?, description?, idempotency_key?
 *
 * When treasury_id is omitted the box is resolved from country + currency +
 * method, so the user never has to think about accounts.
 */
create or replace function public.record_receipt(p jsonb)
returns jsonb language plpgsql as $$
declare
  f record;
  v_country text := coalesce(nullif(p->>'country_code', ''), 'EG');
  v_currency text := coalesce(nullif(p->>'currency', ''), 'USD');
  v_method text := coalesce(nullif(p->>'method', ''), 'cash');
  v_date date := coalesce(nullif(p->>'tx_date', '')::date, current_date);
  v_amount numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  v_box uuid;
  v_res jsonb;
begin
  perform public.require_user();
  if v_amount <= 0 then raise exception 'VALIDATION: المبلغ يجب أن يكون أكبر من صفر'; end if;

  select * into f from public.files where id = (p->>'file_id')::uuid;
  if f is null then raise exception 'FILE_NOT_FOUND'; end if;
  if f.status in ('archived', 'draft') then
    raise exception 'LOCKED: ملف مؤرشف أو مسودة';
  end if;

  -- Visa files settle in USD into the main USD box, never into EGP or a bank.
  if f.file_type = 'visa_only' then
    if v_currency <> 'USD' then raise exception 'VALIDATION: ملفات الفيزا بالدولار فقط'; end if;
    if v_method = 'bank' then raise exception 'VALIDATION: ملفات الفيزا تُحصّل نقدًا في الخزنة فقط'; end if;
    v_country := 'EG';
  elsif f.scope <> 'BOTH' and v_country <> f.scope then
    raise exception 'VALIDATION: هذا الملف لدولة واحدة فقط (%)', f.scope;
  elsif f.scope = 'JO' and v_currency <> 'USD' then
    raise exception 'VALIDATION: ملفات الأردن بالدولار فقط';
  end if;

  v_box := coalesce(nullif(p->>'treasury_id', '')::uuid,
                    public.account_box(v_country, v_currency, v_method));

  v_res := public.add_transaction(jsonb_build_object(
    'file_id', f.id,
    'type', 'income',
    'amount', v_amount,
    'currency', v_currency,
    'exchange_rate', nullif(p->>'exchange_rate', '')::numeric,
    'treasury_id', v_box,
    'tx_date', v_date,
    'country_code', v_country,
    'method', v_method,
    'description', coalesce(nullif(btrim(coalesce(p->>'description', '')), ''),
                            'تحصيل من العميل — ' || f.file_number),
    'idempotency_key', nullif(p->>'idempotency_key', '')));

  perform public.refresh_file_totals(f.id);
  return v_res;
end $$;

-- =============================================================================
-- Money out: real costs. A cost line is what the file actually owes; paying it
-- is a settlement against that same line, never a second cost.
-- =============================================================================

create or replace function public.add_file_cost(p jsonb)
returns jsonb language plpgsql as $$
declare
  f record;
  v_country text := coalesce(nullif(p->>'country_code', ''), 'EG');
  v_currency text := coalesce(nullif(p->>'currency', ''), 'USD');
  v_amount numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  v_date date := coalesce(nullif(p->>'tx_date', '')::date, current_date);
  v_rate numeric;
  v_id uuid;
begin
  perform public.require_user();
  if v_amount <= 0 then raise exception 'VALIDATION: المبلغ يجب أن يكون أكبر من صفر'; end if;

  select * into f from public.files where id = (p->>'file_id')::uuid;
  if f is null then raise exception 'FILE_NOT_FOUND'; end if;
  if f.status in ('archived', 'draft') then raise exception 'LOCKED: ملف مؤرشف أو مسودة'; end if;

  if f.file_type = 'visa_only' then
    if v_currency <> 'USD' then raise exception 'VALIDATION: تكاليف الفيزا بالدولار فقط'; end if;
    v_country := coalesce(nullif(p->>'country_code', ''), 'JO');
  elsif f.scope <> 'BOTH' and v_country <> f.scope then
    raise exception 'VALIDATION: هذا الملف لدولة واحدة فقط (%)', f.scope;
  elsif f.scope = 'JO' and v_currency <> 'USD' then
    raise exception 'VALIDATION: ملفات الأردن بالدولار فقط';
  end if;
  if v_country = 'JO' and v_currency <> 'USD' then
    raise exception 'VALIDATION: الأردن بالدولار فقط';
  end if;

  v_rate := public.resolve_rate(v_date, nullif(p->>'exchange_rate', '')::numeric);

  insert into public.file_costs (
    file_id, cost_type, country_code, supplier, amount, currency, exchange_rate,
    amount_usd, cost_date, due_date, description, created_by, updated_by)
  values (
    f.id,
    coalesce(nullif(btrim(coalesce(p->>'cost_type', '')), ''), 'other'),
    v_country,
    nullif(btrim(coalesce(p->>'supplier', '')), ''),
    v_amount, v_currency, v_rate,
    round(case when v_currency = 'USD' then v_amount else v_amount / v_rate end, 2),
    coalesce(nullif(p->>'cost_date', '')::date, v_date),
    nullif(p->>'due_date', '')::date,
    nullif(btrim(coalesce(p->>'description', '')), ''),
    public.current_user_id(), public.current_user_id())
  returning id into v_id;

  -- Recognise the cost in the books immediately: Dr cost / Cr payable.
  perform public.post_cost_journal(v_id);
  perform public.refresh_file_totals(f.id);
  perform public.audit('file_costs', v_id::text, 'create', null, to_jsonb(p));
  return (select to_jsonb(c) from public.file_costs c where c.id = v_id);
end $$;

/** Charges a cost line to the P&L and to supplier payables (unpaid until settled). */
create or replace function public.post_cost_journal(p_cost_id uuid)
returns void language plpgsql as $$
declare
  c record;
  f record;
  v_lines jsonb;
begin
  select * into c from public.file_costs where id = p_cost_id;
  if c is null or c.is_void then return; end if;
  select * into f from public.files where id = c.file_id;
  v_lines := jsonb_build_array(
    jsonb_build_object('account', '5100', 'debit', c.amount_usd, 'credit', 0,
                       'memo', coalesce(c.description, c.cost_type),
                       'orig_amount', c.amount, 'orig_currency', c.currency),
    jsonb_build_object('account', '2000', 'debit', 0, 'credit', c.amount_usd,
                       'memo', coalesce(c.supplier, c.cost_type)));
  perform public.post_journal(coalesce(c.due_date, current_date),
                              'Cost ' || coalesce(f.file_number, ''),
                              'file_cost', c.id, c.file_id, v_lines);
end $$;

/**
 * Pays part or all of a cost line from a box. Dr payable / Cr the box.
 * Refuses to pay more than what is still owed, and never re-adds the cost.
 */
create or replace function public.pay_file_cost(p jsonb)
returns jsonb language plpgsql as $$
declare
  c record;
  f record;
  v_amount numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  v_date date := coalesce(nullif(p->>'tx_date', '')::date, current_date);
  v_currency text;
  v_box uuid;
  v_rate numeric;
  v_remaining numeric;
  v_pair record;
  v_tx uuid;
begin
  perform public.require_user();
  select * into c from public.file_costs where id = (p->>'cost_id')::uuid for update;
  if c is null then raise exception 'COST_NOT_FOUND'; end if;
  if c.is_void then raise exception 'VALIDATION: التكلفة ملغاة'; end if;
  select * into f from public.files where id = c.file_id;

  v_remaining := round(c.amount - c.paid_amount, 2);
  if v_remaining <= 0 then raise exception 'VALIDATION: هذه التكلفة مسددة بالكامل'; end if;
  if v_amount <= 0 then
    v_amount := v_remaining;
  end if;
  if v_amount > v_remaining + 0.004 then
    raise exception 'VALIDATION: المبلغ أكبر من المتبقي على هذه التكلفة (%).', v_remaining;
  end if;

  v_currency := coalesce(nullif(p->>'currency', ''), c.currency);
  if c.currency = 'USD' and v_currency <> 'USD' then
    raise exception 'VALIDATION: هذه التكلفة بالدولار';
  end if;
  if c.country_code = 'JO' and v_currency <> 'USD' then
    raise exception 'VALIDATION: الأردن بالدولار فقط';
  end if;

  v_box := coalesce(nullif(p->>'treasury_id', '')::uuid,
                    case when f.file_type = 'visa_only'
                         then public.visa_box(v_currency)
                         else public.account_box(c.country_code,
                                                 case when v_currency = 'USD' then 'USD' else 'EGP' end,
                                                 coalesce(nullif(p->>'method', ''), 'cash'))
                    end);
  perform public.assert_treasury(v_box, v_currency);

  v_rate := public.resolve_rate(v_date, nullif(p->>'exchange_rate', '')::numeric);
  select * into v_pair from public.money_pair(v_amount, v_currency, v_rate);

  insert into public.transactions (
    file_id, customer_id, type, subtype, description, amount, currency, exchange_rate,
    amount_usd, amount_egp, treasury_id, tx_date, is_paid, is_posted,
    country_code, method, cost_id, created_by, updated_by, idempotency_key)
  values (
    c.file_id, f.customer_id, 'payment', 'cost', coalesce(nullif(p->>'description', ''), 'سداد تكلفة: ' || coalesce(c.cost_type, '')),
    v_amount, v_currency, v_rate, v_pair.usd, v_pair.egp, v_box, v_date, true, true,
    c.country_code, nullif(p->>'method', ''), c.id,
    public.current_user_id(), public.current_user_id(), nullif(p->>'idempotency_key', ''))
  returning id into v_tx;

  update public.file_costs
     set paid_amount = round(paid_amount + v_amount, 2),
         status = case when round(paid_amount + v_amount, 2) >= amount - 0.004 then 'paid' else 'partial' end,
         updated_at = now(), updated_by = public.current_user_id()
   where id = c.id;

  perform public.post_cash_journal(v_tx);
  perform public.refresh_file_totals(c.file_id);
  perform public.audit('file_costs', c.id::text, 'pay', null,
                       jsonb_build_object('amount', v_amount, 'tx', v_tx, 'box', v_box));
  return jsonb_build_object('transaction_id', v_tx, 'cost_id', c.id,
                            'paid_amount', (select paid_amount from public.file_costs where id = c.id),
                            'remaining', round(c.amount - (select paid_amount from public.file_costs where id = c.id), 2));
end $$;

/** The visa box for a currency (USD only in practice). */
create or replace function public.visa_box(p_currency text default 'USD')
returns uuid language sql stable as $$
  select id from public.treasuries
   where kind = 'credit' and currency = coalesce(p_currency, 'USD') and is_active
   order by created_at
   limit 1
$$;

-- =============================================================================
-- Balances. Everything below is derived from transactions; no column anywhere
-- stores a balance that a person can type over.
-- =============================================================================
create or replace function public.refresh_file_totals(p_file_id uuid)
returns void language plpgsql as $$
declare
  v_cost numeric;
  v_paid numeric;
  v_price numeric;
  v_status text;
begin
  select coalesce(sum(amount_usd), 0) into v_cost
    from public.file_costs where file_id = p_file_id and is_void = false;

  select coalesce(sum(amount_usd), 0) into v_paid
    from public.transactions
   where file_id = p_file_id and type = 'income'
     and is_posted and voided_at is null;

  select selling_price_usd,
         case
           when coalesce(sum(x.amount_usd), 0) > selling_price_usd + 0.004 then 'overpaid'
           when coalesce(sum(x.amount_usd), 0) >= selling_price_usd - 0.004 and selling_price_usd > 0 then 'paid'
           when coalesce(sum(x.amount_usd), 0) > 0 then 'partial'
           else 'unpaid'
         end
    into v_price, v_status
    from public.files f
    left join public.transactions x
      on x.file_id = f.id and x.type = 'income' and x.is_posted and x.voided_at is null
   where f.id = p_file_id
   group by f.id, f.selling_price_usd;

  update public.files
     set actual_cost_total = round(coalesce(v_cost, 0), 2),
         amount_paid = round(coalesce(v_paid, 0), 2),
         payment_status = coalesce(v_status, 'unpaid'),
         updated_at = now()
   where id = p_file_id;
end $$;

/** Recompute every file at once (used after a migration or a bulk correction). */
create or replace function public.refresh_all_file_totals()
returns integer language plpgsql as $$
declare r record; n int := 0;
begin
  perform public.require_admin();
  for r in select id from public.files loop
    perform public.refresh_file_totals(r.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- =============================================================================
-- Files: create / update with nationality, scope and visa pricing.
-- The old single selling price stays valid (it is what the invoice posts from),
-- but it is now derived from the real numbers instead of being typed twice.
-- =============================================================================

/** Typed validation shared by create and update. */
create or replace function public.normalize_file_input(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_kind text := coalesce(nullif(btrim(coalesce(p->>'file_type', '')), ''), 'regular');
  v_scope text := coalesce(nullif(btrim(coalesce(p->>'scope', '')), ''), 'EG');
  v_nat text := nullif(btrim(coalesce(p->>'nationality', '')), '');
  v_persons int := coalesce(nullif(btrim(coalesce(p->>'persons', '')), '')::int, 1);
  v_unit_price numeric := nullif(btrim(coalesce(p->>'visa_unit_price', '')), '')::numeric;
  v_unit_cost numeric := nullif(btrim(coalesce(p->>'visa_unit_cost', '')), '')::numeric;
begin
  if v_kind not in ('regular', 'visa_only') then
    raise exception 'VALIDATION: نوع الملف غير صحيح (regular / visa_only)';
  end if;
  if v_persons <= 0 then raise exception 'VALIDATION: عدد الأفراد يجب أن يكون أكبر من صفر'; end if;

  if v_kind = 'visa_only' then
    v_scope := 'JO';
    if coalesce(v_unit_price, 0) < 0 or coalesce(v_unit_cost, 0) < 0 then
      raise exception 'VALIDATION: أسعار الفيزا لا يمكن أن تكون سالبة';
    end if;
  else
    if v_scope not in ('EG', 'JO', 'BOTH') then
      raise exception 'VALIDATION: الدولة غير صحيحة (EG / JO / BOTH)';
    end if;
  end if;

  -- A nationality is data; an unknown one is allowed only if it is in the list.
  if v_nat is not null and not exists (
       select 1 from public.nationalities n where n.code = v_nat or lower(n.name_ar) = lower(v_nat))
     and not exists (select 1 from public.files f where 1 = 0) then
    raise exception 'VALIDATION: الجنسية غير معروفة — أضفها أولًا';
  end if;

  -- every field is returned as text: a jsonb_build_object with mixed typed
  -- arguments cannot be fed back through the ->> operators consistently.
  return jsonb_build_object(
    'file_type', v_kind, 'scope', v_scope, 'nationality', v_nat,
    'persons', v_persons::text,
    'visa_unit_price', v_unit_price::text,
    'visa_unit_cost', v_unit_cost::text);
end $$;

/**
 * create_file — same call shape as before, plus the new fields.
 *
 * visa_only: total price and cost are persons x unit price/cost, always USD.
 * regular:   total price comes from selling_price; cost is never stored as a
 *            guess — it accumulates from real cost lines only.
 */
create or replace function public.create_file(p jsonb)
returns jsonb language plpgsql as $$
declare
  v_id uuid;
  v_number text;
  v_seq bigint;
  v_customer uuid;
  v_norm jsonb := public.normalize_file_input(p);
  v_kind text := v_norm->>'file_type';
  v_scope text := v_norm->>'scope';
  v_persons int := (v_norm->>'persons')::int;
  v_currency text := case when v_norm->>'file_type' = 'visa_only' then 'USD'
                          else coalesce(nullif(p->>'selling_currency', ''), 'USD') end;
  v_arrival date := nullif(p->>'arrival_date', '')::date;
  v_date date := coalesce(nullif(p->>'file_date', '')::date, v_arrival, current_date);
  v_price numeric;
  v_initial numeric := coalesce(nullif(p->>'initial_payment_amount', '')::numeric, 0);
  v_payment jsonb;
begin
  perform public.require_user();
  perform public.assert_period_open(v_date);
  if v_scope = 'JO' and v_currency <> 'USD' then
    raise exception 'VALIDATION: ملفات الأردن بالدولار فقط';
  end if;
  if v_kind = 'visa_only' and v_currency <> 'USD' then
    raise exception 'VALIDATION: ملفات الفيزا بالدولار فقط';
  end if;

  if v_kind = 'visa_only' then
    v_price := round(v_persons * coalesce((v_norm->>'visa_unit_price')::numeric, 0), 2);
  else
    v_price := round(coalesce(nullif(p->>'selling_price', '')::numeric, 0), 2);
  end if;
  if v_price < 0 then raise exception 'VALIDATION: السعر لا يمكن أن يكون سالبًا'; end if;

  v_customer := public.resolve_customer(p->>'customer_name');
  v_seq := nextval('public.file_number_seq');
  v_number := coalesce(nullif(btrim(p->>'file_number'), ''), 'F-' || lpad(v_seq::text, 4, '0'));

  insert into public.files (
    file_number, file_seq, file_name, file_type, customer_id, customer_name, file_date,
    arrival_date, persons, scope, nationality, visa_unit_price, visa_unit_cost,
    selling_currency, selling_price, selling_rate,
    estimated_currency, estimated_cost, estimated_rate,
    selling_price_total, notes, status, created_by, updated_by)
  values (
    v_number, v_seq, btrim(p->>'file_name'), v_kind, v_customer,
    nullif(btrim(coalesce(p->>'customer_name', '')), ''), v_date,
    v_arrival, v_persons, v_scope, v_norm->>'nationality',
    nullif(v_norm->>'visa_unit_price', '')::numeric,
    nullif(v_norm->>'visa_unit_cost', '')::numeric,
    v_currency, v_price, public.resolve_rate(v_date, nullif(p->>'selling_rate', '')::numeric),
    'USD', 0, public.resolve_rate(v_date, nullif(p->>'estimated_rate', '')::numeric),
    v_price,
    nullif(btrim(coalesce(p->>'notes', '')), ''),
    case when coalesce(p->>'status', 'open') in ('open', 'draft') then coalesce(p->>'status', 'open') else 'open' end,
    public.current_user_id(), public.current_user_id())
  returning id into v_id;

  perform public.post_invoice_delta(v_id, 'فاتورة أولية');

  -- A visa-only file carries its visa cost as one real cost line, so profit and
  -- payables come from the same place as every other cost.
  if v_kind = 'visa_only' and coalesce((v_norm->>'visa_unit_cost')::numeric, 0) > 0 then
    perform public.add_file_cost(jsonb_build_object(
      'file_id', v_id, 'cost_type', 'visa', 'country_code', 'JO',
      'supplier', p->>'supplier',
      'amount', round(v_persons * (v_norm->>'visa_unit_cost')::numeric, 2),
      'currency', 'USD', 'tx_date', v_date,
      'description', 'تكلفة فيزا — ' || v_number));
  end if;

  if v_initial > 0 then
    v_payment := public.record_receipt(jsonb_build_object(
      'file_id', v_id, 'amount', v_initial,
      'currency', case when v_kind = 'visa_only' then 'USD' else coalesce(nullif(p->>'initial_payment_currency',''), v_currency) end,
      'country_code', case when v_kind = 'visa_only' then 'EG' else split_part(v_scope, ',', 1) end,
      'method', coalesce(nullif(p->>'initial_payment_method', ''), 'cash'),
      'treasury_id', nullif(p->>'initial_payment_treasury', ''),
      'tx_date', v_date, 'description', 'دفعة مقدمة عند إنشاء الملف',
      'idempotency_key', 'file-initial:' || v_id::text));
    update public.files set initial_payment_posted = true where id = v_id;
  end if;

  perform public.refresh_file_totals(v_id);
  perform public.audit('files', v_id::text, 'create', null, p);
  return (select to_jsonb(v) from public.v_file_financials v where v.id = v_id);
end $$;

/**
 * update_file — same contract, now accepting the new fields.
 *
 * Once money has moved against a file, its scope and kind are frozen: changing
 * them would silently re-point existing transactions at the wrong country.
 * Those two fields are refused with a clear message instead of being ignored.
 */
create or replace function public.update_file(p_id uuid, p jsonb, p_expected_version int default null)
returns jsonb language plpgsql as $$
declare
  f record;
  v_date date;
  v_sell numeric;
  v_old jsonb;
  v_price_changed boolean := false;
  v_norm jsonb;
  v_has_money boolean;
begin
  perform public.require_user();
  select * into f from public.files where id = p_id for update;
  if f is null then raise exception 'FILE_NOT_FOUND'; end if;
  if f.status = 'archived' then raise exception 'LOCKED: الملف مؤرشف ولا يمكن تعديله'; end if;
  if p_expected_version is not null and f.row_version <> p_expected_version then
    raise exception 'CONFLICT: تم تعديل الملف من مكان آخر، أعد التحميل' using errcode = '40001';
  end if;

  select exists (select 1 from public.transactions x
                  where x.file_id = p_id and x.voided_at is null)
      or exists (select 1 from public.file_costs c
                  where c.file_id = p_id and c.is_void = false)
    into v_has_money;

  if v_has_money and (p ? 'scope' or p ? 'file_type') then
    if (p ? 'scope' and coalesce(p->>'scope', f.scope) <> f.scope)
       or (p ? 'file_type' and coalesce(p->>'file_type', f.file_type) <> f.file_type) then
      raise exception 'LOCKED: لا يمكن تغيير الدولة أو نوع الملف بعد تسجيل حركات أو تكاليف عليه';
    end if;
  end if;

  v_old := to_jsonb(f);
  -- fall back to the stored values field by field; every value is cast to text
  -- so jsonb_build_object never has to unify a numeric with a json null.
  v_norm := public.normalize_file_input(jsonb_build_object(
    'file_type', coalesce(nullif(p->>'file_type', ''), f.file_type),
    'scope', coalesce(nullif(p->>'scope', ''), f.scope),
    'persons', coalesce(nullif(p->>'persons', ''), f.persons::text),
    'nationality', coalesce(p->>'nationality', f.nationality, ''),
    'visa_unit_price', coalesce(p->>'visa_unit_price', f.visa_unit_price::text, ''),
    'visa_unit_cost', coalesce(p->>'visa_unit_cost', f.visa_unit_cost::text, '')));

  v_date := coalesce(nullif(p->>'file_date', '')::date, f.file_date);
  v_sell := case when v_norm->>'file_type' = 'visa_only'
                 then round((v_norm->>'persons')::int * coalesce((v_norm->>'visa_unit_price')::numeric, 0), 2)
                 else coalesce(nullif(p->>'selling_price', '')::numeric, f.selling_price) end;
  if v_sell < 0 then raise exception 'VALIDATION: السعر لا يمكن أن يكون سالبًا'; end if;
  if btrim(coalesce(p->>'file_name', f.file_name)) = '' then
    raise exception 'VALIDATION: اسم الملف مطلوب';
  end if;
  perform public.assert_period_open(v_date);
  v_price_changed := (p ? 'selling_price' or p ? 'selling_currency'
                      or p ? 'visa_unit_price' or p ? 'persons' or p ? 'file_type');

  update public.files set
    file_name = coalesce(nullif(btrim(p->>'file_name'), ''), file_name),
    file_type = v_norm->>'file_type',
    scope = v_norm->>'scope',
    nationality = v_norm->>'nationality',
    persons = (v_norm->>'persons')::int,
    visa_unit_price = nullif(v_norm->>'visa_unit_price', '')::numeric,
    visa_unit_cost = nullif(v_norm->>'visa_unit_cost', '')::numeric,
    arrival_date = case when p ? 'arrival_date' then nullif(p->>'arrival_date', '')::date else arrival_date end,
    customer_id = case when p ? 'customer_name' then public.resolve_customer(p->>'customer_name') else customer_id end,
    customer_name = case when p ? 'customer_name'
                         then nullif(btrim(coalesce(p->>'customer_name', '')), '') else customer_name end,
    file_date = v_date,
    due_date = case when p ? 'due_date' then nullif(p->>'due_date', '')::date else due_date end,
    selling_currency = case when v_norm->>'file_type' = 'visa_only' then 'USD' else selling_currency end,
    selling_price = v_sell,
    selling_price_total = v_sell,
    notes = case when p ? 'notes' then nullif(btrim(coalesce(p->>'notes', '')), '') else notes end,
    status = case when p ? 'status' and coalesce(p->>'status', '') in ('draft', 'open', 'closed', 'completed')
                  then p->>'status' else status end,
    closed_at = case when p ? 'status' and p->>'status' in ('closed', 'completed') then coalesce(closed_at, now()) else closed_at end,
    row_version = row_version + 1,
    updated_at = now(),
    updated_by = public.current_user_id()
  where id = p_id;

  if v_price_changed then
    perform public.post_invoice_delta(p_id, 'تعديل سعر البيع');
  end if;

  perform public.refresh_file_totals(p_id);
  perform public.audit('files', p_id::text, 'update', v_old,
                       (select to_jsonb(x) from public.files x where x.id = p_id));
  return (select to_jsonb(v) from public.v_file_financials v where v.id = p_id);
end $$;

-- =============================================================================
-- Reads and the remaining operations.
-- =============================================================================

create or replace function public.list_nationalities()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', n.code, 'name_ar', n.name_ar, 'name_en', n.name_en,
           'sort_order', n.sort_order) order by n.sort_order, n.name_ar), '[]'::jsonb)
    from public.nationalities n where n.is_active
$$;

/** Adds a nationality. Kept as data so the form never needs a code change. */
create or replace function public.create_nationality(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text := btrim(coalesce(p->>'name_ar', ''));
  v_code text := nullif(lower(btrim(coalesce(p->>'code', ''))), '');
  v_id text;
begin
  perform public.require_user();
  if v_name = '' then raise exception 'VALIDATION: اسم الجنسية مطلوب'; end if;
  if char_length(v_name) > 60 then raise exception 'VALIDATION: الاسم طويل جدًا'; end if;
  if exists (select 1 from public.nationalities n where lower(n.name_ar) = lower(v_name)) then
    raise exception 'CONFLICT: الجنسية % موجودة بالفعل', v_name using errcode = '23505';
  end if;
  v_id := coalesce(v_code, 'x' || substr(md5(v_name), 1, 6));
  insert into public.nationalities (code, name_ar, name_en, sort_order)
  values (v_id, v_name, nullif(btrim(coalesce(p->>'name_en', '')), ''), 80)
  on conflict (code) do update set name_ar = excluded.name_ar, is_active = true;
  perform public.audit('nationalities', v_id, 'create', null, jsonb_build_object('name_ar', v_name));
  return jsonb_build_object('code', v_id, 'name_ar', v_name);
end $$;

/** The cost lines of one file, with what is still owed on each. */
create or replace function public.file_costs_report(p_file_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x order by x.created_at), '[]'::jsonb) from (
    select c.id, c.cost_type, c.country_code, c.supplier, c.amount, c.currency,
           c.exchange_rate, c.amount_usd, c.paid_amount,
           round(c.amount - c.paid_amount, 2) as remaining, c.cost_date, c.due_date,
           c.description, c.status, c.created_at
      from public.file_costs c
     where c.file_id = p_file_id and c.is_void = false
  ) x
$$;

/** Cost lines that are owed and coming due (default: next 7 days + overdue). */
create or replace function public.costs_due(p_days integer default 7)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x order by x.days_left nulls last, x.due_date), '[]'::jsonb) from (
    select c.id, c.file_id, f.file_number, f.file_name, c.cost_type, c.country_code,
           c.supplier, c.currency, c.amount, c.paid_amount,
           round(c.amount - c.paid_amount, 2) as remaining, c.cost_date, c.due_date,
           (c.due_date - current_date) as days_left
      from public.file_costs c
      join public.files f on f.id = c.file_id
     where c.is_void = false and c.paid_amount < c.amount
       and f.status not in ('archived')
       and c.due_date is not null
       and c.due_date <= current_date + coalesce(p_days, 7)
  ) x
$$;

/** Every month that has files, newest first — the month switcher reads this. */
create or replace function public.file_months()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with m as (
    select public.month_start(coalesce(arrival_date, file_date)) as month_start,
           count(*)::int as files_count
      from public.files
     where status <> 'archived'
     group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'month_start', m.month_start,
           'label', to_char(m.month_start, 'MM/YYYY'),
           'files_count', m.files_count) order by m.month_start desc), '[]'::jsonb)
    from m
$$;

/**
 * Monthly report: two independent halves.
 *   files  — files whose arrival (or creation) falls in the month, with their
 *            own totals regardless of when the money moved
 *   cash   — every money movement that happened in the month, including on
 *            files that belong to other months
 * Internal transfers are reported separately so they never inflate receipts.
 */
create or replace function public.monthly_report(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_month date := coalesce(nullif(p->>'month', '')::date, public.month_start(current_date));
  v_from date := public.month_start(v_month);
  v_to date := (public.month_start(v_month) + interval '1 month - 1 day')::date;
  v_files jsonb;
  v_by_country jsonb;
  v_by_nat jsonb;
  v_cash jsonb;
  v_accounts jsonb;
begin
  v_month := public.month_start(v_month);
  v_from := v_month;
  v_to := (v_month + interval '1 month - 1 day')::date;

  select jsonb_build_object(
      'files_count', count(*),
      'persons', coalesce(sum(f.persons), 0::bigint),
      'selling_usd', coalesce(sum(f.selling_price_usd), 0::numeric),
      'cost_usd', coalesce(sum(f.actual_cost_total), 0::numeric),
      'profit_usd', coalesce(sum(f.selling_price_usd - f.actual_cost_total), 0::numeric),
      'paid_usd', coalesce(sum(f.amount_paid), 0::numeric),
      'remaining_customer_usd', coalesce(sum(greatest(f.selling_price_usd - f.amount_paid, 0)), 0::numeric)::numeric,
      'paid_costs_egp', coalesce(sum(pp.egp_paid), 0::numeric),
      'payables_usd', coalesce(sum(f.actual_cost_total - f.amount_paid), 0::numeric),
      'eg_files', count(*) filter (where f.scope = 'EG'),
      'jo_files', count(*) filter (where f.scope = 'JO'),
      'both_files', count(*) filter (where f.scope = 'BOTH'),
      'visa_files', count(*) filter (where f.file_type = 'visa_only'))
    into v_files
    from public.files f
    left join lateral (
      select coalesce(sum(c.paid_amount * c.exchange_rate), 0::numeric) as egp_paid
        from public.file_costs c
       where c.file_id = f.id and c.is_void = false and c.currency = 'EGP'
    ) pp on true
   where f.status <> 'archived'
     and public.month_start(coalesce(f.arrival_date, f.file_date)) = v_month;

  select coalesce(jsonb_agg(jsonb_build_object(
           'scope', s.scope, 'files', s.n, 'selling_usd', s.sell, 'cost_usd', s.cost,
           'profit_usd', s.sell - s.cost) order by s.scope), '[]'::jsonb)
    into v_by_country
    from (select f.scope, count(*)::int n,
                 coalesce(sum(f.selling_price_usd), 0::numeric) sell,
                 coalesce(sum(f.actual_cost_total), 0::numeric) cost
            from public.files f
           where f.status <> 'archived'
             and public.month_start(coalesce(f.arrival_date, f.file_date)) = v_month
           group by f.scope) s;

  select coalesce(jsonb_agg(jsonb_build_object(
           'nationality', coalesce(n.name_ar, g.nationality, 'غير محدد'),
           'files', g.n, 'persons', g.p, 'selling_usd', g.sell, 'cost_usd', g.cost)
           order by g.n desc), '[]'::jsonb)
    into v_by_nat
    from (select f.nationality, count(*)::int n, coalesce(sum(f.persons), 0::numeric)::int p,
                 coalesce(sum(f.selling_price_usd), 0::numeric) sell,
                 coalesce(sum(f.actual_cost_total), 0::numeric) cost
            from public.files f
           where f.status <> 'archived'
             and public.month_start(coalesce(f.arrival_date, f.file_date)) = v_month
           group by f.nationality) g
    left join public.nationalities n on n.code = g.nationality;

  select jsonb_build_object(
      'receipts_usd', coalesce(sum((x.amount_usd)::numeric) filter (where x.type = 'income'), 0::numeric),
      'supplier_paid_usd', coalesce(sum((x.amount_usd)::numeric) filter (where x.type = 'payment'), 0::numeric),
      'expenses_usd', coalesce(sum((x.amount_usd)::numeric) filter (where x.type = 'expense'), 0::numeric),
      'withdrawals_normal_usd', coalesce(sum((x.amount_usd)::numeric) filter (
         where x.type = 'withdrawal' and coalesce(x.withdrawal_kind, 'normal') = 'normal'), 0::numeric),
      'withdrawals_personal_usd', coalesce(sum((x.amount_usd)::numeric) filter (
         where x.type = 'withdrawal' and x.withdrawal_kind = 'personal'), 0::numeric),
      'transfers_usd', coalesce(sum((x.amount_usd)::numeric) filter (where x.type = 'transfer_out'), 0::numeric),
      'bank_moves_usd', coalesce(sum((x.amount_usd)::numeric) filter (where x.method = 'bank'), 0::numeric),
      'visa_moves_usd', coalesce(sum((x.amount_usd)::numeric) filter (
         where x.treasury_id in (select id from public.treasuries where kind = 'credit')), 0::numeric),
      'jordan_moves_usd', coalesce(sum((x.amount_usd)::numeric) filter (where x.country_code = 'JO'), 0::numeric),
      'eg_moves_usd', coalesce(sum((x.amount_usd)::numeric) filter (where x.country_code = 'EG'), 0::numeric),
      'net_cash_usd', coalesce(sum(x.cash_usd), 0::numeric))
    into v_cash
    from public.transactions x
   where x.is_posted and x.voided_at is null
     and x.tx_date between v_from and v_to
     and x.type <> 'transfer_in';

  select coalesce(jsonb_agg(jsonb_build_object(
           'treasury_id', t.treasury_id, 'name', t.name, 'currency', t.currency,
           'opening', t.opening_balance, 'in', t.money_in, 'out', t.money_out,
           'closing', t.closing_balance) order by t.name, t.currency), '[]'::jsonb)
    into v_accounts
    from public.v_treasury_months t
   where t.month_start = v_month;

  return jsonb_build_object(
    'month', v_month, 'month_end', v_to, 'label', to_char(v_month, 'MM/YYYY'),
    'files', v_files, 'by_country', v_by_country, 'by_nationality', v_by_nat,
    'cash', v_cash, 'accounts', coalesce(v_accounts, '[]'::jsonb),
    'reporting_rate', public.reporting_rate());
end $$;

/**
 * correct_transaction — re-posts a transaction after voiding the original.
 * The 0005 version rebuilt the payload without the country/method/cost fields
 * and used a mixed text/numeric coalesce, which now fails; this restores both.
 */
create or replace function public.correct_transaction(p_id uuid, p jsonb, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t record;
  v_new jsonb;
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
    'amount', coalesce(nullif(p->>'amount', '')::numeric, t.amount),
    'currency', coalesce(p->>'currency', t.currency),
    'exchange_rate', coalesce(nullif(p->>'exchange_rate', '')::numeric, t.exchange_rate),
    'treasury_id', coalesce(p->>'treasury_id', t.treasury_id::text),
    'tx_date', to_char(coalesce(nullif(p->>'tx_date', '')::date, t.tx_date), 'YYYY-MM-DD'),
    'is_paid', coalesce(nullif(p->>'is_paid', '')::boolean, t.is_paid),
    'person_name', coalesce(p->>'person_name', t.person_name),
    'counterparty', coalesce(p->>'counterparty', t.counterparty),
    'country_code', coalesce(p->>'country_code', t.country_code),
    'method', coalesce(p->>'method', t.method),
    'cost_id', coalesce(p->>'cost_id', t.cost_id::text),
    'withdrawal_kind', coalesce(p->>'withdrawal_kind', t.withdrawal_kind),
    'idempotency_key', 'correct:' || p_id::text || ':' || extract(epoch from now())::bigint));
  update public.transactions set reversal_of = p_id
   where id = (v_new->>'id')::uuid and reversal_of is null;
  perform public.audit('transactions', p_id::text, 'correct', to_jsonb(t), v_new);
  return v_new;
end $$;

/**
 * close_check — what the owner must be warned about BEFORE closing a file.
 * Closing never deletes a balance; these are the things that would silently
 * survive the close and surprise someone later.
 */
create or replace function public.close_check(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v record;
begin
  perform public.require_user();
  select * into v from public.v_file_financials where id = p_id;
  if v is null then raise exception 'FILE_NOT_FOUND'; end if;
  return jsonb_build_object(
    'can_close', true,
    'remaining_customer_usd', v.remaining_customer_balance_usd,
    'payables_usd', v.remaining_unpaid_costs_usd,
    'unpaid_cost_count', v.unpaid_cost_count,
    'unrecorded_costs', (v.actual_cost_usd = 0 and v.selling_price_usd > 0),
    'unreviewed_transactions', coalesce((
      select count(*) from public.transactions t
       where t.file_id = p_id and t.is_posted and t.voided_at is null
         and t.country_code is null), 0),
    'payment_status', v.payment_status,
    'warnings', (
      select coalesce(jsonb_agg(w), '[]'::jsonb) from (
        select 'متبقي على العميل ' || to_char(v.remaining_customer_balance_usd, 'FM999999990.00') || ' USD' as w
         where v.remaining_customer_balance_usd > 0.004
        union all
        select 'تكاليف غير مسددة ' || to_char(v.remaining_unpaid_costs_usd, 'FM999999990.00') || ' USD'
         where v.remaining_unpaid_costs_usd > 0.004
        union all
        select 'لا توجد تكاليف مسجلة على الملف' where v.actual_cost_usd = 0 and v.selling_price_usd > 0
      ) x
    ));
end $$;

/**
 * file_detail — the whole file in one payload.
 *
 * 0014 replaces the 0004 version so that:
 *   • `costs` are the real cost LINES (file_costs), which are the only source
 *     of a file's cost — the old expense-transaction rows stay visible in
 *     `transactions` and are no longer reported as costs;
 *   • every transaction carries its country and payment method, so a shared
 *     file shows which country each movement belongs to.
 */
create or replace function public.file_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_file jsonb;
  v_tx jsonb;
  v_costs jsonb;
  v_journal jsonb;
  v_alloc jsonb;
begin
  perform public.require_user();
  select to_jsonb(v) into v_file from public.v_file_financials v where v.id = p_id;
  if v_file is null then raise exception 'FILE_NOT_FOUND'; end if;

  select coalesce(jsonb_agg(t order by t.tx_date, t.tx_no), '[]'::jsonb) into v_tx
    from (
      select tr.id, tr.tx_no, tr.tx_date, tr.type, tr.subtype, tr.category,
             coalesce(nullif(tr.description, ''), fc.name_ar, '') as description,
             tr.amount, tr.currency, tr.exchange_rate, tr.amount_usd, tr.amount_egp,
             tr.is_paid, tr.cash_direction, tr.country_code, tr.method, tr.cost_id,
             tr.withdrawal_kind,
             (case when tr.currency = 'USD' then tr.cash_usd else tr.cash_egp end) as cash_change,
             tr.treasury_id, tw.name as treasury_name,
             tr.person_name, tr.counterparty,
             sum(tr.cash_usd) over (order by tr.tx_date, tr.tx_no
                                    rows between unbounded preceding and current row) as running_usd,
             sum(tr.cash_egp) over (order by tr.tx_date, tr.tx_no
                                    rows between unbounded preceding and current row) as running_egp,
             tr.is_reversal, tr.reversal_of, tr.voided_at, tr.created_at
        from public.transactions tr
        left join public.treasuries tw on tw.id = tr.treasury_id
        left join public.expense_categories fc on fc.code = tr.category
       where tr.file_id = p_id and tr.is_posted and tr.voided_at is null
    ) t;

  -- Same shape as public.file_costs_report so the workspace can use either.
  select coalesce(jsonb_agg(c order by c.created_at), '[]'::jsonb) into v_costs
    from (
      select c.id, c.cost_type, c.country_code, c.supplier, c.amount, c.currency,
             c.exchange_rate, c.amount_usd, c.paid_amount,
             round(c.amount - c.paid_amount, 2) as remaining,
             c.cost_date, c.due_date, c.description, c.status, c.created_at
        from public.file_costs c
       where c.file_id = p_id and c.is_void = false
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
    'file', v_file, 'transactions', v_tx, 'costs', v_costs,
    'journal', v_journal, 'allocations', v_alloc,
    'reporting_rate', public.reporting_rate());
end $$;

/** Per-treasury month roll-up for the treasury page month switcher. */
create or replace function public.treasury_months(p jsonb default '{}'::jsonb)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(x order by x.month_start desc, x.name), '[]'::jsonb) from (
    select t.treasury_id, t.name, t.currency, t.month_start,
           t.opening_balance, t.money_in, t.money_out, t.closing_balance
      from public.v_treasury_months t
     where (nullif(p->>'month', '') is null
            or t.month_start = public.month_start((p->>'month')::date))
  ) x
$$;

/**
 * transfer_funds — money that only changes box, never profit.
 * Writes a linked pair (out of A, into B) of the same amount, in the same
 * currency. A job that is only a balance-sheet movement posts no P&L entry.
 */
create or replace function public.transfer_funds(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_from uuid := (p->>'from_treasury')::uuid;
  v_to uuid := (p->>'to_treasury')::uuid;
  v_amount numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  v_date date := coalesce(nullif(p->>'tx_date', '')::date, current_date);
  v_cur text;
  v_to_cur text;
  v_rate numeric;
  v_pair record;
  v_group uuid := gen_random_uuid();
  v_out uuid;
  v_in uuid;
  v_key text := nullif(p->>'idempotency_key', '');
  v_existing uuid;
begin
  perform public.require_user();
  if v_amount <= 0 then raise exception 'VALIDATION: المبلغ يجب أن يكون أكبر من صفر'; end if;
  if v_from = v_to then raise exception 'VALIDATION: نفس الخانة'; end if;
  select currency into v_cur from public.treasuries where id = v_from;
  select currency into v_to_cur from public.treasuries where id = v_to;
  if v_cur is null or v_to_cur is null then raise exception 'VALIDATION: خانة غير موجودة'; end if;
  if v_cur <> v_to_cur then raise exception 'VALIDATION: التحويل بين عملتين مختلفتين — استخدم تحويل العملة'; end if;
  perform public.assert_period_open(v_date);

  if v_key is not null then
    select id into v_existing from public.transactions where idempotency_key = v_key;
    if v_existing is not null then return jsonb_build_object('duplicate', true, 'id', v_existing); end if;
  end if;

  v_rate := public.resolve_rate(v_date, nullif(p->>'exchange_rate', '')::numeric);
  select * into v_pair from public.money_pair(v_amount, v_cur, v_rate);

  insert into public.transactions (type, description, amount, currency, exchange_rate,
    amount_usd, amount_egp, treasury_id, tx_date, is_paid, is_posted, memo, fx_group,
    created_by, updated_by, idempotency_key)
  values ('transfer_out', coalesce(nullif(p->>'description', ''), 'تحويل بين الخزائن'),
          v_amount, v_cur, v_rate, v_pair.usd, v_pair.egp, v_from, v_date, true, true,
          'transfer', v_group, public.current_user_id(), public.current_user_id(),
          v_key)
  returning id into v_out;

  insert into public.transactions (type, description, amount, currency, exchange_rate,
    amount_usd, amount_egp, treasury_id, tx_date, is_paid, is_posted, memo, fx_group,
    created_by, updated_by)
  values ('transfer_in', coalesce(nullif(p->>'description', ''), 'تحويل بين الخزائن'),
          v_amount, v_cur, v_rate, v_pair.usd, v_pair.egp, v_to, v_date, true, true,
          'transfer', v_group, public.current_user_id(), public.current_user_id())
  returning id into v_in;

  -- Balance-sheet only: debit the receiving box, credit the paying box.
  perform public.post_journal(v_date, coalesce(nullif(p->>'description', ''), 'تحويل بين الخزائن'),
    'transfer', v_group, null, jsonb_build_array(
      jsonb_build_object('account', (select account_code from public.treasuries where id = v_to),
                         'debit', v_pair.usd, 'credit', 0, 'memo', 'تحويل وارد',
                         'orig_amount', v_amount, 'orig_currency', v_cur),
      jsonb_build_object('account', (select account_code from public.treasuries where id = v_from),
                         'debit', 0, 'credit', v_pair.usd, 'memo', 'تحويل صادر',
                         'orig_amount', v_amount, 'orig_currency', v_cur)));

  perform public.audit('transactions', v_out::text, 'transfer', null,
    jsonb_build_object('from', v_from, 'to', v_to, 'amount', v_amount));
  return jsonb_build_object('out', v_out, 'in', v_in, 'fx_group', v_group);
end $$;

/** Regular (non-personal) withdrawal: money out of a box, classified. */
create or replace function public.add_regular_withdrawal(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_res jsonb;
  v_id uuid;
begin
  perform public.require_user();
  v_res := public.add_transaction(p || jsonb_build_object(
    'type', 'withdrawal', 'withdrawal_kind', 'normal'));
  v_id := (v_res->>'id')::uuid;
  update public.transactions
     set withdrawal_kind = 'normal', subtype = coalesce(nullif(p->>'subtype', ''), 'normal')
   where id = v_id;
  perform public.refresh_file_totals((select file_id from public.transactions where id = v_id))
    where (select file_id from public.transactions where id = v_id) is not null;
  return v_res;
end $$;

/** Compact file header for the quick action bar. */
create or replace function public.file_mini(p_id uuid)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(x) from (
    select f.id, f.file_number, f.file_name, f.file_type, f.scope, f.nationality,
           f.persons, f.arrival_date, f.status, f.selling_currency,
           f.selling_price_usd, f.selling_price_egp, f.actual_cost_total, f.amount_paid,
           f.payment_status, f.due_date,
           round(f.selling_price_usd - f.actual_cost_total, 2) as profit_usd,
           round(coalesce((select sum(c.amount_usd) from public.file_costs c
                            where c.file_id = f.id and c.is_void = false
                              and c.country_code = 'EG'), 0), 2) as cost_eg_usd,
           round(coalesce((select sum(c.amount_usd) from public.file_costs c
                            where c.file_id = f.id and c.is_void = false
                              and c.country_code = 'JO'), 0), 2) as cost_jo_usd,
           round(coalesce((select sum(c.paid_amount * case when c.currency = 'USD' then 1 else 1/c.exchange_rate end)
                            from public.file_costs c
                           where c.file_id = f.id and c.is_void = false and c.country_code = 'EG'), 0), 2) as paid_eg_usd,
           round(coalesce((select sum(c.paid_amount * case when c.currency = 'USD' then 1 else 1/c.exchange_rate end)
                            from public.file_costs c
                           where c.file_id = f.id and c.is_void = false and c.country_code = 'JO'), 0), 2) as paid_jo_usd,
           round(coalesce((select sum(x.amount_usd) from public.transactions x
                            where x.file_id = f.id and x.type = 'income'
                              and x.country_code = 'EG' and x.is_posted and x.voided_at is null), 0), 2) as received_eg_usd,
           round(coalesce((select sum(x.amount_usd) from public.transactions x
                            where x.file_id = f.id and x.type = 'income'
                              and x.country_code = 'JO' and x.is_posted and x.voided_at is null), 0), 2) as received_jo_usd
      from public.files f where f.id = p_id
  ) x
$$;

-- --------------------------------------------------------------------------- api ---
-- api() is redefined to route the new entry points; every existing branch is
-- copied verbatim so nothing that works today stops working.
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
    when 'record_receipt'       then public.record_receipt(coalesce(p_payload, '{}'::jsonb))
    when 'add_file_cost'        then public.add_file_cost(coalesce(p_payload, '{}'::jsonb))
    when 'pay_file_cost'        then public.pay_file_cost(coalesce(p_payload, '{}'::jsonb))
    when 'file_costs'           then public.file_costs_report((p_payload->>'file_id')::uuid)
    when 'nationalities_list'   then public.list_nationalities()
    when 'nationality_create'   then public.create_nationality(coalesce(p_payload, '{}'::jsonb))
    when 'file_months'          then public.file_months()
    when 'monthly_report'       then public.monthly_report(coalesce(p_payload, '{}'::jsonb))
    when 'costs_due'            then public.costs_due(coalesce((p_payload->>'days')::int, 7))
    when 'transfer_funds'       then public.transfer_funds(coalesce(p_payload, '{}'::jsonb))
    when 'treasury_months'      then public.treasury_months(coalesce(p_payload, '{}'::jsonb))
    when 'file_mini'            then public.file_mini((p_payload->>'id')::uuid)
    when 'withdrawals_regular'  then public.add_regular_withdrawal(coalesce(p_payload, '{}'::jsonb))
    when 'add_personal_withdrawal' then public.add_personal_withdrawal(coalesce(p_payload, '{}'::jsonb))
    when 'refresh_file_totals'  then to_jsonb(public.refresh_all_file_totals())
    when 'file_transactions'    then public.file_transactions((p_payload->>'file_id')::uuid)
    when 'create_file'          then public.create_file(p_payload)
    when 'create_files_bulk'    then public.create_files_bulk(coalesce(p_payload->'rows', '[]'::jsonb))
    when 'update_file'          then public.update_file((p_payload->>'id')::uuid, p_payload,
                                   nullif(p_payload->>'row_version', '')::int)
    when 'update_files_bulk'    then public.update_files_bulk(coalesce(p_payload->'patches', '[]'::jsonb))
    when 'close_file'           then public.close_file((p_payload->>'id')::uuid)
    when 'close_check'          then public.close_check((p_payload->>'id')::uuid)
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

-- ---------------------------------------------------------------- file view ---
-- The grid, the file page and every report read this one view. It is rebuilt
-- (not replaced) to carry the new file fields, and it keeps every column it had.
drop view if exists public.v_file_financials;
create view public.v_file_financials as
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
  from public.transactions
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
         -- A receipt either landed in a treasury box or went through the bank.
         coalesce(sum(x.amount_usd) filter (where coalesce(x.method, 'cash') = 'bank'), 0)::numeric(18,2) as paid_in_bank_usd,
         coalesce(sum(x.amount_usd) filter (where coalesce(x.method, 'cash') <> 'bank'), 0)::numeric(18,2) as paid_in_treasury_usd
    from public.transactions x
   where x.is_posted and x.voided_at is null and x.type = 'income'
   group by x.file_id
)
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
  f.nationality,
  n.name_ar as nationality_name,
  f.scope,
  f.arrival_date,
  f.persons,
  f.visa_unit_price,
  f.visa_unit_cost,
  public.month_start(coalesce(f.arrival_date, f.file_date)) as month_start,
  f.selling_currency,
  f.selling_price,
  f.selling_rate,
  f.selling_price_usd,
  f.selling_price_egp,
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
  coalesce(r.received_eg_usd, 0)::numeric(18,2) as received_eg_usd,
  coalesce(r.received_jo_usd, 0)::numeric(18,2) as received_jo_usd,
  coalesce(r.paid_in_treasury_usd, 0)::numeric(18,2) as paid_in_treasury_usd,
  coalesce(r.paid_in_bank_usd, 0)::numeric(18,2) as paid_in_bank_usd,
  case when f.invoice_posted_usd <> 0
       then f.invoice_posted_usd else f.selling_price_usd end::numeric(18,2) as revenue_usd,
  case when f.invoice_posted_usd <> 0
       then round(f.invoice_posted_usd * public.reporting_rate(), 2)
       else f.selling_price_egp end::numeric(18,2) as revenue_egp,
  coalesce(k.cost_eg_usd, 0)::numeric(18,2) as cost_eg_usd,
  coalesce(k.cost_jo_usd, 0)::numeric(18,2) as cost_jo_usd,
  coalesce(k.cost_total_usd, 0)::numeric(18,2) as actual_cost_usd,
  coalesce(k.cost_total_usd, 0)::numeric(18,2) as actual_cost_egp,
  coalesce(k.cost_paid_usd, 0)::numeric(18,2) as cost_paid_usd,
  coalesce(t.supplier_paid_usd, 0)::numeric(18,2) as supplier_paid_usd,
  greatest(coalesce(k.cost_total_usd, 0) - coalesce(t.supplier_paid_usd, 0), 0)::numeric(18,2) as remaining_unpaid_costs_usd,
  greatest(coalesce(k.cost_total_usd, 0) - coalesce(t.supplier_paid_usd, 0), 0)::numeric(18,2) as remaining_unpaid_costs_egp,
  coalesce(k.unpaid_cost_count, 0) as unpaid_cost_count,
  coalesce(t.payment_count, 0) as payment_count,
  round(coalesce(f.selling_price_usd, 0) - coalesce(k.cost_total_usd, 0), 2)::numeric(18,2) as actual_profit_usd,
  round(coalesce(f.selling_price_egp, 0) - coalesce(k.cost_total_usd, 0) * public.reporting_rate(), 2)::numeric(18,2) as actual_profit_egp,
  coalesce(f.selling_price_usd, 0)::numeric(18,2) as expected_profit_usd,
  coalesce(f.selling_price_egp, 0)::numeric(18,2) as expected_profit_egp,
  0::numeric(18,2) as cost_deficit_usd,
  0::numeric(18,2) as cost_surplus_usd,
  greatest(round(coalesce(k.cost_total_usd, 0) - coalesce(f.selling_price_usd, 0), 2), 0)::numeric(18,2) as actual_loss_usd,
  greatest(round(coalesce(f.selling_price_usd, 0) - coalesce(t.received_total_usd, 0) + coalesce(t.refunds_usd, 0), 2), 0)::numeric(18,2) as remaining_customer_balance_usd,
  greatest(round(coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0) - coalesce(f.selling_price_usd, 0), 2), 0)::numeric(18,2) as customer_overpayment_usd,
  greatest(round(coalesce(f.selling_price_usd, 0) - coalesce(t.received_total_usd, 0) + coalesce(t.refunds_usd, 0), 2), 0)::numeric(18,2) as collection_deficit_usd,
  greatest(round(coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0) - coalesce(f.selling_price_usd, 0), 2), 0)::numeric(18,2) as collection_surplus_usd,
  round((coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0)) - coalesce(t.spent_total_usd, 0), 2)::numeric(18,2) as net_cash_flow_usd,
  round(coalesce(t.received_total_egp, 0) - coalesce(t.spent_total_egp, 0), 2)::numeric(18,2) as net_cash_flow_egp,
  -- how much cash is stuck in this file right now
  greatest(round(coalesce(t.spent_total_usd, 0) - coalesce(t.received_total_usd, 0), 2), 0)::numeric(18,2) as cash_gap_usd,
  (f.status in ('closed', 'archived', 'completed')) as is_finished,
  (round(coalesce(f.selling_price_usd, 0) - coalesce(k.cost_total_usd, 0), 2) >= 0) as is_profitable,
  (round(coalesce(f.selling_price_usd, 0) - coalesce(k.cost_total_usd, 0), 2) < 0) as is_loss,
  false as is_over_budget,
  false as has_cost_savings,
  (round(coalesce(f.selling_price_usd, 0) - coalesce(t.received_total_usd, 0) + coalesce(t.refunds_usd, 0), 2) > 0.004) as has_customer_balance,
  (round(coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0) - coalesce(f.selling_price_usd, 0), 2) > 0.004) as has_overpayment,
  (coalesce(f.selling_price_usd, 0) > 0 and round(coalesce(t.received_total_usd, 0) - coalesce(t.refunds_usd, 0) - coalesce(f.selling_price_usd, 0), 2) = 0) as is_fully_paid,
  f.payment_status,
  (f.due_date is not null and f.due_date < current_date
   and coalesce(t.received_total_usd, 0) < coalesce(f.selling_price_usd, 0)) as is_late,
  f.closed_at,
  f.created_at,
  f.updated_at,
  f.row_version
from public.files f
left join public.customers c on c.id = f.customer_id
left join public.nationalities n on n.code = f.nationality
left join tx t on t.file_id = f.id
left join costs k on k.file_id = f.id
left join recv r on r.file_id = f.id;

-- files_report gained the new filters (month, nationality, scope, kind).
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

-- Person balances split personal drawings from regular withdrawals, so the
-- owner can see each separately (they are never file costs).
drop view if exists public.v_person_balances;
create view public.v_person_balances as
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
from public.transactions
where is_posted and voided_at is null and person_name is not null and type in ('withdrawal', 'return')
group by lower(btrim(person_name));

-- --------------------------------------------------------------- dashboard ---
-- Same shape as before (the UI depends on it) with the estimated-cost figures
-- replaced by the real ones. Files are counted by their month, money by its
-- own date, so a November file paid in December is reported in both places.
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
      'archived_files', count(*) filter (where f.status = 'archived'),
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
    from public.v_file_financials f
   where f.status <> 'archived'
     and (v_month is null or f.month_start = v_month)
     and (v_from is null or f.file_date >= v_from)
     and (v_to is null or f.file_date <= v_to)
     and (nullif(p->>'customer_id', '') is null or f.customer_id = (p->>'customer_id')::uuid)
     and (nullif(p->>'status', '') is null or f.status = p->>'status');

  -- Only the two main cashiers belong on the dashboard; every other box is
  -- still alive and visible on the treasury page.
  select coalesce(jsonb_agg(j order by j.currency), '[]'::jsonb) into v_treasuries
    from (
      select tb.id, tb.name, tb.currency, tb.opening_balance, tb.current_balance,
             round(case when tb.currency = 'USD' then tb.current_balance
                        else tb.current_balance / v_rate end, 2) as current_balance_usd,
             round(case when tb.currency = 'EGP' then tb.current_balance
                        else tb.current_balance * v_rate end, 2) as current_balance_egp
        from public.v_treasury_balances tb
       where tb.is_active and tb.kind = 'cash'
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
   where is_active and kind = 'cash';

  return jsonb_build_object(
    'totals', v_totals,
    'treasuries', v_treasuries,
    'people', v_people,
    'cash', v_row,
    'month', v_month,
    'reporting_rate', v_rate,
    'generated_at', now());
end $$;

-- =============================================================================
-- add_transaction is the one low-level writer every shortcut funnels through.
-- It gains the country / method / cost / withdrawal-kind fields, keeps its
-- idempotency guard, and treats a personal withdrawal as a drawing (never a
-- file cost).
-- =============================================================================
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
  v_country text := nullif(p->>'country_code', '');
  v_method text := nullif(p->>'method', '');
  v_wd_kind text := nullif(p->>'withdrawal_kind', '');
begin
  perform public.require_user();
  if v_type not in ('income', 'expense', 'cost', 'payment', 'withdrawal', 'return',
                    'refund', 'adjustment', 'transfer_in', 'transfer_out') then
    raise exception 'VALIDATION: نوع الحركة غير صحيح (%)', v_type;
  end if;
  if v_amount <= 0 then raise exception 'VALIDATION: المبلغ يجب أن يكون أكبر من صفر'; end if;
  if v_cur not in ('USD', 'EGP') then raise exception 'VALIDATION: العملة غير صحيحة'; end if;
  if v_country is not null and v_country not in ('EG', 'JO') then
    raise exception 'VALIDATION: الدولة غير صحيحة';
  end if;
  if v_country = 'JO' and v_cur <> 'USD' then
    raise exception 'VALIDATION: الأردن بالدولار فقط';
  end if;
  if v_method is not null and v_method not in ('cash', 'bank') then
    raise exception 'VALIDATION: طريقة الاستلام غير صحيحة';
  end if;
  perform public.assert_period_open(v_date);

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
    if v_wd_kind is not null and v_wd_kind not in ('normal', 'personal') then
      raise exception 'VALIDATION: نوع المسحوبات غير صحيح';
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
    person_name, counterparty, idempotency_key, created_by, updated_by,
    withdrawal_kind, country_code, method, cost_id)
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
    v_key, public.current_user_id(), public.current_user_id(),
    v_wd_kind, v_country, v_method,
    nullif(p->>'cost_id', '')::uuid)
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

-- A personal withdrawal is an owner's drawing: it reduces that person's balance
-- and never becomes a file cost or an operating expense.
create or replace function public.add_personal_withdrawal(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.require_user();
  return public.add_transaction(p || jsonb_build_object(
    'type', 'withdrawal', 'withdrawal_kind', 'personal', 'subtype', 'personal'));
end $$;

-- Dropping cash_direction (to widen its rule) drops the views built on it, so
-- the cash book is rebuilt here exactly as before.

