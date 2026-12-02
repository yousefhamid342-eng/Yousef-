'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { useApp } from '@/components/app-shell';
import { Badge, Button, ConfirmDialog, Field, Icon, Input, Select, SkeletonRows, Modal } from '@/components/ui';
import { money, formatDate, monthStart, today } from '@/lib/shared/format';
import { methodLabel, scopeLabel, txTypeLabel } from '@/lib/shared/labels';
import type { Treasury } from '@/lib/shared/types';

export default function TransactionsPage() {
  const router = useRouter();
  const { boot } = useApp();
  const [tab, setTab] = useState<'all' | 'payables'>('all');
  const [addOpen, setAddOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<any | null>(null);
  const [type, setType] = useState('');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [treasuryId, setTreasuryId] = useState('');
  const [formFileId, setFormFileId] = useState<string>('');

  const treasuries = (boot?.treasuries ?? []) as Treasury[];
  const files = useRpc<{ rows: any[] }>('files_report', {}, []);
  const ledger = useRpc<any[]>('treasury_ledger', {
    type: type || null, date_from: from, date_to: to, treasury_id: treasuryId || null,
  }, [type, from, to, treasuryId]);
  const payables = useRpc<any[]>('open_payables', { limit: 500 }, []);
  const report = useRpc<any>('financial_report', { date_from: from, date_to: to }, [from, to]);

  const rows = ledger.data ?? [];
  const byType = useMemo(() => {
    const m: Record<string, { income: number; expense: number; count: number }> = {};
    for (const r of rows) {
      const e = (m[r.type] ??= { income: 0, expense: 0, count: 0 });
      e.count++;
      const v = Number(r.cash_change);
      if (v > 0) e.income += v;
      else e.expense += -v;
    }
    return m;
  }, [rows]);

  const totalPayables = (payables.data ?? []).reduce((s, p) => s + Number(p.unpaid_usd), 0);

  const doVoid = async () => {
    if (!voidTarget) return;
    try {
      await rpc('void_transaction', { id: voidTarget.id, reason: 'إلغاء من مركز الحركات' });
      pushToast('success', 'تم إلغاء الحركة');
      setVoidTarget(null);
      ledger.refresh();
      report.refresh();
    } catch (e) {
      pushToast('error', 'تعذر الإلغاء', (e as Error).message);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">الإيرادات والمصروفات</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            سجّل عدة حركات معًا. لا تحتاج لاختيار حسابات مدينة ودائنة — تُنشأ القيود والخزينة تلقائيًا.
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>
          <Icon.plus /> حركة جديدة
        </Button>
      </div>

      <div className="flex gap-1 border-b border-ink-200 dark:border-ink-700">
        <button onClick={() => setTab('all')}
          className={`-mb-px border-b-2 px-3 py-1.5 text-[12px] font-medium ${tab === 'all' ? 'border-brand-600 text-brand-700 dark:text-brand-200' : 'border-transparent text-ink-500'}`}>
          كل الحركات
        </button>
        <button onClick={() => setTab('payables')}
          className={`-mb-px flex items-center gap-1 border-b-2 px-3 py-1.5 text-[12px] font-medium ${tab === 'payables' ? 'border-brand-600 text-brand-700 dark:text-brand-200' : 'border-transparent text-ink-500'}`}>
          تكاليف مستحقة
          {payables.data && payables.data.length > 0 && (
            <span className="grid size-4 place-items-center rounded-full bg-[var(--color-due)] text-[9px] text-white">{payables.data.length}</span>
          )}
        </button>
      </div>

      {tab === 'all' && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {(['income', 'expense', 'cost', 'payment', 'withdrawal', 'exchange'] as const).map((k) => {
              const d = byType[k];
              return (
                <div key={k} className="card px-2.5 py-2">
                  <div className="text-[10px] text-ink-400">{txTypeLabel(k)}</div>
                  <div className={`num text-[13px] font-bold ${k === 'income' ? 'text-[var(--color-profit)]' : k === 'exchange' ? 'text-ink-600 dark:text-ink-300' : 'text-ink-800 dark:text-ink-100'}`}>
                    {money((d?.income ?? 0) - (d?.expense ?? 0))}
                  </div>
                  <div className="text-[10px] text-ink-400">{d?.count ?? 0} حركة</div>
                </div>
              );
            })}
          </div>

          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-center gap-1.5 border-b border-ink-200 p-2 dark:border-ink-700">
              <Select value={type} onChange={(e) => setType(e.target.value)} className="input-sm w-36">
                <option value="">كل الأنواع</option>
                <option value="income">تحصيل</option>
                <option value="expense">مصروف</option>
                <option value="cost">تكلفة</option>
                <option value="payment">سداد مورد</option>
                <option value="withdrawal">سحب</option>
                <option value="return">إرجاع</option>
                <option value="transfer_in">تحويل داخل</option>
                <option value="transfer_out">تحويل خارج</option>
                <option value="exchange">تحويل عملة</option>
              </Select>
              <Select value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)} className="input-sm w-36">
                <option value="">كل الخزائن</option>
                {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input-sm w-36" />
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input-sm w-36" />
              <Button size="sm" variant="ghost" onClick={() => ledger.refresh()}><Icon.refresh /></Button>
              <span className="ms-auto text-[11px] text-ink-400">{rows.length} حركة</span>
            </div>
            <div className="max-h-[calc(100dvh-26rem)] overflow-auto scroll-thin">
              <table className="grid-table w-full text-[12px]">
                <thead>
                  <tr>
                    <th>#</th><th>التاريخ</th><th>النوع</th><th>الدولة</th><th>الطريقة</th><th>الملف</th><th>البيان</th>
                    <th>المبلغ</th><th>USD</th><th>تأثير نقدي</th><th>الخزينة</th><th />
                  </tr>
                </thead>
                <tbody>
                  {ledger.loading ? <SkeletonRows rows={10} cols={12} /> : rows.length === 0 ? (
                    <tr><td colSpan={12} className="py-8 text-center text-ink-400">لا توجد حركات في هذه الفترة.</td></tr>
                  ) : rows.map((r: any) => (
                    <tr key={r.id}>
                      <td className="num text-ink-400">{r.tx_no}</td>
                      <td className="ltr-force">{formatDate(r.tx_date)}</td>
                      <td>{txTypeLabel(r.type)}</td>
                      <td className="text-ink-500">{r.country_code ? scopeLabel(r.country_code) : '—'}</td>
                      <td className="text-ink-500">{r.method ? methodLabel(r.method) : '—'}</td>
                      <td className="ltr-force">{r.file_number ?? '—'}</td>
                      <td className="max-w-64 truncate" title={r.description}>{r.description || '—'}</td>
                      <td className="num">{money(r.amount)} {r.currency}</td>
                      <td className="num">{money(r.amount_usd)}</td>
                      <td className={`num font-medium ${Number(r.cash_change) > 0 ? 'text-[var(--color-profit)]' : Number(r.cash_change) < 0 ? 'text-[var(--color-loss)]' : 'text-ink-400'}`}>
                        {money(r.cash_change)}
                      </td>
                      <td className="text-ink-500">{treasuries.find((t) => t.id === r.treasury_id)?.name ?? '—'}</td>
                      <td className="text-end">
                        <Button size="xs" variant="ghost" onClick={() => setVoidTarget(r)} aria-label="إلغاء">
                          <Icon.undo className="size-3.5" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {tab === 'payables' && (
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-ink-200 p-2 text-[12px] dark:border-ink-700">
            <span className="text-ink-500">إجمالي التكاليف غير المسددة (بنود التكلفة الفعلية)</span>
            <span className="num font-bold text-[var(--color-due)]">{money(totalPayables, 'USD')}</span>
          </div>
          <div className="overflow-auto scroll-thin">
            <table className="grid-table w-full text-[12px]">
              <thead>
                <tr>
                  <th>#</th><th>التاريخ</th><th>الملف</th><th>المورد / البيان</th><th>المبلغ</th><th>USD</th><th>EGP</th>
                  <th>غير مسدد USD</th><th>غير مسدد EGP</th><th />
                </tr>
              </thead>
              <tbody>
                {payables.loading ? <SkeletonRows rows={6} cols={10} /> : (payables.data ?? []).length === 0 ? (
                  <tr><td colSpan={10} className="py-8 text-center text-ink-400">لا توجد تكاليف غير مسددة 🎉</td></tr>
                ) : (payables.data ?? []).map((p) => (
                  <tr key={p.cost_id}>
                    <td className="num text-ink-400">{p.tx_no}</td>
                    <td className="ltr-force">{formatDate(p.tx_date)}</td>
                    <td className="ltr-force"><Link href={`/files/${p.file_id}?pay=${p.cost_id}`} className="text-brand-700 dark:text-brand-200">{p.file_number}</Link></td>
                    <td className="max-w-64 truncate">{p.supplier}</td>
                    <td className="num">{money(p.amount)} {p.currency}</td>
                    <td className="num">{money(p.amount_usd)}</td>
                    <td className="num">{money(p.amount_egp)}</td>
                    <td className="num font-semibold text-[var(--color-due)]">{money(p.unpaid_usd)}</td>
                    <td className="num">{money(p.unpaid_egp)}</td>
                    <td className="text-end">
                      <Link href={`/files/${p.file_id}?pay=${p.cost_id}`} className="btn btn-xs">سداد</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="حركة جديدة" size="md"
        subtitle="التحصيلات والتكاليف تُسجَّل من داخل الملف — لأن الخزنة والدولة تُحسبان منه تلقائيًا.">
        <div className="space-y-3">
          <div className="rounded-lg bg-ink-50 p-2.5 text-[11px] leading-relaxed text-ink-500 dark:bg-ink-900 dark:text-ink-300">
            لكل حركة «دولة» و«طريقة دفع» و«خزنة» مشتقة من نوع الملف:
            <ul className="mt-1 list-inside list-disc">
              <li>ملف مصر ← خزنة مصر (جنيه أو دولار)</li>
              <li>ملف الأردن ← خزنة الأردن بالدولار فقط</li>
              <li>ملف الفيزا ← التحصيل للخزنة الأساسية، والسداد من خزنة الفيزا وحدها</li>
            </ul>
          </div>
          <Field label="اختر الملف">
            <Select value={formFileId} onChange={(e) => setFormFileId(e.target.value)}>
              <option value="">— اختر ملفًا —</option>
              {(files.data?.rows ?? []).map((f: any) => (
                <option key={f.id} value={f.id}>{f.file_number} — {f.file_name} ({scopeLabel(f.scope)})</option>
              ))}
            </Select>
          </Field>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="primary" disabled={!formFileId}
              onClick={() => router.push(`/files/${formFileId}?add=income`)}>
              <Icon.plus /> تحصيل
            </Button>
            <Button size="sm" disabled={!formFileId}
              onClick={() => router.push(`/files/${formFileId}?add=cost`)}>
              <Icon.receipt /> تكلفة فعلية
            </Button>
            <Button size="sm" variant="ghost"
              onClick={() => router.push('/withdrawals')}>
              <Icon.arrowUp /> سحب
            </Button>
            <Button size="sm" variant="ghost" onClick={() => router.push('/treasury')}>
              <Icon.swap /> تحويل بين الخزائن
            </Button>
          </div>
          <p className="text-[10px] text-ink-400">
            الحركات المُرحّلة لا تُعدَّل مباشرة — تُلغى بحركة عكسية مرتبطة للحفاظ على الأثر المحاسبي.
          </p>
        </div>
      </Modal>

      <ConfirmDialog
        open={!!voidTarget}
        onClose={() => setVoidTarget(null)}
        onConfirm={doVoid}
        tone="danger"
        title="إلغاء حركة"
        body={`سيتم إلغاء الحركة #${voidTarget?.tx_no} وإنشاء قيد عكسي مرتبط.`}
        confirmLabel="إلغاء الحركة"
      />
    </div>
  );
}
