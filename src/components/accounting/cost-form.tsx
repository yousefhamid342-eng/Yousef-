'use client';

import { useEffect, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast } from '@/lib/client/hooks';
import { money, parseAmount, today } from '@/lib/shared/format';
import { COST_TYPES, costTypeLabel, scopeLabel } from '@/lib/shared/labels';
import { Button, Field, Icon, Input, Select } from '@/components/ui';

/**
 * A real cost line: the only thing that becomes a file's cost.
 *
 * Unpaid cost raises the file's cost and its payables — and moves no cash.
 * Paying it later settles from the box the country/currency/method resolve to.
 */
export function CostForm({
  fileId,
  scope,
  fileType,
  onSaved,
}: {
  fileId: string;
  scope: 'EG' | 'JO' | 'BOTH';
  fileType: string;
  onSaved: () => void;
}) {
  const isVisa = fileType === 'visa_only';
  const isJordanOnly = scope === 'JO' || isVisa;

  const [costType, setCostType] = useState(isVisa ? 'visa' : 'service');
  const [country, setCountry] = useState<'EG' | 'JO'>('EG');
  const [supplier, setSupplier] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>(isJordanOnly ? 'USD' : 'EGP');
  const [date, setDate] = useState(today());
  const [dueDate, setDueDate] = useState('');
  const [description, setDescription] = useState('');
  const [payNow, setPayNow] = useState(true);
  const [method, setMethod] = useState<'cash' | 'bank'>('cash');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Jordan is USD-only; the server rejects anything else at the constraint.
  useEffect(() => {
    if (country === 'JO' && scope === 'BOTH') setCurrency('USD');
  }, [country, scope]);

  const value = parseAmount(amount);

  async function submit() {
    setError(null);
    if (value <= 0) return setError('المبلغ يجب أن يكون أكبر من صفر');
    const effCountry = scope === 'BOTH' ? country : scope;
    if (effCountry === 'JO' && currency !== 'USD') return setError('الأردن بالدولار فقط');
    setBusy(true);
    try {
      const cost = await rpc<{ id: string }>('add_file_cost', {
        file_id: fileId,
        cost_type: costType,
        country_code: effCountry,
        supplier: supplier.trim() || null,
        amount: value,
        currency,
        tx_date: date,
        due_date: dueDate || null,
        description: description.trim() || null,
      });
      if (payNow && cost?.id) {
        await rpc('pay_file_cost', {
          cost_id: cost.id,
          amount: value,
          tx_date: date,
          method,
          description: description.trim() || null,
        });
      }
      pushToast(
        'success',
        payNow ? 'تم تسجيل التكلفة وسدادها' : 'تم تسجيل تكلفة غير مسددة',
        payNow
          ? 'خُصمت من الخزينة الصحيحة حسب الدولة والعملة والطريقة'
          : 'زادت تكلفة الملف والمستحق على المورد — بدون أي حركة نقدية',
      );
      setAmount('');
      setSupplier('');
      setDescription('');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <Field label="النوع">
        <Select value={costType} onChange={(e) => setCostType(e.target.value)}>
          {COST_TYPES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </Select>
      </Field>

      {scope === 'BOTH' && (
        <Field label="الدولة" hint="ملف مشترك: التكلفة تُنسب لدولة">
          <Select value={country} onChange={(e) => setCountry(e.target.value as 'EG' | 'JO')}>
            <option value="EG">مصر</option>
            <option value="JO">الأردن</option>
          </Select>
        </Field>
      )}

      <Field label="المورد">
        <Input value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="اختياري" />
      </Field>

      <Field label="المبلغ">
        <div className="flex gap-1">
          <Input numeric inputMode="decimal" value={amount} autoFocus
            onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
          <Select value={currency} className="w-20" disabled={isJordanOnly}
            onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')}>
            <option value="USD">USD</option>
            <option value="EGP">EGP</option>
          </Select>
        </div>
      </Field>

      <Field label="التاريخ">
        <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>

      <Field label="تاريخ الاستحقاق">
        <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
      </Field>

      <Field label="البيان" className="col-span-2">
        <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="وصف مختصر" />
      </Field>

      <div className="col-span-full flex flex-wrap items-center gap-2 rounded-lg bg-ink-50 px-2.5 py-2 dark:bg-ink-900">
        <label className="flex items-center gap-1.5 text-[11px]">
          <input type="checkbox" checked={payNow} className="size-3.5 accent-brand-600"
            onChange={(e) => setPayNow(e.target.checked)} />
          سدادها الآن من الخزينة
        </label>
        {payNow && (
          <Select value={method} className="input-sm w-32" onChange={(e) => setMethod(e.target.value as 'cash' | 'bank')}>
            <option value="cash">نقدي</option>
            <option value="bank">بنك / تحويل</option>
          </Select>
        )}
        {!payNow && (
          <span className="text-[11px] text-[var(--color-due)]">
            ستُسجَّل كمستحقة — تزيد تكلفة الملف والمستحق على المورد بدون أي حركة نقدية
          </span>
        )}
        <Button size="sm" variant="primary" className="ms-auto" loading={busy} onClick={submit}>
          <Icon.check /> {payNow ? 'تسجيل وسداد' : 'تسجيل التكلفة'}
        </Button>
      </div>

      {isVisa && (
        <p className="col-span-full rounded bg-brand-50 px-2 py-1 text-[11px] text-brand-800 dark:bg-brand-900/40 dark:text-brand-100">
          تكلفة الفيزا تُسدد من <b>خزنة الفيزا فقط</b> — والسداد لا يُحتسب إيرادًا ولا مصروفًا على الملف.
        </p>
      )}
      {!isVisa && scope === 'BOTH' && (
        <p className="col-span-full text-[10px] text-ink-400">
          التكلفة ستُنسب إلى {scopeLabel(country)} ويُسدّد من خزنة {country === 'JO' ? 'الأردن' : 'مصر'}.
        </p>
      )}
      {error && <p className="col-span-full rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
    </div>
  );
}
