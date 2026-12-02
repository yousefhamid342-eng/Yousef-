'use client';

import { useMemo, useState } from 'react';
import { useRpc } from '@/lib/client/hooks';
import { downloadExport } from '@/lib/client/api';
import { useApp } from '@/components/app-shell';
import { Badge, Button, Dropdown, Icon, MenuItem, Select, SkeletonRows } from '@/components/ui';
import { MonthNav, monthLabel } from '@/components/month-nav';
import { money, num, monthStart, formatDate } from '@/lib/shared/format';
import { paymentStatusLabel, paymentStatusTone, scopeLabel, txTypeLabel } from '@/lib/shared/labels';

type MonthReport = {
  month: string;
  label: string;
  files: {
    files_count: number; persons: number; selling_usd: number; cost_usd: number;
    profit_usd: number; paid_usd: number; remaining_customer_usd: number;
    payables_usd: number; paid_costs_egp: number;
    eg_files: number; jo_files: number; both_files: number; visa_files: number;
  };
  by_country: { scope: string; files: number; selling_usd: number; cost_usd: number; profit_usd: number }[];
  by_nationality: { nationality: string; files: number; persons: number; selling_usd: number; cost_usd: number }[];
  cash: Record<string, number>;
  accounts: { treasury_id: string; name: string; currency: string; opening: number; in: number; out: number; closing: number }[];
  reporting_rate: number;
};

/**
 * Two separate reports, because the spec draws a hard line between them:
 *   • the file report is by ARRIVAL date (a file belongs to its month)
 *   • the cash-flow report is by TRANSACTION date (money moves when it moves)
 * Internal transfers are shown apart so the cash totals are not inflated.
 */
export default function ReportsPage() {
  const { boot, localCurrency } = useApp();
  const [month, setMonth] = useState<string | null>(monthStart());
  const [scope, setScope] = useState('');
  const [status, setStatus] = useState('');

  const touch = month ?? 'all';
  const monthly = useRpc<MonthReport>('monthly_report', month ? { month } : {}, [touch]);
  const fileMonths = useRpc<{ month_start: string; label: string }[]>('file_months', {}, []);
  const files = useRpc<any>('files_report', {
    month: month ?? undefined, scope: scope || undefined, status: status || undefined,
  }, [touch, scope, status]);

  const r = monthly.data;
  const f = r?.files;
  const c = r?.cash ?? {};
  const rate = Number(r?.reporting_rate ?? boot?.reporting_rate ?? 50);

  // Transfers are a balance-sheet movement: they must not inflate in/out totals.
  const cashIn = Number(c.receipts_usd ?? 0);
  const cashOut = Number(c.supplier_paid_usd ?? 0) + Number(c.expenses_usd ?? 0)
    + Number(c.withdrawals_normal_usd ?? 0) + Number(c.withdrawals_personal_usd ?? 0);
  const netCash = cashIn - cashOut;

  const rows = files.data?.rows ?? [];

  const exportParams = useMemo(() => {
    const p: Record<string, string> = {};
    if (month) p.month = month;
    if (scope) p.scope = scope;
    if (status) p.status = status;
    return p;
  }, [month, scope, status]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">التقارير</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            تقرير الملفات بشهر الوصول · تقرير التدفق النقدي بتاريخ الحركة · التحويلات الداخلية منفصلة.
          </p>
        </div>
        <Dropdown trigger={<Button size="sm" variant="primary"><Icon.download /> تصدير <Icon.chevronDown className="size-3" /></Button>}>
          <MenuItem onClick={() => downloadExport({ kind: 'files', format: 'xlsx', ...exportParams })} icon={<Icon.grid className="size-3.5" />}>الملفات → Excel</MenuItem>
          <MenuItem onClick={() => downloadExport({ kind: 'files', format: 'csv', ...exportParams })} icon={<Icon.file className="size-3.5" />}>الملفات → CSV</MenuItem>
          <MenuItem onClick={() => downloadExport({ kind: 'files', format: 'pdf', ...exportParams })} icon={<Icon.print className="size-3.5" />}>الملفات → PDF</MenuItem>
          <MenuItem onClick={() => downloadExport({ kind: 'dashboard', format: 'xlsx', ...exportParams })} icon={<Icon.chart className="size-3.5" />}>المؤشرات → Excel</MenuItem>
        </Dropdown>
      </div>

      <div className="card flex flex-wrap items-center gap-1.5 p-2">
        <MonthNav value={month} onChange={setMonth} months={fileMonths.data ?? []} />
        <Select value={scope} onChange={(e) => setScope(e.target.value)} className="input-sm w-32">
          <option value="">كل الدول</option>
          <option value="EG">مصر</option>
          <option value="JO">الأردن</option>
          <option value="BOTH">مشترك</option>
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="input-sm w-32">
          <option value="">كل الحالات</option>
          <option value="open">مفتوح</option>
          <option value="completed">مكتمل</option>
          <option value="closed">مقفل</option>
          <option value="archived">مؤرشف</option>
        </Select>
        <span className="ms-auto text-[10px] text-ink-400">
          العملة الأساسية USD · {localCurrency} بسعر {rate.toFixed(2)}
        </span>
      </div>

      {/* ---------------------------------------------- report 1: files --- */}
      <section className="space-y-2">
        <h2 className="text-[12px] font-semibold text-ink-700 dark:text-ink-100">
          تقرير الملفات — {month ? monthLabel(month) : 'كل الفترات'} (بشهر الوصول)
        </h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          <Rep label="عدد الملفات" value={num(f?.files_count ?? 0, { decimals: 0 })} sub={`${num(f?.persons ?? 0, { decimals: 0 })} فرد`} />
          <Rep label="البيع" value={money(f?.selling_usd, 'USD')} />
          <Rep label="التكلفة الفعلية" value={money(f?.cost_usd, 'USD')} tone="loss" />
          <Rep label="الربح" value={money(f?.profit_usd, 'USD')} tone={Number(f?.profit_usd) >= 0 ? 'profit' : 'loss'} />
          <Rep label="محصّل" value={money(f?.paid_usd, 'USD')} />
          <Rep label="متبقي على العملاء" value={money(f?.remaining_customer_usd, 'USD')} tone="due" />
          <Rep label="تكاليف غير مسددة" value={money(f?.payables_usd, 'USD')} tone="due" />
          <Rep label="ملفات مصر" value={num(f?.eg_files ?? 0, { decimals: 0 })} />
          <Rep label="ملفات الأردن" value={num(f?.jo_files ?? 0, { decimals: 0 })} />
          <Rep label="ملفات مشتركة" value={num(f?.both_files ?? 0, { decimals: 0 })} />
          <Rep label="ملفات فيزا" value={num(f?.visa_files ?? 0, { decimals: 0 })} />
          <Rep label="تكاليف مدفوعة (جنيه)" value={money(f?.paid_costs_egp)} sub="بالجنيه كما دُفعت" />
        </div>

        <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
          <section className="card overflow-hidden">
            <Header title="بالدولة" />
            <table className="w-full text-[12px]">
              <thead className="bg-ink-50 text-[10px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
                <tr>
                  <th className="px-2 py-1.5 text-start">الدولة</th>
                  <th className="px-2 py-1.5 text-start">ملفات</th>
                  <th className="px-2 py-1.5 text-start">بيع</th>
                  <th className="px-2 py-1.5 text-start">تكلفة</th>
                  <th className="px-2 py-1.5 text-start">ربح</th>
                </tr>
              </thead>
              <tbody>
                {monthly.loading ? <SkeletonRows rows={3} cols={5} /> : (r?.by_country ?? []).length === 0 ? (
                  <tr><td colSpan={5} className="py-6 text-center text-ink-400">لا ملفات في هذا الشهر.</td></tr>
                ) : (r?.by_country ?? []).map((row) => (
                  <tr key={row.scope} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                    <td className="px-2 py-1.5">{scopeLabel(row.scope)}</td>
                    <td className="num px-2 py-1.5">{row.files}</td>
                    <td className="num px-2 py-1.5">{money(row.selling_usd)}</td>
                    <td className="num px-2 py-1.5">{money(row.cost_usd)}</td>
                    <td className={`num px-2 py-1.5 font-semibold ${row.profit_usd >= 0 ? 'text-[var(--color-profit)]' : 'text-[var(--color-loss)]'}`}>{money(row.profit_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card overflow-hidden">
            <Header title="بالجنسية" />
            <table className="w-full text-[12px]">
              <thead className="bg-ink-50 text-[10px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
                <tr>
                  <th className="px-2 py-1.5 text-start">الجنسية</th>
                  <th className="px-2 py-1.5 text-start">ملفات</th>
                  <th className="px-2 py-1.5 text-start">أفراد</th>
                  <th className="px-2 py-1.5 text-start">بيع</th>
                  <th className="px-2 py-1.5 text-start">تكلفة</th>
                </tr>
              </thead>
              <tbody>
                {monthly.loading ? <SkeletonRows rows={3} cols={5} /> : (r?.by_nationality ?? []).length === 0 ? (
                  <tr><td colSpan={5} className="py-6 text-center text-ink-400">لا بيانات.</td></tr>
                ) : (r?.by_nationality ?? []).map((row) => (
                  <tr key={row.nationality} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                    <td className="px-2 py-1.5">{row.nationality}</td>
                    <td className="num px-2 py-1.5">{row.files}</td>
                    <td className="num px-2 py-1.5">{row.persons}</td>
                    <td className="num px-2 py-1.5">{money(row.selling_usd)}</td>
                    <td className="num px-2 py-1.5">{money(row.cost_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      </section>

      {/* ---------------------------------------- report 2: cash flow --- */}
      <section className="space-y-2">
        <h2 className="text-[12px] font-semibold text-ink-700 dark:text-ink-100">
          تقرير التدفق النقدي — {month ? monthLabel(month) : 'كل الفترات'} (بتاريخ الحركة)
        </h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          <Rep label="مقبوضات" value={money(cashIn, 'USD')} tone="profit" />
          <Rep label="سداد موردين" value={money(c.supplier_paid_usd, 'USD')} tone="loss" />
          <Rep label="مصروفات" value={money(c.expenses_usd, 'USD')} tone="loss" />
          <Rep label="سحوبات عادية" value={money(c.withdrawals_normal_usd, 'USD')} tone="loss" />
          <Rep label="سحوبات شخصية" value={money(c.withdrawals_personal_usd, 'USD')} tone="loss" />
          <Rep label="صافي النقد" value={money(netCash, 'USD')} tone={netCash >= 0 ? 'profit' : 'loss'} />
          <Rep label="حركات بنكية" value={money(c.bank_moves_usd, 'USD')} />
          <Rep label="حركة الفيزا" value={money(c.visa_moves_usd, 'USD')} />
          <Rep label="حركة الأردن" value={money(c.jordan_moves_usd, 'USD')} />
          <Rep label="حركة مصر" value={money(c.eg_moves_usd, 'USD')} />
          <Rep label="صافي حركة الدفتر" value={money(c.net_cash_usd, 'USD')} />
          <Rep label="تحويلات داخلية" value={money(c.transfers_usd, 'USD')} sub="لا تُحتسب إيرادًا أو مصروفًا" />
        </div>

        <section className="card overflow-hidden">
          <Header title="أرصدة الخزائن في الشهر" action={<span className="text-[10px] text-ink-400">الافتتاحي من الشهور السابقة، والختامي يُرحَّل للتالي</span>} />
          <div className="overflow-auto scroll-thin">
            <table className="grid-table w-full text-[12px]">
              <thead>
                <tr>
                  <th>الخزانة</th><th>العملة</th><th>افتتاحي</th><th>داخل</th><th>خارج</th><th>ختامي</th>
                </tr>
              </thead>
              <tbody>
                {monthly.loading ? <SkeletonRows rows={5} cols={6} /> : (r?.accounts ?? []).length === 0 ? (
                  <tr><td colSpan={6} className="py-6 text-center text-ink-400">لا خزائن.</td></tr>
                ) : (r?.accounts ?? []).map((a) => (
                  <tr key={`${a.treasury_id}-${a.name}`}>
                    <td className="font-medium">{a.name}</td>
                    <td><Badge tone={a.currency === 'USD' ? 'profit' : 'due'}>{a.currency}</Badge></td>
                    <td className="num text-ink-500">{money(a.opening)}</td>
                    <td className="num text-[var(--color-profit)]">{money(a.in)}</td>
                    <td className="num text-[var(--color-loss)]">{money(a.out)}</td>
                    <td className="num font-semibold">{money(a.closing)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </section>

      {/* --------------------------------------------- the files grid --- */}
      <section className="card overflow-hidden">
        <Header title={`تفاصيل الملفات (${rows.length})`}
          action={<span className="text-[10px] text-ink-400">انقر رقم الملف للتفاصيل</span>} />
        <div className="max-h-[28rem] overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead>
              <tr>
                <th>رقم</th><th>الملف</th><th>العميل</th><th>الوصول</th><th>الدولة</th>
                <th>البيع USD</th><th>مصر</th><th>الأردن</th><th>التكلفة</th>
                <th>الربح</th><th>رصيد العميل</th><th>غير مسدد</th><th>السداد</th>
              </tr>
            </thead>
            <tbody>
              {files.loading ? <SkeletonRows rows={8} cols={13} /> : rows.length === 0 ? (
                <tr><td colSpan={13} className="py-6 text-center text-ink-400">لا توجد ملفات مطابقة.</td></tr>
              ) : rows.map((row: any) => (
                <tr key={row.id}>
                  <td className="ltr-force">
                    <a href={`/files/${row.id}`} className="font-semibold text-brand-700 dark:text-brand-200">{row.file_number}</a>
                  </td>
                  <td className="max-w-40 truncate">{row.file_name}</td>
                  <td className="max-w-28 truncate">{row.customer_name || '—'}</td>
                  <td className="ltr-force">{formatDate(row.arrival_date ?? row.file_date)}</td>
                  <td className="text-ink-500">{scopeLabel(row.scope)}</td>
                  <td className="num">{money(row.selling_price_usd)}</td>
                  <td className="num text-ink-500">{money(row.cost_eg_usd)}</td>
                  <td className="num text-ink-500">{money(row.cost_jo_usd)}</td>
                  <td className="num">{money(row.actual_cost_usd)}</td>
                  <td className={`num font-semibold ${Number(row.actual_profit_usd) >= 0 ? 'text-[var(--color-profit)]' : 'text-[var(--color-loss)]'}`}>
                    {money(row.actual_profit_usd)}
                  </td>
                  <td className="num">{Number(row.remaining_customer_balance_usd) > 0
                    ? <span className="text-[var(--color-due)]">{money(row.remaining_customer_balance_usd)}</span> : '—'}</td>
                  <td className="num">{Number(row.remaining_unpaid_costs_usd) > 0 ? money(row.remaining_unpaid_costs_usd) : '—'}</td>
                  <td><Badge tone={paymentStatusTone(row.payment_status) as any}>{paymentStatusLabel(row.payment_status)}</Badge></td>
                </tr>
              ))}
            </tbody>
            {files.data?.totals && (
              <tfoot>
                <tr>
                  <td className="bg-ink-100 font-semibold dark:bg-ink-700" colSpan={5}>الإجمالي ({files.data.totals.count})</td>
                  <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(files.data.totals.selling_price_usd)}</td>
                  <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(files.data.totals.cost_eg_usd)}</td>
                  <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(files.data.totals.cost_jo_usd)}</td>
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
        {month ? `شهر ${monthLabel(month)}` : 'كل الفترات'} · {num(f?.files_count ?? 0, { decimals: 0 })} ملف ·
        تحويلات داخلية {money(c.transfers_usd, 'USD')} غير محتسبة في المقبوضات أو المصروفات.
        {' '}{txTypeLabel('transfer_in')} لا تزيد الإيراد و{txTypeLabel('transfer_out')} لا تزيد المصروف.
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
