-- =============================================================================
-- 0007_seed.sql — Chart of accounts, categories, treasuries, settings, admin.
-- Idempotent: safe to run on a database that already has configuration.
-- =============================================================================

insert into public.accounts (code, name, name_en, type, normal_balance, is_group, sort_order, description) values
  ('1000', 'الأصول', 'Assets', 'asset', 'debit', true, 10, null),
  ('1010', 'خزينة الدولار', 'USD Treasury', 'asset', 'debit', false, 20, null),
  ('1020', 'خزينة الجنيه', 'EGP Treasury', 'asset', 'debit', false, 30, null),
  ('1100', 'مديونية العملاء', 'Accounts Receivable', 'asset', 'debit', false, 40, null),
  ('1300', 'سلف وعُهد الموظفين', 'Employee Advances', 'asset', 'debit', false, 50, null),
  ('2000', 'مستحقات الموردين', 'Accounts Payable', 'liability', 'credit', false, 60, null),
  ('2100', 'ضريبة القيمة المضافة المستحقة', 'VAT Payable', 'liability', 'credit', false, 70, null),
  ('3000', 'حقوق الملكية', 'Equity', 'equity', 'credit', true, 80, null),
  ('3100', 'رأس المال', 'Capital', 'equity', 'credit', false, 90, null),
  ('3200', 'أرباح محتجزة', 'Retained Earnings', 'equity', 'credit', false, 100, null),
  ('3300', 'مسحوبات المالك', 'Owner Drawings', 'equity', 'debit', false, 110, null),
  ('4000', 'إيرادات الملفات', 'File Revenue', 'income', 'credit', false, 120, null),
  ('4950', 'إيرادات أخرى وتسويات', 'Other Income', 'income', 'credit', false, 130, null),
  ('5000', 'التكاليف والمصروفات', 'Costs & Expenses', 'expense', 'debit', true, 140, null),
  ('5100', 'التكاليف المباشرة للملفات', 'Direct File Costs', 'expense', 'debit', false, 150, null),
  ('5200', 'مصروفات تشغيلية', 'Operating Expenses', 'expense', 'debit', false, 160, null),
  ('5300', 'فروق عملة وخسائر', 'FX & Losses', 'expense', 'debit', false, 170, null),
  ('5900', 'تسويات', 'Adjustments', 'expense', 'debit', false, 180, null)
on conflict (code) do nothing;

insert into public.expense_categories (code, name_ar, name_en, kind, account_code, sort_order) values
  ('materials', 'مواد وخامات', 'Materials', 'cost', '5100', 10),
  ('labor', 'عمالة وأجور', 'Labor', 'cost', '5100', 20),
  ('subcontractor', 'مقاول باطن', 'Subcontractor', 'cost', '5100', 30),
  ('transport', 'نقل وشحن', 'Transport', 'cost', '5100', 40),
  ('customs', 'جمارك ورسوم', 'Customs & Fees', 'cost', '5100', 50),
  ('government', 'رسوم حكومية', 'Government Fees', 'cost', '5100', 60),
  ('equipment', 'معدات وأدوات', 'Equipment', 'cost', '5100', 70),
  ('services', 'خدمات خارجية', 'External Services', 'cost', '5100', 80),
  ('salaries', 'رواتب', 'Salaries', 'operating', '5200', 90),
  ('rent', 'إيجار', 'Rent', 'operating', '5200', 100),
  ('utilities', 'كهرباء ومياه', 'Utilities', 'operating', '5200', 110),
  ('admin', 'مصروفات إدارية', 'Administrative', 'operating', '5200', 120),
  ('other_opex', 'مصروفات تشغيلية أخرى', 'Other Operating', 'operating', '5200', 130),
  ('other', 'أخرى', 'Other', 'cost', '5100', 140)
on conflict (code) do nothing;

insert into public.treasuries (name, currency, opening_balance, is_default) values
  ('خزينة الدولار', 'USD', 0, true),
  ('خزينة الجنيه', 'EGP', 0, false)
on conflict do nothing;

insert into public.app_settings (key, value) values
  ('company_name', 'شركتي'),
  ('default_currency', 'USD'),
  ('reporting_currency', 'USD'),
  ('default_egp_per_usd', '50'),
  ('ui_mode', 'simple'),
  ('local_currency', 'EGP'),
  ('row_density', 'compact')
on conflict (key) do nothing;

insert into public.exchange_rates (rate_date, egp_per_usd, source)
values (current_date, coalesce((select value::numeric from public.app_settings where key = 'default_egp_per_usd'), 50), 'seed')
on conflict (rate_date) do nothing;

insert into public.accounting_periods (period_start, period_end, status)
select d::date, (d + interval '1 month - 1 day')::date, 'open'
  from generate_series(date_trunc('month', current_date) - interval '1 month',
                       date_trunc('month', current_date) + interval '1 month', interval '1 month') d
on conflict (period_start) do nothing;
