'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { rpc, downloadExport } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { useApp } from '@/components/app-shell';
import { Badge, Button, ConfirmDialog, Icon, Input, Modal, Select, SkeletonRows, Tip } from '@/components/ui';
import { TransactionForm, type TxKind } from '@/components/transaction-form';
import { money, num, formatDate, formatDateTime, parseAmount, today, statusLabel } from '@/lib/shared/format';
import { txTypeLabel } from '@/lib/shared/labels';
import type { FileDetail, FileRow } from '@/lib/shared/types';

type Tab = 'transactions' | 'costs' | 'journal' | 'statement';

export function FileWorkspace({ fileId, add, pay, edit }: { fileId: string; add?: string; pay?: string; edit?: boolean }) {
  const { boot } = useApp();
  const router = useRouter();
  const { data, loading, refresh } = useRpc<FileDetail>('file_detail', { id: fileId }, [fileId]);
  const [tab, setTab] = useState<Tab>('transactions');
  const [formKind, setFormKind] = useState<TxKind | null>(
    add === 'income' ? 'income' : add === 'expense' ? 'expense' : add === 'cost' ? 'cost' : null,
  );
  const [editOpen, setEditOpen] = useState(!!edit);
  const [payTarget, setPayTarget] = useState<string | null>(pay ?? null);
  const [voidTarget, setVoidTarget] = useState<any | null>(null);
  const [closing, setClosing] = useState(false);
  const [deleting, setDeleting] = useState<{ canDelete: boolean; reason: string | null; transactions: number } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const file = data?.file;
  const cats = boot?.categories ?? [];
  const treasuries = boot?.treasuries ?? [];

  const sparkline = useMemo(() => {
    if (!data?.transactions?.length) return null;
    const last = data.transactions[data.transactions.length - 1];
    return { min: Math.min(0, ...data.transactions.map((t) => Number(t.running_usd ?? 0))), max: Math.max(1, ...data.transactions.map((t) => Number(t.running_usd ?? 0))), last };
  }, [data]);

  if (loading && !data) {
    return (
      <div className="space-y-3">
        <div className="skeleton h-8 w-64" />
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => <div key={i} className="skeleton h-16" />)}
        </div>
        <div className="skeleton h-64" />
      </div>
    );
  }

  if (!file) {
    return (
      <div className="card p-8 text-center text-sm text-ink-500">
        الملف غير موجود.{' '}
        <Link href="/files" className="text-brand-700 underline">العودة للملفات</Link>
      </div>
    );
  }

  const statusTone = file.status === 'archived' ? 'archived' : file.actual_profit_usd < 0 ? 'loss' : file.remaining_customer_balance_usd > 0 ? 'due' : 'profit';
  const statusText = file.status === 'archived' ? 'مؤرشف' : file.actual_profit_usd < 0 ? 'خاسر' : file.remaining_customer_balance_usd > 0 ? 'مستحق على العميل' : 'رابح/مسدد';

  const afterSave = () => {
    setFormKind(null);
    setPayTarget(null);
    void refresh();
    pushToast('success', 'تم الترحيل بنجاح', 'تم تحديث الخزينة والقيود والتقارير تلقائيًا');
  };

  const doVoid = async () => {
    if (!voidTarget) return;
    try {
      await rpc('void_transaction', { id: voidTarget.id, reason: 'إلغاء من صفحة الملف' });
      pushToast('success', 'تم إلغاء الحركة', 'أُنشئ قيد عكسي مرتبط للحفاظ على الأثر');
      setVoidTarget(null);
      void refresh();
    } catch (e) {
      pushToast('error', 'تعذر الإلغاء', (e as Error).message);
    }
  };

  // Ask the database first: a file with financial activity may only be archived,
  // and we want to say so before the user confirms anything.
  const askDelete = async () => {
    try {
      const guard = await rpc<{ can_delete: boolean; reason: string | null; transaction_count: number }>(
        'file_delete_guard',
        { id: file.id },
      );
      setDeleting({
        canDelete: guard.can_delete,
        reason: guard.reason,
        transactions: guard.transaction_count,
      });
    } catch (e) {
      pushToast('error', 'تعذر فحص الملف', (e as Error).message);
    }
  };

  const doDelete = async () => {
    setDeleteBusy(true);
    try {
      await rpc('delete_file', { id: file.id });
      pushToast('success', 'تم حذف الملف');
      router.push('/files');
    } catch (e) {
      pushToast('error', 'تعذر حذف الملف', (e as Error).message);
      setDeleteBusy(false);
      setDeleting(null);
    }
  };

  const doClose = async () => {
    try {
      await rpc(file.status === 'closed' ? 'reopen_file' : 'close_file', { id: file.id });
      pushToast('success', file.status === 'closed' ? 'تم إعادة فتح الملف' : 'تم إقفال الملف');
      setClosing(false);
      void refresh();
    } catch (e) {
      pushToast('error', 'تعذر تنفيذ العملية', (e as Error).message);
    }
  };

  return (
    <div className="space-y-3">
      {/* header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Link href="/files" className="text-ink-400 hover:text-ink-600" aria-label="رجوع"><Icon.arrowRight className="size-4" /></Link>
            <span className="ltr-force rounded-md bg-ink-100 px-1.5 py-0.5 text-[12px] font-bold text-ink-700 dark:bg-ink-700 dark:text-white">{file.file_number}</span>
            <h1 className="text-lg font-bold text-ink-900 dark:text-white">{file.file_name}</h1>
            <Badge tone={statusTone as any}>{statusText}</Badge>
            <Badge tone={file.status === 'closed' ? 'paid' : 'neutral'}>{statusLabel(file.status)}</Badge>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-500 dark:text-ink-300">
            {file.customer_name || 'بدون عميل'} · {formatDate(file.file_date)}
            {file.is_over_budget && <span className="ms-2 text-[var(--color-loss)]">تجاوز الميزانية بـ {money(file.cost_deficit_usd)}</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="primary" onClick={() => setFormKind('income')}><Icon.plus /> تحصيل</Button>
          <Button size="sm" onClick={() => setFormKind('expense')}><Icon.arrowDown /> مصروف</Button>
          <Button size="sm" onClick={() => setFormKind('cost')}><Icon.receipt /> تكلفة</Button>
          <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)}><Icon.edit /> تعديل</Button>
          <Button size="sm" variant="ghost" onClick={() => downloadExport({ kind: 'file', format: 'pdf', id: file.id })}>
            <Icon.print /> كشف
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setClosing(true)}>
            <Icon.lock /> {file.status === 'closed' ? 'إعادة فتح' : 'إقفال'}
          </Button>
          <Button size="sm" variant="ghost" onClick={askDelete} className="text-[var(--color-loss)]">
            <Icon.trash /> حذف
          </Button>
        </div>
      </div>

      {/* summary */}
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        <Kpi label="سعر البيع" value={money(file.selling_price_usd, 'USD')} sub={`${money(file.selling_price_egp, 'EGP')}`} />
        <Kpi label="التكلفة التقديرية" value={money(file.estimated_cost_usd, 'USD')} sub={`${money(file.estimated_cost_egp, 'EGP')}`} />
        <Kpi label="التكلفة الفعلية (مستحقة)" value={money(file.actual_cost_usd, 'USD')} tone="loss" sub={`${money(file.actual_cost_egp, 'EGP')}`} />
        <Kpi label="مصروف USD نقدًا" value={money(file.spent_usd)} sub={`إجمالي مكافئ ${money(file.spent_total_usd)}`} />
        <Kpi label="مصروف EGP نقدًا" value={money(file.spent_egp, 'EGP')} sub={`إجمالي مكافئ ${money(file.spent_total_egp, 'EGP')}`} />
        <Kpi label="إجمالي المحصّل" value={money(file.payments_usd, 'USD')} sub={`${money(file.received_egp, 'EGP')}`} />
        <Kpi label="رصيد العميل" value={money(file.remaining_customer_balance_usd, 'USD')} tone={file.remaining_customer_balance_usd > 0 ? 'due' : undefined} sub={file.customer_overpayment_usd > 0 ? `زيادة سداد ${money(file.customer_overpayment_usd)}` : 'لا يوجد رصيد'} />
        <Kpi label="تكاليف غير مسددة" value={money(file.remaining_unpaid_costs_usd, 'USD')} tone={file.remaining_unpaid_costs_usd > 0 ? 'due' : undefined} sub={`${num(file.unpaid_cost_count, { decimals: 0 })} بند`} />
        <Kpi label="الربح المتوقع" value={money(file.expected_profit_usd, 'USD')} tone={file.expected_profit_usd >= 0 ? 'profit' : 'loss'} />
        <Kpi label="الربح/الخسارة الفعلية" value={money(file.actual_profit_usd, 'USD')} tone={file.actual_profit_usd >= 0 ? 'profit' : 'loss'} sub={`الإيراد المعترف به ${money(file.revenue_usd)}`} />
        <Kpi label="عجز / وفر التكلفة" value={`${money(file.cost_deficit_usd)} / ${money(file.cost_surplus_usd)}`} sub={file.is_over_budget ? 'تجاوز' : 'وفر'} />
        <Kpi label="صافي التدفق النقدي" value={money(file.net_cash_flow_usd, 'USD')} tone={file.net_cash_flow_usd >= 0 ? 'profit' : 'loss'} sub={`${money(file.net_cash_flow_egp, 'EGP')}`} />
      </div>

      {/* quick add form */}
      {formKind && (
        <section className="card p-2.5">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[12px] font-semibold text-ink-700 dark:text-ink-100">
              {formKind === 'income' ? 'تحصيل جديد من العميل' : formKind === 'expense' ? 'مصروف جديد' : 'تكلفة جديدة'}
            </h2>
            <Button size="xs" variant="ghost" onClick={() => setFormKind(null)}><Icon.close /></Button>
          </div>
          <TransactionForm
            fileId={file.id}
            fileCurrency={file.selling_currency}
            defaultKind={formKind}
            categories={cats}
            treasuries={treasuries}
            onSaved={afterSave}
          />
        </section>
      )}

      {/* tabs */}
      <div className="flex flex-wrap gap-1 border-b border-ink-200 dark:border-ink-700">
        {(
          [
            ['transactions', `الحركات (${data?.transactions.length ?? 0})`],
            ['costs', `التكاليف (${data?.costs.length ?? 0})`],
            ['journal', 'القيود المحاسبية'],
            ['statement', 'كشف الحساب'],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-2.5 py-1.5 text-[12px] font-medium transition ${
              tab === key ? 'border-brand-600 text-brand-700 dark:border-brand-300 dark:text-brand-200' : 'border-transparent text-ink-500 hover:text-ink-700 dark:text-ink-300'}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'transactions' && (
        <section className="card overflow-hidden">
          {sparkline && (
            <div className="flex items-center gap-3 border-b border-ink-200 px-3 py-2 dark:border-ink-700">
              <span className="text-[11px] text-ink-500">الرصيد النقدي التراكمي للملف</span>
              <Sparkline points={data!.transactions.map((t) => Number(t.running_usd ?? 0))} />
              <span className="num ms-auto text-[12px] font-semibold">{money(sparkline.last?.running_usd)}</span>
            </div>
          )}
          <div className="max-h-[32rem] overflow-auto scroll-thin">
            <table className="w-full text-[12px]">
              <thead className="sticky top-0 z-10 bg-ink-100 text-[10px] text-ink-600 dark:bg-ink-700 dark:text-ink-100">
                <tr>
                  <th className="px-2 py-1.5 text-start">#</th>
                  <th className="px-2 py-1.5 text-start">التاريخ</th>
                  <th className="px-2 py-1.5 text-start">النوع</th>
                  <th className="px-2 py-1.5 text-start">البيان</th>
                  <th className="px-2 py-1.5 text-start">المبلغ</th>
                  <th className="px-2 py-1.5 text-start">السعر</th>
                  <th className="px-2 py-1.5 text-start">USD</th>
                  <th className="px-2 py-1.5 text-start">EGP</th>
                  <th className="px-2 py-1.5 text-start">حركة نقدية</th>
                  <th className="px-2 py-1.5 text-start">الرصيد</th>
                  <th className="px-2 py-1.5 text-start">الخزينة</th>
                  <th className="px-2 py-1.5 text-start" />
                </tr>
              </thead>
              <tbody>
                {data!.transactions.length === 0 ? (
                  <tr><td colSpan={12} className="py-8 text-center text-[12px] text-ink-400">لا توجد حركات — ابدأ بإضافة تحصيل أو مصروف.</td></tr>
                ) : (
                  data!.transactions.map((t) => (
                    <tr key={t.id} className={`border-b border-ink-100 last:border-0 dark:border-ink-700/60 ${t.is_reversal ? 'bg-loss/5' : ''}`}>
                      <td className="px-2 py-1 text-ink-400 num">{t.tx_no}</td>
                      <td className="ltr-force px-2 py-1">{formatDate(t.tx_date)}</td>
                      <td className="px-2 py-1">
                        <span className={t.type === 'income' || t.type === 'return' ? 'text-[var(--color-profit)]' : t.cash_direction === 'none' ? 'text-[var(--color-due)]' : 'text-ink-700 dark:text-ink-200'}>
                          {txTypeLabel(t.type)}
                        </span>
                        {t.is_reversal && <span className="ms-1 text-[9px] text-loss">عكسية</span>}
                      </td>
                      <td className="max-w-56 truncate px-2 py-1" title={t.description}>{t.description || '—'}</td>
                      <td className="num px-2 py-1 font-medium">{money(t.amount)} {t.currency}</td>
                      <td className="num px-2 py-1 text-ink-500">{num(t.exchange_rate, { decimals: 2 })}</td>
                      <td className="num px-2 py-1">{money(t.amount_usd)}</td>
                      <td className="num px-2 py-1">{money(t.amount_egp)}</td>
                      <td className={`num px-2 py-1 ${t.cash_change > 0 ? 'text-[var(--color-profit)]' : t.cash_change < 0 ? 'text-[var(--color-loss)]' : 'text-ink-400'}`}>
                        {t.cash_change ? money(t.cash_change) : '—'}
                      </td>
                      <td className="num px-2 py-1 text-ink-500">{money(t.running_usd)}</td>
                      <td className="px-2 py-1 text-ink-500">{t.treasury_name}</td>
                      <td className="px-2 py-1 text-end">
                        <Tip label="إلغاء مع قيد عكسي">
                          <Button size="xs" variant="ghost" onClick={() => setVoidTarget(t)} aria-label="إلغاء">
                            <Icon.undo className="size-3.5" />
                          </Button>
                        </Tip>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'costs' && (
        <section className="card overflow-hidden">
          <div className="border-b border-ink-200 px-3 py-2 text-[11px] text-ink-500 dark:border-ink-700">
            كل تكلفة تُحفظ بعملتها الأصلية وسعر صرفها التاريخي. «مستحقة» تشمل المدفوع وغير المدفوع، بينما «مصروف نقدًا» يعني المدفوع فقط.
          </div>
          <div className="overflow-auto scroll-thin">
            <table className="w-full text-[12px]">
              <thead className="bg-ink-100 text-[10px] text-ink-600 dark:bg-ink-700 dark:text-ink-100">
                <tr>
                  <th className="px-2 py-1.5 text-start">#</th>
                  <th className="px-2 py-1.5 text-start">التاريخ</th>
                  <th className="px-2 py-1.5 text-start">التصنيف</th>
                  <th className="px-2 py-1.5 text-start">البيان</th>
                  <th className="px-2 py-1.5 text-start">المبلغ الأصلي</th>
                  <th className="px-2 py-1.5 text-start">السعر</th>
                  <th className="px-2 py-1.5 text-start">USD</th>
                  <th className="px-2 py-1.5 text-start">EGP</th>
                  <th className="px-2 py-1.5 text-start">مسدد</th>
                  <th className="px-2 py-1.5 text-start">غير مسدد</th>
                  <th className="px-2 py-1.5 text-start" />
                </tr>
              </thead>
              <tbody>
                {data!.costs.length === 0 ? (
                  <tr><td colSpan={11} className="py-8 text-center text-[12px] text-ink-400">لا توجد تكاليف مسجلة بعد.</td></tr>
                ) : (
                  data!.costs.map((c) => (
                    <tr key={c.id} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                      <td className="num px-2 py-1 text-ink-400">{c.tx_no}</td>
                      <td className="ltr-force px-2 py-1">{formatDate(c.tx_date)}</td>
                      <td className="px-2 py-1">{c.category_name}</td>
                      <td className="max-w-56 truncate px-2 py-1" title={c.description}>{c.description || '—'}</td>
                      <td className="num px-2 py-1">{money(c.amount)} {c.currency}</td>
                      <td className="num px-2 py-1 text-ink-500">{num(c.exchange_rate, { decimals: 2 })}</td>
                      <td className="num px-2 py-1">{money(c.amount_usd)}</td>
                      <td className="num px-2 py-1">{money(c.amount_egp)}</td>
                      <td className="num px-2 py-1 text-[var(--color-profit)]">{money(c.paid_usd)}</td>
                      <td className="num px-2 py-1 font-medium text-[var(--color-due)]">{c.unpaid_usd > 0.004 ? money(c.unpaid_usd) : '—'}</td>
                      <td className="px-2 py-1 text-end">
                        {c.unpaid_usd > 0.004 && (
                          <Button size="xs" onClick={() => setPayTarget(c.id)}>سداد</Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'journal' && (
        <section className="card overflow-hidden">
          <div className="border-b border-ink-200 px-3 py-2 text-[11px] text-ink-500 dark:border-ink-700">
            قيود مدينة/دائنة أُنشئت تلقائيًا لكل حركة. العملة الأساسية للدفاتر هي USD مع الاحتفاظ بالمبلغ الأصلي لكل سطر.
          </div>
          <div className="max-h-[32rem] overflow-auto scroll-thin">
            <table className="w-full text-[12px]">
              <thead className="sticky top-0 bg-ink-100 text-[10px] text-ink-600 dark:bg-ink-700 dark:text-ink-100">
                <tr>
                  <th className="px-2 py-1.5 text-start">القيد</th>
                  <th className="px-2 py-1.5 text-start">التاريخ</th>
                  <th className="px-2 py-1.5 text-start">الحساب</th>
                  <th className="px-2 py-1.5 text-start">البيان</th>
                  <th className="px-2 py-1.5 text-start">مدين</th>
                  <th className="px-2 py-1.5 text-start">دائن</th>
                  <th className="px-2 py-1.5 text-start">المصدر</th>
                </tr>
              </thead>
              <tbody>
                {data!.journal.length === 0 ? (
                  <tr><td colSpan={7} className="py-8 text-center text-[12px] text-ink-400">لا توجد قيود.</td></tr>
                ) : (
                  data!.journal.map((j, i) => (
                    <tr key={i} className={`border-b border-ink-100 last:border-0 dark:border-ink-700/60 ${j.is_reversal ? 'bg-loss/5' : ''}`}>
                      <td className="num px-2 py-1 text-ink-400">{j.entry_no}</td>
                      <td className="ltr-force px-2 py-1">{formatDate(j.entry_date)}</td>
                      <td className="px-2 py-1"><span className="num text-ink-400">{j.account_code}</span> {j.account_name}</td>
                      <td className="max-w-64 truncate px-2 py-1 text-ink-600 dark:text-ink-300">{j.memo}</td>
                      <td className="num px-2 py-1">{j.debit ? money(j.debit) : '—'}</td>
                      <td className="num px-2 py-1">{j.credit ? money(j.credit) : '—'}</td>
                      <td className="px-2 py-1 text-[10px] text-ink-400">{j.source_type}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'statement' && (
        <section className="card space-y-2 p-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[12px] font-semibold">كشف حساب العميل والملف</h2>
            <Button size="sm" onClick={() => downloadExport({ kind: 'file', format: 'pdf', id: file.id })}>
              <Icon.print /> طباعة / PDF
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
            <Line label="سعر البيع" value={money(file.selling_price_usd, 'USD')} />
            <Line label="إجمالي المدفوعات" value={money(file.payments_usd, 'USD')} />
            <Line label="الرصيد المستحق" value={money(file.remaining_customer_balance_usd, 'USD')} strong />
            <Line label="تكاليف مستحقة غير مسددة" value={money(file.remaining_unpaid_costs_usd, 'USD')} />
          </div>
          <div className="rounded-lg bg-ink-50 p-2 text-[11px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
            آخر تحديث: {formatDateTime(file.updated_at)} · تم إغلاقه: {file.closed_at ? formatDateTime(file.closed_at) : '—'}
          </div>
        </section>
      )}

      {/* Pay cost modal */}
      <PayCostModal
        open={!!payTarget}
        costId={payTarget}
        onClose={() => setPayTarget(null)}
        treasuries={treasuries}
        onSaved={afterSave}
        cost={data?.costs.find((c) => c.id === payTarget)}
      />

      <EditFileModal
        open={editOpen}
        file={file}
        onClose={() => setEditOpen(false)}
        onSaved={() => { setEditOpen(false); void refresh(); pushToast('success', 'تم تحديث الملف'); }}
      />

      <ConfirmDialog
        open={!!voidTarget}
        onClose={() => setVoidTarget(null)}
        onConfirm={doVoid}
        tone="danger"
        title="إلغاء حركة مُرحّلة"
        body={`سيتم إلغاء الحركة #${voidTarget?.tx_no} (${money(voidTarget?.amount, voidTarget?.currency)}) وإنشاء قيد عكسي مرتبط. لا تُحذف السجلات ويظل الأثر المحاسبي كاملًا.`}
        confirmLabel="نعم، ألغِ الحركة"
      />
      <ConfirmDialog
        open={closing}
        onClose={() => setClosing(false)}
        onConfirm={doClose}
        title={file.status === 'closed' ? 'إعادة فتح الملف' : 'إقفال الملف'}
        body={file.status === 'closed'
          ? 'سيتم السماح بإضافة حركات جديدة على الملف.'
          : 'بعد الإقفال يظل بالإمكان العرض والطباعة، ويمكن إعادة الفتح لاحقًا. الحركات المُرحّلة لا تتعارض مع الإقفال.'}
        confirmLabel={file.status === 'closed' ? 'إعادة فتح' : 'إقفال'}
      />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={deleting?.canDelete ? doDelete : () => setDeleting(null)}
        tone={deleting?.canDelete ? 'danger' : 'default'}
        title={deleting?.canDelete ? 'حذف الملف' : 'لا يمكن حذف هذا الملف'}
        body={
          !deleting
            ? ''
            : deleting.canDelete
              ? `سيتم حذف الملف ${file.file_number} نهائيًا. لا يمكن التراجع عن هذه الخطوة.`
              : `${deleting.reason ?? ''} يبقى الملف متاحًا للعرض، ويمكنك أرشفته بدل الحذف.`
        }
        confirmLabel={deleting?.canDelete ? (deleteBusy ? 'جارٍ الحذف…' : 'حذف نهائي') : 'فهمت'}
      />
      <Tip label="" ><span /></Tip>
    </div>
  );
}

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'profit' | 'loss' | 'due' }) {
  const color = tone === 'profit' ? 'text-[var(--color-profit)]' : tone === 'loss' ? 'text-[var(--color-loss)]' : tone === 'due' ? 'text-[var(--color-due)]' : 'text-ink-900 dark:text-white';
  return (
    <div className="card px-2.5 py-2">
      <div className="truncate text-[10px] text-ink-400">{label}</div>
      <div className={`num text-[13px] font-bold ${color}`}>{value}</div>
      {sub && <div className="num truncate text-[10px] text-ink-400">{sub}</div>}
    </div>
  );
}

function Line({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between rounded-md bg-ink-50 px-2 py-1 dark:bg-ink-900">
      <span className="text-ink-500">{label}</span>
      <span className={`num ${strong ? 'font-bold' : 'font-medium'} text-ink-800 dark:text-ink-100`}>{value}</span>
    </div>
  );
}

function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const w = 160;
  const h = 26;
  const path = points
    .map((p, i) => {
      const x = (i / (points.length - 1)) * w;
      const y = h - ((p - min) / (max - min || 1)) * h;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg width={w} height={h} className="overflow-visible">
      <path d={path} fill="none" stroke="var(--color-brand-500)" strokeWidth="1.5" />
    </svg>
  );
}

function PayCostModal({
  open, costId, cost, onClose, treasuries, onSaved,
}: {
  open: boolean; costId: string | null; cost?: any; onClose: () => void;
  treasuries: any[]; onSaved: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('USD');
  const [treasuryId, setTreasuryId] = useState('');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const due = cost ? Number(cost.unpaid_usd) : 0;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await rpc('pay_cost', {
        cost_id: costId,
        amount: parseAmount(amount || due),
        currency,
        treasury_id: treasuryId,
        tx_date: date,
        description: cost ? `سداد تكلفة: ${cost.description || cost.category_name}` : 'سداد تكلفة',
      });
      onSaved();
      setAmount('');
      setBusy(false);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="سداد تكلفة مستحقة"
      subtitle="تُخصم من الخزينة وتُخصَّص تلقائيًا (FIFO) لأقدم التكاليف غير المسددة"
      size="sm"
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>ترحيل السداد</Button></>}
    >
      <div className="space-y-2">
        <div className="rounded-lg bg-ink-50 px-2.5 py-2 text-[12px] dark:bg-ink-900">
          <div className="flex justify-between"><span className="text-ink-500">التكلفة</span><span className="num">{money(cost?.amount_usd, 'USD')}</span></div>
          <div className="flex justify-between"><span className="text-ink-500">المتبقي</span><span className="num font-semibold text-[var(--color-due)]">{money(due, 'USD')}</span></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block"><span className="label">المبلغ</span>
            <Input numeric value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(due)} />
          </label>
          <label className="block"><span className="label">العملة</span>
            <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')}>
              <option value="USD">USD</option>
              <option value="EGP">EGP</option>
            </Select>
          </label>
          <label className="block"><span className="label">الخزينة</span>
            <Select value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)}>
              <option value="">— اختر —</option>
              {treasuries.filter((t) => t.currency === currency).map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </Select>
          </label>
          <label className="block"><span className="label">التاريخ</span>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
        </div>
        {error && <p className="rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
      </div>
    </Modal>
  );
}

function EditFileModal({
  open, file, onClose, onSaved,
}: { open: boolean; file: FileRow; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(file.file_name);
  const [customer, setCustomer] = useState(file.customer_name ?? '');
  const [date, setDate] = useState(String(file.file_date).slice(0, 10));
  const [price, setPrice] = useState(String(file.selling_price));
  const [estimate, setEstimate] = useState(String(file.estimated_cost));
  const [sellCur, setSellCur] = useState(file.selling_currency);
  const [estCur, setEstCur] = useState(file.estimated_currency);
  const [notes, setNotes] = useState(file.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await rpc('update_file', {
        id: file.id,
        row_version: file.row_version,
        file_name: name,
        customer_name: customer,
        file_date: date,
        selling_price: parseAmount(price),
        selling_currency: sellCur,
        estimated_cost: parseAmount(estimate),
        estimated_currency: estCur,
        notes,
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`تعديل الملف ${file.file_number}`}
      subtitle="تعديل سعر البيع يُحدِث تسوية إيراد مرتبطة تلقائيًا (بدون المساس بالحركات المُرحّلة)."
      size="md"
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>حفظ التعديلات</Button></>}
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="block sm:col-span-2"><span className="label">اسم الملف</span><Input value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="block"><span className="label">العميل</span><Input value={customer} onChange={(e) => setCustomer(e.target.value)} /></label>
        <label className="block"><span className="label">التاريخ</span><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="block"><span className="label">سعر البيع</span>
          <div className="flex gap-1">
            <Input numeric value={price} onChange={(e) => setPrice(e.target.value)} />
            <Select value={sellCur} onChange={(e) => setSellCur(e.target.value as 'USD' | 'EGP')} className="w-20">
              <option value="USD">USD</option><option value="EGP">EGP</option>
            </Select>
          </div>
        </label>
        <label className="block"><span className="label">التكلفة التقديرية</span>
          <div className="flex gap-1">
            <Input numeric value={estimate} onChange={(e) => setEstimate(e.target.value)} />
            <Select value={estCur} onChange={(e) => setEstCur(e.target.value as 'USD' | 'EGP')} className="w-20">
              <option value="USD">USD</option><option value="EGP">EGP</option>
            </Select>
          </div>
        </label>
        <label className="block sm:col-span-2"><span className="label">ملاحظات</span>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2}
            className="input h-auto w-full py-1.5 text-[13px]" />
        </label>
        {error && <p className="sm:col-span-2 rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
      </div>
    </Modal>
  );
}
