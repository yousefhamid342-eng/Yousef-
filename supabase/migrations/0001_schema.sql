-- =============================================================================
-- 0001_schema.sql — Advanced File Accounting
-- Authoritative data model. All money is NUMERIC (exact decimal), never float.
-- Base/reporting currency is USD; EGP is the secondary presentation currency.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Clean up any earlier prototype objects (this app was scaffolded previously).
-- ---------------------------------------------------------------------------
drop view if exists public.file_financial_summary cascade;
drop view if exists public.treasury_balances cascade;
drop table if exists public.journal_lines cascade;
drop table if exists public.journal_entries cascade;
drop table if exists public.cost_allocations cascade;
drop table if exists public.transactions cascade;
drop table if exists public.files cascade;
drop table if exists public.auth_sessions cascade;
drop table if exists public.accounting_periods cascade;
drop table if exists public.expense_categories cascade;
drop table if exists public.audit_log cascade;
drop table if exists public.customers cascade;
drop table if exists public.treasuries cascade;
drop table if exists public.accounts cascade;
drop table if exists public.app_users cascade;
drop table if exists public.app_settings cascade;
drop table if exists public.exchange_rates cascade;
drop sequence if exists public.file_number_seq;
drop sequence if exists public.transaction_no_seq;

-- ---------------------------------------------------------------------------
-- Core reference data
-- ---------------------------------------------------------------------------
create table public.app_settings (
  key         text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);

create table public.app_users (
  id             uuid primary key default gen_random_uuid(),
  username       text not null unique,
  pin_hash       text not null,
  display_name   text,
  role           text not null default 'admin' check (role in ('admin', 'accountant', 'viewer')),
  is_active      boolean not null default true,
  must_change_pin boolean not null default false,
  failed_attempts integer not null default 0,
  locked_until   timestamptz,
  last_login_at  timestamptz,
  created_at     timestamptz not null default now()
);

create table public.auth_sessions (
  id          uuid primary key default gen_random_uuid(),
  token_hash  text not null unique,
  user_id     uuid not null references public.app_users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  last_seen_at timestamptz not null default now(),
  user_agent  text
);
create index auth_sessions_user_idx on public.auth_sessions(user_id);
create index auth_sessions_expires_idx on public.auth_sessions(expires_at);

create table public.customers (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  phone       text,
  email       text,
  notes       text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index customers_name_ci_idx on public.customers (lower(btrim(name)));

create table public.accounts (
  id              uuid primary key default gen_random_uuid(),
  code            text not null unique,
  name            text not null,
  name_en         text,
  type            text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
  normal_balance  text not null default 'debit' check (normal_balance in ('debit', 'credit')),
  is_group        boolean not null default false,
  is_active       boolean not null default true,
  sort_order      integer not null default 0,
  description     text,
  created_at      timestamptz not null default now()
);

create table public.treasuries (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  currency         text not null check (currency in ('USD', 'EGP')),
  opening_balance  numeric(18,2) not null default 0,
  is_active        boolean not null default true,
  is_default       boolean not null default false,
  notes            text,
  created_at       timestamptz not null default now()
);

create table public.exchange_rates (
  id           uuid primary key default gen_random_uuid(),
  rate_date    date not null unique,
  egp_per_usd  numeric(18,6) not null check (egp_per_usd > 0),
  source       text,
  created_at   timestamptz not null default now()
);

create table public.expense_categories (
  code         text primary key,
  name_ar      text not null,
  name_en      text not null,
  kind         text not null default 'cost' check (kind in ('cost', 'operating', 'income')),
  account_code text not null,
  sort_order   integer not null default 0,
  is_active    boolean not null default true
);

create table public.accounting_periods (
  id           uuid primary key default gen_random_uuid(),
  period_start date not null unique,
  period_end   date not null,
  status       text not null default 'open' check (status in ('open', 'locked')),
  locked_at    timestamptz,
  locked_by    uuid references public.app_users(id),
  created_at   timestamptz not null default now(),
  check (period_end >= period_start)
);

-- ---------------------------------------------------------------------------
-- Files (jobs). Financial columns are derived from the captured historical
-- rate so a later rate change never rewrites history.
-- ---------------------------------------------------------------------------
create sequence public.file_number_seq start 1001;

create table public.files (
  id                    uuid primary key default gen_random_uuid(),
  file_number           text not null unique,
  file_seq              bigint not null default nextval('public.file_number_seq'),
  file_name             text not null,
  file_type             text not null default 'general',
  customer_id           uuid references public.customers(id),
  customer_name         text,
  file_date             date not null default current_date,

  selling_currency      text not null default 'USD' check (selling_currency in ('USD', 'EGP')),
  selling_price         numeric(18,2) not null default 0 check (selling_price >= 0),
  selling_rate          numeric(18,6) not null check (selling_rate > 0),
  selling_price_usd     numeric(18,2) generated always as (
                          case when selling_currency = 'USD' then selling_price
                               else round(selling_price / selling_rate, 2) end
                        ) stored,
  selling_price_egp     numeric(18,2) generated always as (
                          case when selling_currency = 'EGP' then selling_price
                               else round(selling_price * selling_rate, 2) end
                        ) stored,

  estimated_currency    text not null default 'USD' check (estimated_currency in ('USD', 'EGP')),
  estimated_cost        numeric(18,2) not null default 0 check (estimated_cost >= 0),
  estimated_rate        numeric(18,6) not null check (estimated_rate > 0),
  estimated_cost_usd    numeric(18,2) generated always as (
                          case when estimated_currency = 'USD' then estimated_cost
                               else round(estimated_cost / estimated_rate, 2) end
                        ) stored,
  estimated_cost_egp    numeric(18,2) generated always as (
                          case when estimated_currency = 'EGP' then estimated_cost
                               else round(estimated_cost * estimated_rate, 2) end
                        ) stored,

  -- Optional cash collected at file creation.
  initial_payment_amount   numeric(18,2) not null default 0 check (initial_payment_amount >= 0),
  initial_payment_currency text not null default 'USD' check (initial_payment_currency in ('USD', 'EGP')),
  initial_payment_rate     numeric(18,6),
  initial_payment_treasury uuid references public.treasuries(id),
  initial_payment_posted   boolean not null default false,

  status                text not null default 'open' check (status in ('draft', 'open', 'closed', 'archived')),
  status_before_archive text,
  notes                 text,
  invoice_posted_usd    numeric(18,2) not null default 0,
  closed_at             timestamptz,
  closed_by             uuid references public.app_users(id),
  archived_at           timestamptz,
  row_version           integer not null default 1,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  created_by            uuid references public.app_users(id),
  updated_by            uuid references public.app_users(id)
);
create unique index files_seq_idx on public.files(file_seq);
create index files_status_idx on public.files(status);
create index files_date_idx on public.files(file_date);
create index files_customer_idx on public.files(customer_id);

-- ---------------------------------------------------------------------------
-- Transactions — the immutable cash / cost / revenue ledger.
-- Every row keeps its original amount, currency and historical exchange rate.
-- ---------------------------------------------------------------------------
create table public.transactions (
  id               uuid primary key default gen_random_uuid(),
  tx_no            bigserial unique,
  file_id          uuid references public.files(id),
  customer_id      uuid references public.customers(id),
  type             text not null check (type in
                     ('income', 'expense', 'cost', 'payment', 'withdrawal', 'return', 'exchange', 'refund', 'adjustment')),
  subtype          text,
  category         text,
  description      text,
  amount           numeric(18,2) not null check (amount > 0),
  currency         text not null check (currency in ('USD', 'EGP')),
  exchange_rate    numeric(18,6) not null check (exchange_rate > 0),
  amount_usd       numeric(18,2) not null default 0,
  amount_egp       numeric(18,2) not null default 0,
  treasury_id      uuid not null references public.treasuries(id),
  tx_date          date not null default current_date,
  is_paid          boolean not null default true,
  is_posted        boolean not null default true,
  is_reversal      boolean not null default false,
  reversal_of      uuid references public.transactions(id),
  voided_at        timestamptz,
  voided_by        uuid references public.app_users(id),
  person_name      text,
  counterparty     text,
  fx_group         uuid,
  fx_direction     text check (fx_direction in ('in', 'out')),
  memo             text,
  idempotency_key  text unique,
  entry_group      uuid,
  created_at       timestamptz not null default now(),
  created_by       uuid references public.app_users(id),
  updated_at       timestamptz not null default now(),
  updated_by       uuid references public.app_users(id),

  cash_direction   text generated always as (
    case
      when is_posted is not true then 'none'
      when type in ('income', 'return') then 'in'
      when type in ('expense', 'withdrawal', 'refund', 'payment') then 'out'
      when type = 'cost' then case when is_paid then 'out' else 'none' end
      when type = 'exchange' then coalesce(fx_direction, 'none')
      when type = 'adjustment' then case when subtype = 'in' then 'in'
                                         when subtype = 'out' then 'out' else 'none' end
      else 'none'
    end) stored,
  cash_usd         numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case
      when is_posted is not true then 0
      when type in ('income', 'return') then amount_usd
      when type in ('expense', 'withdrawal', 'refund', 'payment') then -amount_usd
      when type = 'cost' then case when is_paid then -amount_usd else 0 end
      when type = 'exchange' then case fx_direction when 'in' then amount_usd when 'out' then -amount_usd else 0 end
      when type = 'adjustment' then case subtype when 'in' then amount_usd when 'out' then -amount_usd else 0 end
      else 0 end)) stored,
  cash_egp         numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case
      when is_posted is not true then 0
      when type in ('income', 'return') then amount_egp
      when type in ('expense', 'withdrawal', 'refund', 'payment') then -amount_egp
      when type = 'cost' then case when is_paid then -amount_egp else 0 end
      when type = 'exchange' then case fx_direction when 'in' then amount_egp when 'out' then -amount_egp else 0 end
      when type = 'adjustment' then case subtype when 'in' then amount_egp when 'out' then -amount_egp else 0 end
      else 0 end)) stored,
  cost_usd         numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case when is_posted and type in ('expense', 'cost') then amount_usd else 0 end)) stored,
  cost_egp         numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case when is_posted and type in ('expense', 'cost') then amount_egp else 0 end)) stored,
  revenue_usd      numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case when is_posted and type = 'income' then amount_usd
          when is_posted and type = 'refund' then -amount_usd
          else 0 end)) stored,
  payable_usd      numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case when is_posted and type = 'cost' and is_paid = false then amount_usd else 0 end)) stored,
  payable_egp      numeric(18,2) generated always as (
    (case when is_reversal then -1 else 1 end) *
    (case when is_posted and type = 'cost' and is_paid = false then amount_egp else 0 end)) stored
);
create index transactions_file_idx on public.transactions(file_id);
create index transactions_type_idx on public.transactions(type);
create index transactions_date_idx on public.transactions(tx_date);
create index transactions_treasury_idx on public.transactions(treasury_id);
create index transactions_posted_idx on public.transactions(is_posted);
create index transactions_fx_group_idx on public.transactions(fx_group);
create index transactions_person_idx on public.transactions(person_name);

-- Supplier payments allocated against unpaid costs (FIFO).
create table public.cost_allocations (
  id             uuid primary key default gen_random_uuid(),
  cost_tx_id     uuid not null references public.transactions(id),
  payment_tx_id  uuid not null references public.transactions(id),
  amount_usd     numeric(18,2) not null check (amount_usd > 0),
  amount_egp     numeric(18,2) not null check (amount_egp > 0),
  created_at     timestamptz not null default now(),
  unique (cost_tx_id, payment_tx_id)
);
create index cost_alloc_cost_idx on public.cost_allocations(cost_tx_id);
create index cost_alloc_payment_idx on public.cost_allocations(payment_tx_id);

-- ---------------------------------------------------------------------------
-- Double-entry general ledger (generated automatically by the engine).
-- ---------------------------------------------------------------------------
create table public.journal_entries (
  id           uuid primary key default gen_random_uuid(),
  entry_no     bigserial unique,
  entry_date   date not null default current_date,
  memo         text,
  source_type  text not null,
  source_id    uuid,
  file_id      uuid references public.files(id),
  is_reversal  boolean not null default false,
  reversal_of  uuid references public.journal_entries(id),
  period_id    uuid references public.accounting_periods(id),
  created_at   timestamptz not null default now(),
  created_by   uuid references public.app_users(id)
);
create index journal_entries_date_idx on public.journal_entries(entry_date);
create index journal_entries_source_idx on public.journal_entries(source_type, source_id);
create index journal_entries_file_idx on public.journal_entries(file_id);

create table public.journal_lines (
  id            uuid primary key default gen_random_uuid(),
  entry_id      uuid not null references public.journal_entries(id) on delete cascade,
  line_no       integer not null default 1,
  account_code  text not null references public.accounts(code),
  debit         numeric(18,2) not null default 0 check (debit >= 0),
  credit        numeric(18,2) not null default 0 check (credit >= 0),
  memo          text,
  orig_amount   numeric(18,2),
  orig_currency text,
  file_id       uuid references public.files(id),
  check (debit = 0 or credit = 0),
  check (debit > 0 or credit > 0)
);
create index journal_lines_entry_idx on public.journal_lines(entry_id);
create index journal_lines_account_idx on public.journal_lines(account_code);
create index journal_lines_file_idx on public.journal_lines(file_id);

create table public.audit_log (
  id          uuid primary key default gen_random_uuid(),
  table_name  text not null,
  record_id   text,
  action      text not null,
  old_data    jsonb,
  new_data    jsonb,
  user_id     uuid references public.app_users(id),
  request_id  text,
  created_at  timestamptz not null default now()
);
create index audit_log_table_idx on public.audit_log(table_name, record_id);
create index audit_log_created_idx on public.audit_log(created_at desc);
