'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { rpc, downloadExport } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { Badge, Button, ConfirmDialog, Icon, Modal, SkeletonRows, Tip } from '@/components/ui';
import { FileFinanceSummary } from '@/components/accounting/file-finance-summary';
import { ReceiptForm } from '@/components/accounting/receipt-form';
import { CostForm } from '@/components/accounting/cost-form';
import { PayCostModal } from '@/components/accounting/pay-cost-modal';
import { EditFileModal } from '@/components/accounting/edit-file-modal';
import { money, num, formatDate, formatDateTime, statusLabel } from '@/lib/shared/format';
import { costStatusLabel, costTypeLabel, methodLabel, scopeLabel, txTypeLabel } from '@/lib/shared/labels';
import type { FileCost, FileDetail, FileRow } from '@/lib/shared/types';

type Tab = 'transactions' | 'costs' | 'journal' | 'statement';
type QuickForm = 'receipt' | 'cost' | null;

export function FileWorkspace({ fileId, add, pay, edit }: { fileId: string; add?: string; pay?: string; edit?: boolean }) {
  const router = useRouter();
  const detail = useRpc<FileDetail>('file_detail', { id: fileId }, [fileId]);
  const costs = useRpc<FileCost[]>('file_costs', { file_id: fileId }, [fileId]);

  const [tab, setTab] = useState<Tab>('transactions');
  const [form, setForm] = useState<QuickForm>(
    add === 'cost' ? 'cost' : add === 'income' ? 'receipt' : null,
  );
  const [editOpen, setEditOpen] = useState(!!edit);
  const [payTarget, setPayTarget] = useState<FileCost | null>(null);
  const [voidTarget, setVoidTarget] = useState<any | null>(null);
  const [closing, setClosing] = useState(false);
  const closeCheck = useRpc<{
    warnings: string[]; can_close: boolean; remaining_customer_usd: number;
    payables_usd: number; unrecorded_costs: boolean; unreviewed_transactions: number;
  }>('close_check', { id: fileId }, [fileId, closing]);
  const [deleting, setDeleting] = useState<{ canDelete: boolean; reason: string | null } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const file = detail.data?.file;

  // Deep link from the dashboard's payables list.
  const initialPay = useMemo(
    () => (pay ? (costs.data ?? []).find((c) => c.id === pay) ?? null : null),
    [pay, costs.data],
  );
  if (initialPay && !payTarget) setPayTarget(initialPay);

  const refreshAll = () => { void detail.refresh(); void costs.refresh(); };

  if (detail.loading && !detail.data) {
    return (
      <div className="space-y-3">
        <div className="skeleton h-8 w-64" />
        <div className="skeleton h-24" />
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

  const statusTone = file.status === 'archived'
    ? 'archived'
    : file.actual_profit_usd < 0
      ? 'loss'
      : file.remaining_customer_balance_usd > 0
        ? 'due'
        : 'profit';
  const statusText = file.status === 'archived'
    ? 'مؤرشف'
    : file.actual_profit_usd < 0
      ? 'خاسر'
      : file.remaining_customer_balance_usd > 0
        ? 'مستحق على العميل'
        : 'مسدد';

  const afterSave = () => { setForm(null); refreshAll(); };

  const doVoid = async () => {
    if (!voidTarget) return;
    try {
      await rpc('void_transaction', { id: voidTarget.id, reason: 'إلغاء من صفحة الملف' });
      pushToast('success', 'تم إلغاء الحركة', 'أُنشئ قيد عكسي مرتبط للحفاظ على الأثر');
      setVoidTarget(null);
      refreshAll();
    } catch (e) {
      pushToast('error', 'تعذر الإلغاء', (e as Error).message);
    }
  };

  const askDelete = async () => {
    try {
      const guard = await rpc<{ can_delete: boolean; reason: string | null }>('file_delete_guard', { id: file.id });
      setDeleting({ canDelete: guard.can_delete, reason: guard.reason });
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
      refreshAll();
    } catch (e) {
      pushToast('error', 'تعذر تنفيذ العملية', (e as Error).message);
    }
  };

  const costRows = costs.data ?? [];

  return (
    <div className="space-y-3">
      {/* header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/files" className="text-ink-400 hover:text-ink-600" aria-label="رجوع">
              <Icon.arrowRight className="size-4" />
            </Link>
            <span className="ltr-force rounded-md bg-ink-100 px-1.5 py-0.5 text-[12px] font-bold text-ink-700 dark:bg-ink-700 dark:text-white">
              {file.file_number}
            </span>
            <h1 className="text-lg font-bold text-ink-900 dark:text-white">{file.file_name}</h1>
            <Badge tone={statusTone as any}>{statusText}</Badge>
            <Badge tone={file.status === 'closed' ? 'paid' : 'neutral'}>{statusLabel(file.status)}</Badge>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-500 dark:text-ink-300">
            {file.customer_name || 'بدون عميل'} · الوصول {formatDate(file.arrival_date ?? file.file_date)}
            {file.is_late && <span className="ms-2 text-[var(--color-due)]">متأخر</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="primary" onClick={() => setForm('receipt')}>
            <Icon.plus /> دفعة
          </Button>
          <Button size="sm" onClick={() => setForm('cost')}>
            <Icon.receipt /> تكلفة فعلية
          </Button>
          <Button size="sm" onClick={() => { setTab('costs'); }}>
            <Icon.cash /> سداد مستحق
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setTab('transactions')}>
            <Icon.grid /> الحركات
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)}>
            <Icon.edit /> تعديل
          </Button>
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

      <FileFinanceSummary file={file} />

      {/* quick forms */}
      {form === 'receipt' && (
        <section className="card p-2.5">
          <SectionHead title="تحصيل جديد من العميل" onClose={() => setForm(null)} />
          <ReceiptForm
            fileId={file.id}
            scope={file.scope}
            fileType={file.file_type}
            currency={file.selling_currency}
            onSaved={afterSave}
          />
        </section>
      )}
      {form === 'cost' && (
        <section className="card p-2.5">
          <SectionHead title="تكلفة فعلية جديدة" onClose={() => setForm(null)} />
          <CostForm fileId={file.id} scope={file.scope} fileType={file.file_type} onSaved={afterSave} />
        </section>
      )}

      {/* tabs */}
      <div className="flex flex-wrap gap-1 border-b border-ink-200 dark:border-ink-700">
        {([
          ['transactions', `الحركات (${detail.data?.transactions.length ?? 0})`],
          ['costs', `التكاليف الفعلية (${costRows.length})`],
          ['journal', 'القيود المحاسبية'],
          ['statement', 'كشف الحساب'],
        ] as [Tab, string][]).map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)}
            className={`-mb-px border-b-2 px-2.5 py-1.5 text-[12px] font-medium transition ${
              tab === key
                ? 'border-brand-600 text-brand-700 dark:border-brand-300 dark:text-brand-200'
                : 'border-transparent text-ink-500 hover:text-ink-700 dark:text-ink-300'}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'transactions' && (
        <section className="card overflow-hidden">
          <div className="max-h-[32rem] overflow-auto scroll-thin">
            <table className="w-full text-[12px]">
              <thead className="sticky top-0 z-10 bg-ink-100 text-[10px] text-ink-600 dark:bg-ink-700 dark:text-ink-100">
                <tr>
                  <th className="px-2 py-1.5 text-start">#</th>
                  <th className="px-2 py-1.5 text-start">التاريخ</th>
                  <th className="px-2 py-1.5 text-start">النوع</th>
                  <th className="px-2 py-1.5 text-start">الدولة</th>
                  <th className="px-2 py-1.5 text-start">الطريقة</th>
                  <th className="px-2 py-1.5 text-start">البيان</th>
                  <th className="px-2 py-1.5 text-start">المبلغ</th>
                  <th className="px-2 py-1.5 text-start">USD</th>
                  <th className="px-2 py-1.5 text-start">حركة نقدية</th>
                  <th className="px-2 py-1.5 text-start">الخزينة</th>
                  <th className="px-2 py-1.5 text-start" />
                </tr>
              </thead>
              <tbody>
                {detail.data!.transactions.length === 0 ? (
                  <tr><td colSpan={11} className="py-8 text-center text-[12px] text-ink-400">
                    لا توجد حركات — ابدأ بتحصيل أو تكلفة فعلية.
                  </td></tr>
                ) : detail.data!.transactions.map((t: any) => (
                  <tr key={t.id} className={`border-b border-ink-100 last:border-0 dark:border-ink-700/60 ${t.is_reversal ? 'bg-loss/5' : ''}`}>
                    <td className="num px-2 py-1 text-ink-400">{t.tx_no}</td>
                    <td className="ltr-force px-2 py-1">{formatDate(t.tx_date)}</td>
                    <td className="px-2 py-1">
                      <span className={['income', 'return', 'transfer_in'].includes(t.type) ? 'text-[var(--color-profit)]' : t.cash_direction === 'none' ? 'text-[var(--color-due)]' : 'text-ink-700 dark:text-ink-200'}>
                        {txTypeLabel(t.type)}
                      </span>
                      {t.is_reversal && <span className="ms-1 text-[9px] text-loss">عكسية</span>}
                    </td>
                    <td className="px-2 py-1 text-ink-500">{t.country_code ? scopeLabel(t.country_code) : '—'}</td>
                    <td className="px-2 py-1 text-ink-500">{t.method ? methodLabel(t.method) : '—'}</td>
                    <td className="max-w-56 truncate px-2 py-1" title={t.description}>{t.description || '—'}</td>
                    <td className="num px-2 py-1 font-medium">{money(t.amount)} {t.currency}</td>
                    <td className="num px-2 py-1">{money(t.amount_usd)}</td>
                    <td className={`num px-2 py-1 ${Number(t.cash_change) > 0 ? 'text-[var(--color-profit)]' : Number(t.cash_change) < 0 ? 'text-[var(--color-loss)]' : 'text-ink-400'}`}>
                      {Number(t.cash_change) ? money(t.cash_change) : '—'}
                    </td>
                    <td className="px-2 py-1 text-ink-500">{t.treasury_name}</td>
                    <td className="px-2 py-1 text-end">
                      <Tip label="إلغاء مع قيد عكسي">
                        <Button size="xs" variant="ghost" onClick={() => setVoidTarget(t)} aria-label="إلغاء">
                          <Icon.undo className="size-3.5" />
                        </Button>
                      </Tip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'costs' && (
        <section className="card overflow-hidden">
          <div className="border-b border-ink-200 px-3 py-2 text-[11px] text-ink-500 dark:border-ink-700">
            التكلفة الفعلية = مجموع هذه البنود فقط. «غير مسددة» تزيد تكلفة الملف والمستحق على المورد بدون أي حركة نقدية،
            والسداد يخصم من الخزينة المطابقة للدولة والعملة.
          </div>
          <div className="overflow-auto scroll-thin">
            <table className="w-full text-[12px]">
              <thead className="bg-ink-100 text-[10px] text-ink-600 dark:bg-ink-700 dark:text-ink-100">
                <tr>
                  <th className="px-2 py-1.5 text-start">النوع</th>
                  <th className="px-2 py-1.5 text-start">الدولة</th>
                  <th className="px-2 py-1.5 text-start">المورد</th>
                  <th className="px-2 py-1.5 text-start">البيان</th>
                  <th className="px-2 py-1.5 text-start">التاريخ</th>
                  <th className="px-2 py-1.5 text-start">الاستحقاق</th>
                  <th className="px-2 py-1.5 text-start">المبلغ</th>
                  <th className="px-2 py-1.5 text-start">USD</th>
                  <th className="px-2 py-1.5 text-start">مسدد</th>
                  <th className="px-2 py-1.5 text-start">المتبقي</th>
                  <th className="px-2 py-1.5 text-start">الحالة</th>
                  <th className="px-2 py-1.5 text-start" />
                </tr>
              </thead>
              <tbody>
                {costRows.length === 0 ? (
                  <tr><td colSpan={12} className="py-8 text-center text-[12px] text-ink-400">
                    لا توجد تكاليف مسجلة بعد. أضف «تكلفة فعلية» لتظهر هنا وتدخل في ربح الملف.
                  </td></tr>
                ) : costRows.map((c) => {
                  const remaining = Number(c.remaining ?? Number(c.amount) - Number(c.paid_amount));
                  const late = c.due_date && remaining > 0.004 && String(c.due_date) < new Date().toISOString().slice(0, 10);
                  return (
                    <tr key={c.id} className={`border-b border-ink-100 last:border-0 dark:border-ink-700/60 ${c.is_void ? 'opacity-50 line-through' : ''}`}>
                      <td className="px-2 py-1 font-medium">{costTypeLabel(c.cost_type)}</td>
                      <td className="px-2 py-1 text-ink-500">{scopeLabel(c.country_code)}</td>
                      <td className="max-w-32 truncate px-2 py-1">{c.supplier || '—'}</td>
                      <td className="max-w-48 truncate px-2 py-1 text-ink-500" title={c.description ?? ''}>{c.description || '—'}</td>
                      <td className="ltr-force px-2 py-1">{formatDate((c as any).cost_date ?? (c as any).created_at)}</td>
                      <td className={`ltr-force px-2 py-1 ${late ? 'text-[var(--color-loss)] font-medium' : 'text-ink-500'}`}>{formatDate(c.due_date)}</td>
                      <td className="num px-2 py-1">{money(c.amount)} {c.currency}</td>
                      <td className="num px-2 py-1">{money(c.amount_usd)}</td>
                      <td className="num px-2 py-1 text-[var(--color-profit)]">{money(c.paid_amount)}</td>
                      <td className={`num px-2 py-1 font-medium ${remaining > 0.004 ? 'text-[var(--color-due)]' : ''}`}>
                        {remaining > 0.004 ? money(remaining) : '—'}
                      </td>
                      <td className="px-2 py-1">
                        <Badge tone={c.status === 'paid' ? 'paid' : c.status === 'partial' ? 'due' : 'neutral'}>
                          {costStatusLabel(c.status)}
                        </Badge>
                      </td>
                      <td className="px-2 py-1 text-end">
                        {remaining > 0.004 && !c.is_void && (
                          <Button size="xs" onClick={() => setPayTarget(c)}>سداد</Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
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
                </tr>
              </thead>
              <tbody>
                {detail.data!.journal.length === 0 ? (
                  <tr><td colSpan={6} className="py-8 text-center text-[12px] text-ink-400">لا توجد قيود.</td></tr>
                ) : detail.data!.journal.map((j, i) => (
                  <tr key={i} className={`border-b border-ink-100 last:border-0 dark:border-ink-700/60 ${j.is_reversal ? 'bg-loss/5' : ''}`}>
                    <td className="num px-2 py-1 text-ink-400">{j.entry_no}</td>
                    <td className="ltr-force px-2 py-1">{formatDate(j.entry_date)}</td>
                    <td className="px-2 py-1"><span className="num text-ink-400">{j.account_code}</span> {j.account_name}</td>
                    <td className="max-w-64 truncate px-2 py-1 text-ink-600 dark:text-ink-300">{j.memo}</td>
                    <td className="num px-2 py-1">{j.debit ? money(j.debit) : '—'}</td>
                    <td className="num px-2 py-1">{j.credit ? money(j.credit) : '—'}</td>
                  </tr>
                ))}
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
            <Line label="تكاليف غير مسددة" value={money(file.remaining_unpaid_costs_usd, 'USD')} />
          </div>
          <div className="rounded-lg bg-ink-50 p-2 text-[11px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
            آخر تحديث: {formatDateTime(file.updated_at)} · تم إغلاقه: {file.closed_at ? formatDateTime(file.closed_at) : '—'}
          </div>
        </section>
      )}

      <PayCostModal
        cost={payTarget}
        fileType={file.file_type}
        onClose={() => setPayTarget(null)}
        onPaid={() => { setPayTarget(null); refreshAll(); }}
      />

      <EditFileModal
        open={editOpen}
        file={file}
        onClose={() => setEditOpen(false)}
        onSaved={() => { setEditOpen(false); refreshAll(); pushToast('success', 'تم تحديث الملف'); }}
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
        details={file.status === 'closed' ? undefined : (
          <div className="space-y-1">
            {closing && closeCheck.loading && <p className="text-[11px] text-ink-400">جارٍ فحص الملف…</p>}
            {(closeCheck.data?.warnings ?? []).length === 0 ? (
              <p className="text-[11px] text-[var(--color-profit)]">لا توجد ملاحظات — الملف مسدد وتكاليفه مسجلة.</p>
            ) : (closeCheck.data?.warnings ?? []).map((w, i) => (
              <p key={i} className="flex items-start gap-1 text-[11px] text-[var(--color-due)]">
                <Icon.warning className="mt-0.5 size-3.5 shrink-0" /> {w}
              </p>
            ))}
            {(closeCheck.data?.unrecorded_costs || (closeCheck.data?.unreviewed_transactions ?? 0) > 0) && (
              <p className="text-[11px] text-ink-500">
                {closeCheck.data?.unrecorded_costs && 'لا توجد تكاليف مسجلة — قد تكون هناك تكاليف لم تُسجَّل بعد. '}
                {(closeCheck.data?.unreviewed_transactions ?? 0) > 0 && `${closeCheck.data?.unreviewed_transactions} حركة بدون دولة محددة.`}
              </p>
            )}
            <p className="mt-1 text-[10px] text-ink-400">الإقفال لا يحذف أي رصيد، ويمكن إعادة الفتح لاحقًا — ويُسجَّل في سجل التغييرات.</p>
          </div>
        )}
        confirmLabel={file.status === 'closed' ? 'إعادة فتح' : 'إقفال'}
      />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={deleting?.canDelete ? doDelete : () => setDeleting(null)}
        tone={deleting?.canDelete ? 'danger' : 'default'}
        title={deleting?.canDelete ? 'حذف الملف' : 'لا يمكن حذف هذا الملف'}
        body={!deleting ? '' : deleting.canDelete
          ? `سيتم حذف الملف ${file.file_number} نهائيًا. لا يمكن التراجع عن هذه الخطوة.`
          : `${deleting.reason ?? ''} يبقى الملف متاحًا للعرض، ويمكنك أرشفته بدل الحذف.`}
        confirmLabel={deleting?.canDelete ? (deleteBusy ? 'جارٍ الحذف…' : 'حذف نهائي') : 'فهمت'}
      />
    </div>
  );
}

function SectionHead({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="mb-2 flex items-center justify-between">
      <h2 className="text-[12px] font-semibold text-ink-700 dark:text-ink-100">{title}</h2>
      <Button size="xs" variant="ghost" onClick={onClose} aria-label="إغلاق"><Icon.close /></Button>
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
