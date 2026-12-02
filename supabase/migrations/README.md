# Migrations

The repo's migration files are the single source of truth. The app applies any
file that is not yet listed in `public._afa_migrations` on first request
(`migrateSupabase` → `apply_migrations`), and every file is written to be
idempotent so a re-run is safe.

## Why order matters

`0014_accounting_v2.sql` rebuilds the generated cash columns on
`transactions`:

```sql
alter table public.transactions drop column if exists cash_usd cascade;
alter table public.transactions add column cash_usd numeric(18,2) generated always as (...) stored;
```

`drop column ... cascade` also drops **every view built on that column**:
`v_treasury_ledger`, `v_treasury_balances`, `v_treasury_months`,
`v_file_financials` and `v_person_balances`. Each one must be recreated in the
same run, *after* the rebuilt columns exist and *before* anything reads them —
otherwise the migration fails with

```
relation "public.v_treasury_ledger" does not exist
```

and, because a migration runs in one transaction, **nothing** in that file is
committed. `npm run verify` covers this: `src/db/tests/ui-contract.mts` applies
every migration to a fresh PGlite database first, so a missing view cannot reach
a deploy.

## Applying 0014 to an existing project

Apply the file in order, or let the app do it on first boot. After it lands,
`public._afa_migrations` must contain `0014_accounting_v2.sql`. Verify with:

```sql
select count(*) from information_schema.views
 where table_schema = 'public'
   and table_name in ('v_file_financials','v_person_balances','v_treasury_balances',
                      'v_treasury_ledger','v_treasury_months');   -- expect 5

select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('create_file','record_receipt','add_file_cost','pay_file_cost',
                     'transfer_funds','close_check','add_personal_withdrawal',
                     'file_detail','files_report','dashboard_report');  -- expect 10
```

## Rollback

`0014` is additive apart from the generated columns it rebuilds; a pre-migration
snapshot of the live tables is kept in schema `backup`
(`backup.pre_0014_snapshot`).
