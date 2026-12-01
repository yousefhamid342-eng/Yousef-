'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRpc } from '@/lib/client/hooks';
import { downloadExport } from '@/lib/client/api';
import { money, moneyCompact, num, formatDate, monthStart, today } from '@/lib/shared/format';
import { txTypeLabel } from '@/lib/shared/labels';
import type { DashboardData, FilesReport } from '@/lib/shared/types';
import { Badge, Button, Icon, ProgressBar, Select, SkeletonRows } from '@/components/ui';
import { useApp } from '@/components/app-shell';
import { DueReminders } from '@/components/due-reminders';
import { BoxesGrid } from '@/components/boxes-panel';

export function DashboardView() {
  const { boot, localCurrency } = useApp();
  const [range, setRange] = useState<'all' | 'month' | 'quarter' | 'year'>('month');

  const filters = useMemo(() => {
    if (range === 'month') return { date_from: monthStart(), date_to: today() };
    if (range === 'quarter') {
      const d = new Date();
      const qs = new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1);
      return { date_from: qs.toISOString().slice(0, 10), date_to: today() };
    }
    if (range === 'year') return { date_from: `${new Date().getFullYear()}-01-01`, date_to: today() };
    return {};
  }, [range]);

  const { data, loading } = useRpc<DashboardData>('dashboard', filters, [range]);
  const files = useRpc<FilesReport>('files_report', { ...filters }, [range]);
  const activity = useRpc<any[]>('recent_activity', { limit: 12 }, []);
  const payables = useRpc<any[]>('open_payables', { limit: 8 }, []);

  const t = data?.totals ?? {};
  const profitPositive = Number(t.net_profit_usd ?? 0) >= 0;

  return (
    <div className="space-y-3">
      <DueReminders days={2} />
      {/* header */}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">لوحة التحكم</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            نظرة شاملة على الملفات والتحصيل والخزينة — {filters.date_from ? `من ${formatDate(filters.date_from)}` : 'كل الفترات'}
            {filters.date_to ? ` إلى ${formatDate(filters.date_to)}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Select value={range} onChange={(e) => setRange(e.target.value as typeof range)} className="input-sm w-32">
            <option value="month">هذا الشهر</option>
            <option value="quarter">هذا الربع</option>
            <option value="year">هذه السنة</option>
            <option value="all">الكل</option>
          </Select>
          <Link href="/files?new=1" className="btn btn-primary btn-sm"><Icon.plus /> ملف جديد</Link>
          <Link href="/reports" className="btn btn-sm"><Icon.chart /> التقارير</Link>
        </div>
      </div>

      {/* headline KPI cards */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-6">
        <Kpi label="إجمالي المبيعات (USD)" value={money(moneyCompact(t.total_sales_usd))} sub={`${money(moneyCompact(t.total_sales_egp))} ${localCurrency}`} icon={<Icon.cash />} />
        <Kpi label="الربح الفعلي" value={moneyCompact(t.net_profit_usd, 'USD')}
          tone={profitPositive ? 'profit' : 'loss'}
          sub={`متوقع: ${moneyCompact(t.total_expected_profit_usd)}`} icon={<Icon.chart />} />
        <Kpi label="مستحق على العملاء" value={moneyCompact(t.outstanding_customer_usd, 'USD')} tone="due"
          sub={`${num(t.profitable_files ?? 0, { decimals: 0 })} رابح / ${num(t.loss_files ?? 0, { decimals: 0 })} خاسر`} icon={<Icon.people />} />
        <Kpi label="تكاليف غير مسددة" value={moneyCompact(t.outstanding_supplier_usd, 'USD')} tone="due"
          sub={`إجمالي التكلفة: ${moneyCompact(t.total_actual_cost_usd)}`} icon={<Icon.receipt />} />
        <Kpi label="رصيد خزينة USD" value={moneyCompact(data?.cash.usd_balance ?? 0)} sub={`مكافئ ${moneyCompact(data?.cash.egp_equivalent ?? 0)} ${localCurrency}`} icon={<Icon.wallet />} />
        <Kpi label="رصيد خزينة EGP" value={moneyCompact(data?.cash.egp_balance ?? 0, 'EGP')} sub={`مكافئ ${moneyCompact(data?.cash.usd_equivalent ?? 0)} USD`} icon={<Icon.wallet />} />
      </div>

      {/* every box on its own card — the request was explicit about this */}
      <section className="card p-3">
        <BoxesGrid />
      </section>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        {/* profit waterfall / cost analysis */}
        <section className="card p-3 xl:col-span-2">
          <SectionTitle title="ملخص الأرباح والتكاليف" icon={<Icon.chart className="size-4" />} />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Analyze label="البيع" value={Number(t.total_sales_usd ?? 0)} max={Number(t.total_sales_usd ?? 1)} color="var(--color-brand-500)" />
            <Analyze label="التكلفة التقديرية" value={Number(t.total_estimated_cost_usd ?? 0)} max={Number(t.total_sales_usd ?? 1)} color="var(--color-ink-300)" />
            <Analyze label="التكلفة الفعلية" value={Number(t.total_actual_cost_usd ?? 0)} max={Number(t.total_sales_usd ?? 1)} color="var(--color-loss)" />
            <Analyze label="وفر التكلفة" value={Number(t.total_cost_savings_usd ?? 0)} max={Number(t.total_estimated_cost_usd ?? 1)} color="var(--color-profit)" />
            <Analyze label="عجز التكلفة" value={Number(t.total_cost_deficit_usd ?? 0)} max={Number(t.total_estimated_cost_usd ?? 1)} color="var(--color-due)" />
            <Analyze label="صافي الربح" value={Number(t.net_profit_usd ?? 0)} max={Number(t.total_sales_usd ?? 1)} color={profitPositive ? 'var(--color-profit)' : 'var(--color-loss)'} signed />
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
            <Mini label="محصّل USD" value={money(t.total_collections_usd)} />
            <Mini label="محصّل EGP" value={money(t.total_collections_egp, 'EGP')} />
            <Mini label="مصروف نقدًا USD" value={money(t.total_spent_usd)} />
            <Mini label="مصروف نقدًا EGP" value={money(t.total_spent_egp, 'EGP')} />
          </div>
        </section>

        {/* status chips + treasury */}
        <section className="card p-3">
          <SectionTitle title="الخزائن" icon={<Icon.wallet className="size-4" />}
            action={<span className="text-[10px] text-ink-400">1 USD = {Number(data?.reporting_rate ?? 50).toFixed(2)} {localCurrency}</span>} />
          <ul className="space-y-1.5">
            {(data?.treasuries ?? []).map((tr) => (
              <li key={tr.id} className="flex items-center justify-between rounded-lg border border-ink-200 px-2.5 py-1.5 dark:border-ink-700">
                <div className="flex items-center gap-2">
                  <span className={`grid size-7 place-items-center rounded-md text-[10px] font-bold ${tr.currency === 'USD' ? 'bg-brand-100 text-brand-700 dark:bg-brand-900 dark:text-brand-100' : 'bg-[color-mix(in_oklab,var(--color-due)_12%,transparent)] text-[var(--color-due)]'}`}>
                    {tr.currency}
                  </span>
                  <div>
                    <div className="text-[12px] font-medium text-ink-800 dark:text-ink-100">{tr.name}</div>
                    <div className="text-[10px] text-ink-400">حركة: {money(tr.net_movement, tr.currency)}</div>
                  </div>
                </div>
                <div className="text-end">
                  <div className="num text-[13px] font-semibold text-ink-900 dark:text-white">{money(tr.current_balance)}</div>
                  <div className="num text-[10px] text-ink-400">
                    {tr.currency === 'USD' ? `≈ ${money(tr.current_balance_egp)} ${localCurrency}` : `≈ ${money(tr.current_balance_usd)} USD`}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <Link href="/treasury" className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-brand-700 dark:text-brand-200">
            إدارة الخزينة <Icon.arrowLeft className="size-3.5" />
          </Link>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* recent activity */}
        <section className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-ink-200 px-3 py-2 dark:border-ink-700">
            <SectionTitle title="أحدث الحركات" icon={<Icon.receipt className="size-4" />} />
            <Link href="/transactions" className="text-[11px] font-medium text-brand-700 dark:text-brand-200">عرض الكل</Link>
          </div>
          <div className="max-h-72 overflow-auto scroll-thin">
            <table className="w-full text-[12px]">
              <tbody>
                {activity.loading ? (
                  <SkeletonRows rows={5} cols={4} />
                ) : (activity.data ?? []).length === 0 ? (
                  <tr><td className="p-6 text-center text-[12px] text-ink-400">لا توجد حركات بعد</td></tr>
                ) : (
                  (activity.data ?? []).map((a) => (
                    <tr key={a.id} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                      <td className="px-3 py-1.5">
                        <div className="font-medium text-ink-800 dark:text-ink-100">{a.description || txTypeLabel(a.type)}</div>
                        <div className="text-[10px] text-ink-400">
                          {formatDate(a.tx_date)} · {a.file_number ?? 'خزينة عامة'} · {txTypeLabel(a.type)}
                        </div>
                      </td>
                      <td className={`num px-3 py-1.5 text-end font-semibold ${['income', 'return'].includes(a.type) ? 'text-[var(--color-profit)]' : 'text-ink-700 dark:text-ink-200'}`}>
                        {money(a.amount, a.currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* open payables */}
        <section className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-ink-200 px-3 py-2 dark:border-ink-700">
            <SectionTitle title="تكاليف تحتاج سدادًا" icon={<Icon.warning className="size-4" />} />
            <Link href="/transactions?tab=payables" className="text-[11px] font-medium text-brand-700 dark:text-brand-200">سداد</Link>
          </div>
          <div className="max-h-72 overflow-auto scroll-thin">
            <table className="w-full text-[12px]">
              <tbody>
                {payables.loading ? (
                  <SkeletonRows rows={4} cols={3} />
                ) : (payables.data ?? []).length === 0 ? (
                  <tr><td className="p-6 text-center text-[12px] text-ink-400">لا توجد تكاليف غير مسددة 🎉</td></tr>
                ) : (
                  (payables.data ?? []).map((p) => (
                    <tr key={p.cost_id} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                      <td className="px-3 py-1.5">
                        <div className="font-medium text-ink-800 dark:text-ink-100">{p.supplier}</div>
                        <div className="text-[10px] text-ink-400">
                          {p.file_number} · {formatDate(p.tx_date)}
                        </div>
                      </td>
                      <td className="num px-3 py-1.5 text-end font-semibold text-[var(--color-due)]">
                        {money(p.unpaid_usd, 'USD')}
                      </td>
                      <td className="px-3 py-1.5 text-end">
                        <Link href={`/files/${p.file_id}?pay=${p.cost_id}`} className="btn btn-xs">سداد</Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* people / withdrawals */}
      {(data?.people ?? []).length > 0 && (
        <section className="card p-3">
          <div className="flex items-center justify-between">
            <SectionTitle title="السحوبات الشخصية" icon={<Icon.people className="size-4" />} />
            <div className="flex gap-1">
              <Button size="xs" variant="ghost" onClick={() => downloadExport({ kind: 'dashboard', format: 'xlsx' })}>
                <Icon.download className="size-3.5" /> تصدير
              </Button>
              <Link href="/withdrawals" className="btn btn-xs">إدارة</Link>
            </div>
          </div>
          <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
            {data!.people.map((p) => (
              <div key={p.person_name} className="rounded-lg border border-ink-200 px-2.5 py-1.5 dark:border-ink-700">
                <div className="text-[12px] font-semibold text-ink-800 dark:text-ink-100">{p.person_name}</div>
                <div className="mt-0.5 flex items-center justify-between text-[11px]">
                  <span className="text-ink-400">USD</span>
                  <span className="num font-medium">{money(p.net_usd)}</span>
                </div>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-ink-400">{localCurrency}</span>
                  <span className="num font-medium">{money(p.net_egp)}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* all-files snapshot (mini grid) */}
      <section className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-ink-200 px-3 py-2 dark:border-ink-700">
          <SectionTitle title="أحدث الملفات" icon={<Icon.grid className="size-4" />} />
          <Link href="/files" className="text-[11px] font-medium text-brand-700 dark:text-brand-200">كل الملفات</Link>
        </div>
        <div className="overflow-auto scroll-thin">
          <table className="w-full text-[12px]">
            <thead className="bg-ink-50 text-[10px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
              <tr>
                <th className="px-2 py-1.5 text-start">الملف</th>
                <th className="px-2 py-1.5 text-start">العميل</th>
                <th className="px-2 py-1.5 text-start">البيع USD</th>
                <th className="px-2 py-1.5 text-start">التكلفة الفعلية</th>
                <th className="px-2 py-1.5 text-start">الربح</th>
                <th className="px-2 py-1.5 text-start">مستحق</th>
                <th className="px-2 py-1.5 text-start">الحالة</th>
              </tr>
            </thead>
            <tbody>
              {files.loading ? (
                <SkeletonRows rows={5} cols={7} />
              ) : (files.data?.rows ?? []).slice(0, 8).map((f) => (
                <tr key={f.id} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                  <td className="px-2 py-1.5">
                    <Link href={`/files/${f.id}`} className="font-medium text-brand-700 dark:text-brand-200 ltr-force">{f.file_number}</Link>
                    <span className="ms-1.5 text-ink-500">{f.file_name}</span>
                  </td>
                  <td className="px-2 py-1.5 text-ink-600 dark:text-ink-300">{f.customer_name || '—'}</td>
                  <td className="num px-2 py-1.5">{money(f.selling_price_usd)}</td>
                  <td className="num px-2 py-1.5">{money(f.actual_cost_usd)}</td>
                  <td className={`num px-2 py-1.5 font-semibold ${f.actual_profit_usd >= 0 ? 'text-[var(--color-profit)]' : 'text-[var(--color-loss)]'}`}>
                    {money(f.actual_profit_usd)}
                  </td>
                  <td className="num px-2 py-1.5">{f.remaining_customer_balance_usd > 0 ? <span className="text-[var(--color-due)]">{money(f.remaining_customer_balance_usd)}</span> : '—'}</td>
                  <td className="px-2 py-1.5">
                    <Badge tone={f.status === 'archived' ? 'archived' : f.actual_profit_usd < 0 ? 'loss' : f.remaining_customer_balance_usd > 0 ? 'due' : 'profit'}>
                      {f.status === 'archived' ? 'مؤرشف' : f.actual_profit_usd < 0 ? 'خاسر' : f.remaining_customer_balance_usd > 0 ? 'مستحق' : 'رابح'}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Kpi({ label, value, sub, tone, icon }: {
  label: string; value: string; sub?: string; tone?: 'profit' | 'loss' | 'due'; icon?: React.ReactNode;
}) {
  const color = tone === 'profit' ? 'text-[var(--color-profit)]' : tone === 'loss' ? 'text-[var(--color-loss)]' : tone === 'due' ? 'text-[var(--color-due)]' : 'text-ink-900 dark:text-white';
  return (
    <div className="card px-2.5 py-2">
      <div className="flex items-center gap-1 text-[10px] text-ink-400">
        <span className="text-ink-300 dark:text-ink-400">{icon}</span>
        <span className="truncate">{label}</span>
      </div>
      <div className={`num mt-0.5 text-[15px] font-bold ${color}`}>{value}</div>
      {sub && <div className="num truncate text-[10px] text-ink-400">{sub}</div>}
    </div>
  );
}

function SectionTitle({ title, icon, action }: { title: string; icon?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink-700 dark:text-ink-100">
      <span className="text-brand-600 dark:text-brand-300">{icon}</span>
      {title}
      {action && <span className="ms-auto font-normal">{action}</span>}
    </div>
  );
}

function Analyze({ label, value, max, color, signed }: { label: string; value: number; max: number; color: string; signed?: boolean }) {
  const pct = max > 0 ? Math.min(100, (Math.abs(value) / Math.abs(max)) * 100) : 0;
  return (
    <div className="rounded-lg border border-ink-200 px-2 py-1.5 dark:border-ink-700">
      <div className="flex items-center justify-between text-[10px] text-ink-500 dark:text-ink-300">
        <span>{label}</span>
        <span className="num font-semibold text-ink-800 dark:text-ink-100">{money(value)}</span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-ink-100 dark:bg-ink-900">
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-ink-50 px-2 py-1 dark:bg-ink-900">
      <div className="text-[10px] text-ink-400">{label}</div>
      <div className="num text-[12px] font-semibold text-ink-800 dark:text-ink-100">{value}</div>
    </div>
  );
}
