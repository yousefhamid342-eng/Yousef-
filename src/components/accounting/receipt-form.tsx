'use client';

import { useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast } from '@/lib/client/hooks';
import { money, parseAmount, today } from '@/lib/shared/format';
import { methodLabel, scopeLabel } from '@/lib/shared/labels';
import { Button, Field, Icon, Input, Select } from '@/components/ui';

/**
 * A client receipt. The treasury box is NOT chosen by hand: the server resolves
 * it from country + currency + method + file type, so a Jordan file can never
 * land its money in the Egypt box and vice versa.
 */
export function ReceiptForm({
  fileId,
  scope,
  fileType,
  currency: fileCurrency,
  onSaved,
}: {
  fileId: string;
  scope: 'EG' | 'JO' | 'BOTH';
  fileType: string;
  currency: 'USD' | 'EGP';
  onSaved: () => void;
}) {
  const isVisa = fileType === 'visa_only';
  const isJordanOnly = scope === 'JO' || isVisa;

  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>(isJordanOnly ? 'USD' : fileCurrency);
  const [country, setCountry] = useState<'EG' | 'JO'>('EG');
  const [method, setMethod] = useState<'cash' | 'bank'>('cash');
  const [date, setDate] = useState(today());
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const value = parseAmount(amount);

  const destination = useMemo(() => {
    if (isVisa) return 'الخزنة الأساسية (دولار)';
    const c = scope === 'BOTH' ? country : scope;
    const cur = c === 'JO' ? 'USD' : currency;
    return method === 'bank' ? `خزنة البنك (${cur})` : `خزنة ${c === 'JO' ? 'الأردن' : 'مصر'} (${cur})`;
  }, [isVisa, scope, country, currency, method]);

  async function submit() {
    setError(null);
    if (value <= 0) return setError('المبلغ يجب أن يكون أكبر من صفر');
    if (isVisa && method === 'bank') return setError('ملفات الفيزا تُحصّل نقدًا في الخزنة فقط');
    setBusy(true);
    try {
      await rpc('record_receipt', {
        file_id: fileId,
        amount: value,
        currency: isJordanOnly ? 'USD' : currency,
        country_code: isVisa ? 'EG' : scope === 'BOTH' ? country : scope,
        method,
        tx_date: date,
        description: reference.trim() || null,
      });
      pushToast('success', 'تم تسجيل التحصيل', `${money(value, isJordanOnly ? 'USD' : currency)} → ${destination}`);
      setAmount('');
      setReference('');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {isVisa && (
        <div className="col-span-full rounded-lg bg-brand-50 px-2.5 py-1.5 text-[11px] text-brand-800 dark:bg-brand-900/40 dark:text-brand-100">
          ملف فيزا: التحصيل بالدولار في الخزنة الأساسية فقط. تخصيص المال للفيزا يتم بتحويل داخلي من الخزنة الأساسية إلى خزنة الفيزا — وليس إيرادًا ولا مصروفًا.
        </div>
      )}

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

      {!isVisa && scope === 'BOTH' && (
        <Field label="الدولة" hint="ملف مشترك: كل حركة تُوسم بالدولة">
          <Select value={country} onChange={(e) => setCountry(e.target.value as 'EG' | 'JO')}>
            <option value="EG">مصر</option>
            <option value="JO">الأردن — دولار فقط</option>
          </Select>
        </Field>
      )}

      <Field label="الطريقة" hint={isVisa ? 'نقدي فقط' : undefined}>
        <Select value={method} disabled={isVisa} onChange={(e) => setMethod(e.target.value as 'cash' | 'bank')}>
          <option value="cash">{methodLabel('cash')}</option>
          {!isVisa && <option value="bank">{methodLabel('bank')}</option>}
        </Select>
      </Field>

      <Field label="التاريخ">
        <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>

      <Field label="البيان / رقم الإيصال" className="col-span-2">
        <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="اختياري" />
      </Field>

      <div className="col-span-full flex flex-wrap items-center gap-2">
        <div className="rounded-lg bg-ink-50 px-2 py-1 text-[11px] text-ink-600 dark:bg-ink-900 dark:text-ink-300">
          سيُقيَّد في: <span className="font-semibold text-ink-800 dark:text-ink-100">{destination}</span>
          {!isVisa && scope === 'BOTH' && <span className="text-ink-400"> · {scopeLabel(country)}</span>}
        </div>
        <Button size="sm" variant="primary" className="ms-auto" loading={busy} onClick={submit}>
          <Icon.check /> ترحيل التحصيل
        </Button>
      </div>

      {error && (
        <p className="col-span-full rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>
      )}
    </div>
  );
}
