'use client';

import { useEffect, useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { money, parseAmount, today } from '@/lib/shared/format';
import type { Category, Treasury } from '@/lib/shared/types';
import { Button, Field, Icon, Input, Select } from '@/components/ui';
import { useApp } from '@/components/app-shell';

export type TxKind = 'income' | 'expense' | 'cost' | 'withdrawal' | 'return';

export type DraftTx = {
  id: string;
  type: TxKind;
  amount: string;
  currency: 'USD' | 'EGP';
  exchange_rate: string;
  treasury_id: string;
  tx_date: string;
  description: string;
  category: string;
  is_paid: boolean;
  subtype?: string;
  person_name?: string;
};

let seq = 0;
export function blankDraft(over: Partial<DraftTx> = {}): DraftTx {
  return {
    id: `d${++seq}`,
    type: 'expense',
    amount: '',
    currency: 'USD',
    exchange_rate: '',
    treasury_id: '',
    tx_date: today(),
    description: '',
    category: 'materials',
    is_paid: true,
    ...over,
  };
}

export function transactionPayload(d: DraftTx, fileId?: string | null) {
  return {
    file_id: fileId ?? null,
    type: d.type,
    amount: parseAmount(d.amount),
    currency: d.currency,
    exchange_rate: d.exchange_rate ? parseAmount(d.exchange_rate) : null,
    treasury_id: d.treasury_id,
    tx_date: d.tx_date,
    description: d.description,
    category: d.type === 'expense' || d.type === 'cost' ? d.category : null,
    is_paid: d.type === 'cost' ? d.is_paid : true,
    subtype: d.subtype ?? null,
    person_name: d.person_name ?? null,
  };
}

/**
 * Multi-row fast entry. One row is the default; "+" adds more so several
 * expenses / receipts can be recorded at once. Debit/credit accounts are never
 * requested — the server derives journals, treasury movements and payables.
 */
export function TransactionForm({
  fileId,
  fileCurrency = 'USD',
  allowedKinds = ['income', 'expense', 'cost'],
  categories,
  treasuries,
  onSaved,
  defaultKind = 'expense',
  compactMode = false,
}: {
  fileId?: string | null;
  fileCurrency?: 'USD' | 'EGP';
  allowedKinds?: TxKind[];
  categories: Category[];
  treasuries: Treasury[];
  onSaved: (count: number) => void;
  defaultKind?: TxKind;
  compactMode?: boolean;
}) {
  const { boot } = useApp();
  const [rows, setRows] = useState<DraftTx[]>([blankDraft({ type: defaultKind, currency: fileCurrency })]);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ row: number; message: string }[]>([]);
  const [confirmed, setConfirmed] = useState(false);

  const defaultTreasury = useMemo(
    () => (cur: string) => treasuries.find((t) => t.currency === cur && t.is_active)?.id ?? '',
    [treasuries],
  );

  useEffect(() => {
    setRows((prev) => prev.map((r) => (r.treasury_id ? r : { ...r, treasury_id: defaultTreasury(r.currency) })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treasuries.length]);

  const update = (id: string, patch: Partial<DraftTx>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    setConfirmed(false);
  };

  const rate = Number(boot?.latest_rate ?? 50);
  const convert = (d: DraftTx) => {
    const amt = parseAmount(d.amount);
    const r = d.exchange_rate ? parseAmount(d.exchange_rate) : rate;
    return d.currency === 'USD' ? { usd: amt, egp: amt * r, rate: r } : { usd: r > 0 ? amt / r : 0, egp: amt, rate: r };
  };

  const total = rows.reduce(
    (acc, r) => {
      const c = convert(r);
      return { usd: acc.usd + c.usd, egp: acc.egp + c.egp };
    },
    { usd: 0, egp: 0 },
  );

  async function save() {
    const payloadRows = rows.map((r) => transactionPayload(r, fileId));
    const firstError = payloadRows.findIndex((p) => !p.amount || p.amount <= 0);
    if (firstError >= 0) {
      setErrors([{ row: firstError + 1, message: 'المبلغ يجب أن يكون أكبر من صفر' }]);
      return;
    }
    if (payloadRows.some((p) => !p.treasury_id)) {
      setErrors([{ row: 0, message: 'اختر الخزينة لكل صف' }]);
      return;
    }
    if (!confirmed) {
      setConfirmed(true);
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      if (rows.length === 1) {
        await rpc('add_transaction', payloadRows[0]);
        onSaved(1);
      } else {
        const res = await rpc<{ created: number; errors: { row: number; message: string }[] }>(
          'add_transactions_bulk', { rows: payloadRows },
        );
        setErrors(res.errors);
        onSaved(res.created);
      }
      setRows([blankDraft({ type: defaultKind, currency: fileCurrency })]);
      setConfirmed(false);
    } catch (e) {
      setErrors([{ row: 0, message: (e as Error).message }]);
      setConfirmed(false);
    } finally {
      setBusy(false);
    }
  }

  const kinds = allowedKinds.map((k) => ({
    value: k,
    label: k === 'income' ? 'تحصيل' : k === 'expense' ? 'مصروف' : k === 'cost' ? 'تكلفة' : k === 'withdrawal' ? 'سحب' : 'إرجاع',
  }));

  return (
    <div className="space-y-2">
      {rows.map((d, i) => {
        const conv = convert(d);
        const cats = categories.filter((c) =>
          d.type === 'expense' ? true : c.kind === 'cost',
        );
        return (
          <div key={d.id} className="rounded-lg border border-ink-200 bg-white p-2 dark:border-ink-600 dark:bg-ink-800">
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-12">
              <div className="col-span-2 lg:col-span-2">
                <span className="label">النوع</span>
                <Select value={d.type} className="input-sm" onChange={(e) => update(d.id, { type: e.target.value as TxKind })}>
                  {kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                </Select>
              </div>
              <div className="col-span-2 lg:col-span-2">
                <span className="label">المبلغ</span>
                <div className="flex gap-1">
                  <Input numeric className="input-sm" inputMode="decimal" value={d.amount} autoFocus={i === 0}
                    onChange={(e) => update(d.id, { amount: e.target.value })} placeholder="0.00" />
                  <Select value={d.currency} className="input-sm w-20"
                    onChange={(e) => update(d.id, { currency: e.target.value as 'USD' | 'EGP', treasury_id: defaultTreasury(e.target.value) })}>
                    <option value="USD">USD</option>
                    <option value="EGP">EGP</option>
                  </Select>
                </div>
              </div>
              <div className="lg:col-span-2">
                <span className="label">سعر الصرف</span>
                <Input numeric className="input-sm" inputMode="decimal" value={d.exchange_rate}
                  placeholder={String(rate)} onChange={(e) => update(d.id, { exchange_rate: e.target.value })} />
              </div>
              <div className="col-span-2 lg:col-span-3">
                <span className="label">الخزينة</span>
                <Select value={d.treasury_id} className="input-sm" onChange={(e) => update(d.id, { treasury_id: e.target.value })}>
                  <option value="">— اختر —</option>
                  {treasuries.filter((tr) => tr.currency === d.currency && tr.is_active).map((tr) => (
                    <option key={tr.id} value={tr.id}>{tr.name}</option>
                  ))}
                </Select>
              </div>
              <div className="col-span-1 lg:col-span-1">
                <span className="label">التاريخ</span>
                <Input type="date" className="input-sm" value={d.tx_date} onChange={(e) => update(d.id, { tx_date: e.target.value })} />
              </div>
              {(d.type === 'expense' || d.type === 'cost') && (
                <div className="col-span-2 lg:col-span-2">
                  <span className="label">التصنيف</span>
                  <Select value={d.category} className="input-sm" onChange={(e) => update(d.id, { category: e.target.value })}>
                    {cats.map((c) => <option key={c.code} value={c.code}>{c.name_ar}</option>)}
                  </Select>
                </div>
              )}
              <div className="col-span-2 lg:col-span-4">
                <span className="label">البيان</span>
                <Input className="input-sm" value={d.description} onChange={(e) => update(d.id, { description: e.target.value })}
                  placeholder="وصف مختصر" />
              </div>
              {d.type === 'cost' && (
                <div className="col-span-2 flex items-end gap-1 lg:col-span-3">
                  <label className="flex h-8 flex-1 items-center gap-1.5 rounded-md border border-ink-200 px-2 text-[11px] dark:border-ink-600">
                    <input type="checkbox" checked={!d.is_paid} className="size-3.5 accent-brand-600"
                      onChange={(e) => update(d.id, { is_paid: !e.target.checked })} />
                    مستحقة غير مسددة (لم تُدفع بعد)
                  </label>
                </div>
              )}
            </div>

            <div className="mt-1.5 flex items-center justify-between border-t border-dashed border-ink-200 pt-1 text-[11px] dark:border-ink-600">
              <div className="flex items-center gap-2 text-ink-400">
                <span>المكافئ:</span>
                <span className="num font-medium text-ink-600 dark:text-ink-200">{money(conv.usd, 'USD')}</span>
                <span className="text-ink-300">·</span>
                <span className="num font-medium text-ink-600 dark:text-ink-200">{money(conv.egp, 'EGP')}</span>
                {d.type === 'cost' && d.is_paid && <span className="chip bg-[color-mix(in_oklab,var(--color-due)_12%,transparent)] text-[var(--color-due)]">تُسجَّل كمستحقة</span>}
              </div>
              <div className="flex items-center gap-1">
                {rows.length > 1 && <span className="text-[10px] text-ink-400">صف {i + 1}</span>}
                {rows.length > 1 && (
                  <Button size="xs" variant="ghost" onClick={() => setRows((prev) => prev.filter((r) => r.id !== d.id))}>
                    <Icon.trash className="size-3.5" />
                  </Button>
                )}
              </div>
            </div>
          </div>
        );
      })}

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => setRows((prev) => [...prev, blankDraft({ type: defaultKind, currency: fileCurrency, treasury_id: defaultTreasury(fileCurrency) })])}>
          <Icon.plus /> صف آخر
        </Button>
        <div className="ms-auto flex items-center gap-2 text-[11px] text-ink-500">
          <span>الإجمالي:</span>
          <span className="num font-semibold text-ink-800 dark:text-ink-100">{money(total.usd, 'USD')}</span>
          <span className="text-ink-300">/</span>
          <span className="num font-semibold text-ink-800 dark:text-ink-100">{money(total.egp, 'EGP')}</span>
        </div>
        <Button size="sm" variant={confirmed ? 'danger' : 'primary'} onClick={save} loading={busy}>
          {confirmed ? <><Icon.check /> تأكيد الترحيل</> : <><Icon.save /> حفظ وترحيل</>}
        </Button>
      </div>

      {!confirmed && rows.length > 0 && (
        <p className="text-[10px] text-ink-400">
          سيُطلب تأكيد قبل الترحيل. بعد الترحيل لا يمكن تعديل الحركة مباشرة — يمكن إلغاؤها بحركة عكسية مرتبطة للحفاظ على الأثر المحاسبي.
        </p>
      )}
      {errors.length > 0 && (
        <ul className="space-y-0.5 rounded-md bg-loss/10 px-2 py-1.5 text-[11px] text-loss">
          {errors.map((e, i) => <li key={i}>• {e.row ? `صف ${e.row}: ` : ''}{e.message}</li>)}
        </ul>
      )}
      {compactMode && null}
    </div>
  );
}
