'use client';

import { useState } from 'react';
import { useRpc } from '@/lib/client/hooks';
import { downloadExport } from '@/lib/client/api';
import { useApp } from '@/components/app-shell';
import { Badge, Button, Dropdown, Icon, Input, MenuItem, Select, SkeletonRows } from '@/components/ui';
import { money, num, monthStart, today, formatDate } from '@/lib/shared/format';
import { txTypeLabel } from '@/lib/shared/labels';

type Range = { from: string; to: string };

const PRESETS: { key: string; label: string }[] = [
  { key: 'month', label: 'هذا الشهر' },
  { key: 'quarter', label: 'هذا الربع' },
  { key: 'year', label: 'هذه السنة' },
  { key: 'all', label: 'كل الفترات' },
];

export default function ReportsPage() {
  const { boot, localCurrency } = useApp();
  const [preset, setPreset] = useState('month');
  const [range, setRange] = useState<Range>({ from: monthStart(), to: today() });
  const [customerId, setCustomerId] = useState('');
  const [status, setStatus] = useState('');

  function applyPreset(p: string) {
    setPreset(p);
    if (p === 'month') setRange({ from: monthStart(), to: today() });
    else if (p === 'quarter') {
      const d = new Date();
      const qs = new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1);
      setRange({ from: qs.toISOString().slice(0, 10), to: today() });
    } else if (p === 'year') setRange({ from: `${new Date().getFullYear()}-01-01`, to: today() });
    else setRange({ from: '', to: '' });
  }

  const fin = useRpc<any>('financial_report', { date_from: range.from || null, date_to: range.to || null }, [range.from, range.to]);
  const dash = useRpc<any>('dashboard', { date_from: range.from || null, date_to: range.to || null, customer_id: customerId || null, status: status || null }, [range.from, range.to, customerId, status]);
  const files = useRpc<any>('files_report', { date_from: range.from || null, date_to: range.to || null, customer_id: customerId || null, status: status || null }, [range.from, range.to, customerId, status]);

  const t = dash.data?.totals ?? {};
  const f = fin.data ?? {};

  function exportAs(kind: string, format: string) {
    const params: Record<string, string> = { kind, format };
    if (range.from) params.date_from = range.from;
    if (range.to) params.date_to = range.to;
    if (customerId) params.customer_id = customerId;
    if (status) params.status = status;
    downloadExport(params);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">التقارير</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            كل الأرقام تُحسب على الخادم بقيم عشرية دقيقة — وتُصدَّر بنفس الأرقام.
          </p>
        </div>
        <Dropdown trigger={<Button size="sm" variant="primary"><Icon.download /> تصدير التقرير <Icon.chevronDown className="size-3" /></Button>}>
          <MenuItem onClick={() => exportAs('files', 'xlsx')} icon={<Icon.grid className="size-3.5" />}>ملفات → Excel</MenuItem>
          <MenuItem onClick={() => exportAs('files', 'csv')} icon={<Icon.file className="size-3.5" />}>ملفات → CSV</MenuItem>
          <MenuItem onClick={() => exportAs('files', 'json')} icon={<Icon.clipboard className="size-3.5" />}>ملفات → JSON</MenuItem>
          <MenuItem onClick={() => exportAs('dashboard', 'xlsx')} icon={<Icon.chart className="size-3.5" />}>مؤشرات → Excel</MenuItem>
          <MenuItem onClick={() => exportAs('dashboard', 'pdf')} icon={<Icon.print className="size-3.5" />}>مؤشرات → PDF</MenuItem>
        </Dropdown>
      </div>

      <div className="card flex flex-wrap items-center gap-1.5 p-2">
        <div className="flex gap-0.5 rounded-lg bg-ink-100 p-0.5 dark:bg-ink-900">
          {PRESETS.map((p) => (
            <button key={p.key} onClick={() => applyPreset(p.key)}
              className={`rounded-md px-2 py-1 text-[11px] font-medium ${preset === p.key ? 'bg-white text-brand-700 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500'}`}>
              {p.label}
            </button>
          ))}
        </div>
        <Input type="date" value={range.from} onChange={(e) => { setRange((r) => ({ ...r, from: e.target.value })); setPreset('custom'); }} className="input-sm w-36" />
        <Input type="date" value={range.to} onChange={(e) => { setRange((r) => ({ ...r, to: e.target.value })); setPreset('custom'); }} className="input-sm w-36" />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="input-sm w-32">
          <option value="">كل الحالات</option>
          <option value="open">مفتوح</option>
          <option value="closed">مقفل</option>
          <option value="archived">مؤرشف</option>
        </Select>
        <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)} className="input-sm w-40">
          <option value="">كل العملاء</option>
          {(boot?.customers ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
        <span className="ms-auto text-[10px] text-ink-400">
          العملة الأساسية USD · {localCurrency} بسعر {Number(boot?.reporting_rate ?? 50).toFixed(2)}
        </span>
      </div>

      {/* summary grid */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        <Rep label="إجمالي المبيعات" value={money(t.total_sales_usd, 'USD')} sub={money(t.total_sales_egp, 'EGP')} />
        <Rep label="التكلفة التقديرية" value={money(t.total_estimated_cost_usd, 'USD')} sub={money(t.total_estimated_cost_egp, 'EGP')} />
        <Rep label="التكلفة الفعلية" value={money(t.total_actual_cost_usd, 'USD')} tone="loss" sub={money(t.total_actual_cost_egp, 'EGP')} />
        <Rep label="المصروف نقدًا USD" value={money(t.total_spent_usd)} sub={`EGP ${money(t.total_spent_egp)}`} />
        <Rep label="التحصيل USD" value={money(t.total_collections_usd)} sub={`EGP ${money(t.total_collections_egp)}`} />
        <Rep label="صافي الربح" value={money(t.net_profit_usd, 'USD')} tone={Number(t.net_profit_usd) >= 0 ? 'profit' : 'loss'}
          sub={`أرباح ${money(t.total_profit_usd)} / خسائر ${money(t.total_loss_usd)}`} />
        <Rep label="عجز التكلفة" value={money(t.total_cost_deficit_usd)} tone="loss" />
        <Rep label="وفر التكلفة" value={money(t.total_cost_savings_usd)} tone="profit" />
        <Rep label="مستحق على العملاء" value={money(t.outstanding_customer_usd)} tone="due" sub={`زيادة سداد ${money(t.customer_overpayment_usd)}`} />
        <Rep label="مستحق للموردين" value={money(t.outstanding_supplier_usd)} tone="due" />
        <Rep label="رصيد خزينة USD" value={money(dash.data?.cash.usd_balance)} />
        <Rep label="رصيد خزينة EGP" value={money(dash.data?.cash.egp_balance, 'EGP')} sub={`مكافئ ${money(dash.data?.cash.usd_equivalent)} USD`} />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <section className="card overflow-hidden">
          <Header title="الحركة حسب النوع" />
          <table className="w-full text-[12px]">
            <thead className="bg-ink-50 text-[10px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
              <tr><th className="px-2 py-1.5 text-start">النوع</th><th className="px-2 py-1.5 text-start">عدد</th><th className="px-2 py-1.5 text-start">USD</th><th className="px-2 py-1.5 text-start">EGP</th><th className="px-2 py-1.5 text-start">مكافئ USD</th></tr>
            </thead>
            <tbody>
              {fin.loading ? <SkeletonRows rows={5} cols={5} /> : (f.by_type ?? []).map((r: any) => (
                <tr key={r.type} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                  <td className="px-2 py-1.5">{txTypeLabel(r.type)}</td>
                  <td className="num px-2 py-1.5">{r.cnt}</td>
                  <td className="num px-2 py-1.5">{money(r.amount_usd)}</td>
                  <td className="num px-2 py-1.5">{money(r.amount_egp)}</td>
                  <td className="num px-2 py-1.5 font-medium">{money(r.equivalent_usd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="card overflow-hidden">
          <Header title="التدفق الشهري" />
          <table className="w-full text-[12px]">
            <thead className="bg-ink-50 text-[10px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
              <tr><th className="px-2 py-1.5 text-start">الشهر</th><th className="px-2 py-1.5 text-start">إيراد USD</th><th className="px-2 py-1.5 text-start">مصروف USD</th><th className="px-2 py-1.5 text-start">صافي USD</th><th className="px-2 py-1.5 text-start">صافي EGP</th></tr>
            </thead>
            <tbody>
              {fin.loading ? <SkeletonRows rows={5} cols={5} /> : (f.by_month ?? []).length === 0 ? (
                <tr><td colSpan={5} className="py-6 text-center text-ink-400">لا توجد بيانات في الفترة.</td></tr>
              ) : (f.by_month ?? []).map((m: any) => (
                <tr key={m.month} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                  <td className="ltr-force px-2 py-1.5">{m.month}</td>
                  <td className="num px-2 py-1.5 text-[var(--color-profit)]">{money(m.income_usd)}</td>
                  <td className="num px-2 py-1.5 text-[var(--color-loss)]">{money(m.expense_usd)}</td>
                  <td className={`num px-2 py-1.5 font-semibold ${Number(m.net_usd) >= 0 ? 'text-[var(--color-profit)]' : 'text-[var(--color-loss)]'}`}>{money(m.net_usd)}</td>
                  <td className="num px-2 py-1.5">{money(m.net_egp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <section className="card overflow-hidden">
        <Header title={`تحليل الملفات (${files.data?.rows?.length ?? 0})`}
          action={<span className="text-[10px] text-ink-400">انقر رقم الملف للتفاصيل</span>} />
        <div className="max-h-[28rem] overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead>
              <tr>
                <th>رقم</th><th>الملف</th><th>العميل</th><th>التاريخ</th><th>البيع USD</th><th>التكلفة الفعلية</th>
                <th>الربح</th><th>رصيد العميل</th><th>غير مسدد</th><th>الحالة</th>
              </tr>
            </thead>
            <tbody>
              {files.loading ? <SkeletonRows rows={8} cols={10} /> : (files.data?.rows ?? []).length === 0 ? (
                <tr><td colSpan={10} className="py-6 text-center text-ink-400">لا توجد ملفات مطابقة.</td></tr>
              ) : (files.data?.rows ?? []).map((r: any) => (
                <tr key={r.id}>
                  <td className="ltr-force"><a href={`/files/${r.id}`} className="font-semibold text-brand-700 dark:text-brand-200">{r.file_number}</a></td>
                  <td className="max-w-48 truncate">{r.file_name}</td>
                  <td className="max-w-32 truncate">{r.customer_name || '—'}</td>
                  <td className="ltr-force">{formatDate(r.file_date)}</td>
                  <td className="num">{money(r.selling_price_usd)}</td>
                  <td className="num">{money(r.actual_cost_usd)}</td>
                  <td className={`num font-semibold ${Number(r.actual_profit_usd) >= 0 ? 'text-[var(--color-profit)]' : 'text-[var(--color-loss)]'}`}>{money(r.actual_profit_usd)}</td>
                  <td className="num">{Number(r.remaining_customer_balance_usd) > 0 ? <span className="text-[var(--color-due)]">{money(r.remaining_customer_balance_usd)}</span> : '—'}</td>
                  <td className="num">{Number(r.remaining_unpaid_costs_usd) > 0 ? money(r.remaining_unpaid_costs_usd) : '—'}</td>
                  <td><Badge tone={r.status === 'archived' ? 'archived' : r.status === 'closed' ? 'paid' : 'neutral'}>{r.status === 'open' ? 'مفتوح' : r.status === 'closed' ? 'مقفل' : 'مؤرشف'}</Badge></td>
                </tr>
              ))}
            </tbody>
            {files.data?.totals && (
              <tfoot>
                <tr>
                  <td className="bg-ink-100 font-semibold dark:bg-ink-700" colSpan={4}>الإجمالي ({files.data.totals.count})</td>
                  <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(files.data.totals.selling_price_usd)}</td>
                  <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(files.data.totals.actual_cost_usd)}</td>
                  <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(files.data.totals.actual_profit_usd)}</td>
                  <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(files.data.totals.remaining_customer_balance_usd)}</td>
                  <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(files.data.totals.remaining_unpaid_costs_usd)}</td>
                  <td className="bg-ink-100 dark:bg-ink-700" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      <p className="text-[10px] text-ink-400">
        الفترة: {range.from ? formatDate(range.from) : 'البداية'} → {range.to ? formatDate(range.to) : 'اليوم'} ·
        الحساب: {num(t.files_count ?? 0, { decimals: 0 })} ملف · رابح {t.profitable_files ?? 0} · خاسر {t.loss_files ?? 0} · تجاوز الميزانية {t.over_budget_files ?? 0}
      </p>
    </div>
  );
}

function Rep({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'profit' | 'loss' | 'due' }) {
  const color = tone === 'profit' ? 'text-[var(--color-profit)]' : tone === 'loss' ? 'text-[var(--color-loss)]' : tone === 'due' ? 'text-[var(--color-due)]' : 'text-ink-900 dark:text-white';
  return (
    <div className="card px-2.5 py-2">
      <div className="truncate text-[10px] text-ink-400">{label}</div>
      <div className={`num text-[13px] font-bold ${color}`}>{value}</div>
      {sub && <div className="num truncate text-[10px] text-ink-400">{sub}</div>}
    </div>
  );
}

function Header({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between border-b border-ink-200 px-2.5 py-1.5 dark:border-ink-700">
      <h2 className="text-[12px] font-semibold text-ink-700 dark:text-ink-100">{title}</h2>
      {action}
    </div>
  );
}
