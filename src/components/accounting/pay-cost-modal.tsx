'use client';

import { useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast } from '@/lib/client/hooks';
import { money, parseAmount, today } from '@/lib/shared/format';
import { methodLabel } from '@/lib/shared/labels';
import type { FileCost } from '@/lib/shared/types';
import { Button, Field, Icon, Input, Modal, Select } from '@/components/ui';

/**
 * Settling one cost line. The amount may be partial; the box is resolved by the
 * server from the cost's country, its currency and the payment method, so the
 * user cannot move money into the wrong treasury.
 */
export function PayCostModal({
  cost,
  fileType,
  onClose,
  onPaid,
}: {
  cost: FileCost | null;
  fileType: string;
  onClose: () => void;
  onPaid: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'cash' | 'bank'>('cash');
  const [date, setDate] = useState(today());
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isVisa = fileType === 'visa_only';
  const due = Number(cost?.remaining ?? 0);
  const value = amount ? parseAmount(amount) : due;

  async function submit() {
    if (!cost) return;
    setError(null);
    if (value <= 0) return setError('أدخل مبلغًا صحيحًا');
    if (value > due + 0.004) return setError(`المبلغ أكبر من المتبقي على هذه التكلفة (${money(due, cost.currency)})`);
    setBusy(true);
    try {
      await rpc('pay_file_cost', {
        cost_id: cost.id,
        amount: value,
        method,
        tx_date: date,
        description: reference.trim() || null,
      });
      pushToast('success', 'تم سداد التكلفة',
        isVisa ? 'خُصم من خزنة الفيزا وحدها' : 'خُصم من الخزينة المطابقة للدولة والعملة');
      setAmount('');
      setReference('');
      onPaid();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const account = isVisa
    ? 'خزنة الفيزا (دولار)'
    : cost?.country_code === 'JO'
      ? 'خزنة الأردن (دولار)'
      : method === 'bank'
        ? `خزنة البنك (${cost?.currency ?? 'USD'})`
        : `خزنة مصر (${cost?.currency ?? 'USD'})`;

  return (
    <Modal
      open={!!cost}
      onClose={onClose}
      title="سداد تكلفة"
      subtitle="تُخصم من الخزينة الصحيحة تلقائيًا — ولا تُنشئ تكلفة جديدة ولا تُغيّر إجمالي التكلفة"
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>إلغاء</Button>
          <Button variant="primary" loading={busy} onClick={submit}>ترحيل السداد</Button>
        </>
      }
    >
      <div className="space-y-2">
        <div className="rounded-lg bg-ink-50 px-2.5 py-2 text-[12px] dark:bg-ink-900">
          <div className="flex justify-between"><span className="text-ink-500">التكلفة</span><span className="num">{money(cost?.amount, cost?.currency)}</span></div>
          <div className="flex justify-between"><span className="text-ink-500">المتبقي</span><span className="num font-semibold text-[var(--color-due)]">{money(due, cost?.currency)}</span></div>
          <div className="mt-0.5 flex justify-between text-[11px] text-ink-400">
            <span>من الخزنة</span><span>{account}</span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="المبلغ" hint={`بالـ ${cost?.currency ?? ''}`}>
            <Input numeric value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(due)} />
          </Field>
          <Field label="الطريقة">
            <Select value={method} disabled={isVisa} onChange={(e) => setMethod(e.target.value as 'cash' | 'bank')}>
              <option value="cash">{methodLabel('cash')}</option>
              {!isVisa && <option value="bank">{methodLabel('bank')}</option>}
            </Select>
          </Field>
          <Field label="التاريخ">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="البيان">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="اختياري" />
          </Field>
        </div>
        <div className="flex items-center justify-between rounded-lg bg-brand-50 px-2.5 py-1.5 text-[11px] text-brand-800 dark:bg-brand-900/40 dark:text-brand-100">
          <span>سيُخصم</span>
          <span className="num font-bold">{money(value, cost?.currency)}</span>
        </div>
        {error && <p className="rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
      </div>
    </Modal>
  );
}
