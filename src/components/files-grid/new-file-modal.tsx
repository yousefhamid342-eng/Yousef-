'use client';

import { useEffect, useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { money, parseAmount, today } from '@/lib/shared/format';
import type { FileRow, Treasury } from '@/lib/shared/types';
import { Button, Field, Icon, Input, Modal, Select } from '@/components/ui';
import { useApp } from '@/components/app-shell';

/**
 * Quick file creation — only the essentials. Everything else can be added
 * later from the grid or the file page. The server generates the file number,
 * posts the sale invoice and (optionally) records the first receipt.
 */
export function NewFileModal({
  open,
  onClose,
  onCreated,
  customers,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (row: FileRow) => void;
  customers: { id: string; name: string }[];
}) {
  const { boot } = useApp();
  const [fileName, setFileName] = useState('');
  const [customer, setCustomer] = useState('');
  const [sellingPrice, setSellingPrice] = useState('');
  const [estimatedCost, setEstimatedCost] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('USD');
  const [date, setDate] = useState(today());
  const [initialPayment, setInitialPayment] = useState('');
  const [initialTreasury, setInitialTreasury] = useState('');
  const [notes, setNotes] = useState('');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const treasuries = (boot?.treasuries ?? []) as Treasury[];

  useEffect(() => {
    if (!open) return;
    const match = treasuries.find((t) => t.currency === currency && t.is_active);
    setInitialTreasury(match?.id ?? treasuries[0]?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, currency, boot?.treasuries?.length]);

  const preview = useMemo(() => {
    const sp = parseAmount(sellingPrice);
    const ec = parseAmount(estimatedCost);
    const rate = Number(boot?.latest_rate ?? 50);
    const toUsd = (v: number) => (currency === 'USD' ? v : v / rate);
    const profit = toUsd(sp) - toUsd(ec);
    return { sp, ec, rate, profit, profitUsd: profit };
  }, [sellingPrice, estimatedCost, currency, boot?.latest_rate]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!fileName.trim()) {
      setError('اسم الملف مطلوب');
      return;
    }
    setBusy(true);
    try {
      const row = await rpc<FileRow>('create_file', {
        file_name: fileName.trim(),
        customer_name: customer.trim(),
        selling_price: parseAmount(sellingPrice),
        estimated_cost: parseAmount(estimatedCost),
        selling_currency: currency,
        estimated_currency: currency,
        file_date: date,
        notes: notes.trim() || null,
        initial_payment_amount: parseAmount(initialPayment),
        initial_payment_currency: currency,
        initial_payment_treasury: parseAmount(initialPayment) > 0 ? initialTreasury : null,
      });
      onCreated(row);
      // reset for the next entry (fast data entry)
      setFileName('');
      setCustomer('');
      setSellingPrice('');
      setEstimatedCost('');
      setInitialPayment('');
      setNotes('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="ملف جديد"
      subtitle="البيانات الأساسية فقط — يمكنك إكمال الباقي لاحقًا"
      size="md"
      footer={
        <>
          <Button type="button" onClick={onClose}>إلغاء</Button>
          <Button type="button" variant="primary" loading={busy} onClick={submit}>
            <Icon.plus /> إنشاء الملف
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-3">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <Field label="اسم الملف *" className="sm:col-span-2">
            <Input
              autoFocus
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              placeholder="مثال: توريد أجهزة — مشروع النيل"
              required
            />
          </Field>

          <Field label="اسم العميل" hint="اختياري — سيُنشأ سجل عميل تلقائيًا إن لم يوجد">
            <Input
              value={customer}
              onChange={(e) => setCustomer(e.target.value)}
              placeholder="اسم العميل"
              list="customers-list"
            />
            <datalist id="customers-list">
              {customers.map((c) => <option key={c.id} value={c.name} />)}
            </datalist>
          </Field>

          <Field label="التاريخ">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>

          <Field label="سعر البيع">
            <div className="flex gap-1">
              <Input numeric inputMode="decimal" value={sellingPrice}
                onChange={(e) => setSellingPrice(e.target.value)} placeholder="0.00" />
              <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')} className="w-24">
                <option value="USD">USD</option>
                <option value="EGP">EGP</option>
              </Select>
            </div>
          </Field>

          <Field label="التكلفة التقديرية">
            <Input numeric inputMode="decimal" value={estimatedCost}
              onChange={(e) => setEstimatedCost(e.target.value)} placeholder="0.00" />
          </Field>
        </div>

        <div className="rounded-lg bg-ink-50 p-2.5 text-[12px] dark:bg-ink-900">
          <div className="flex items-center justify-between">
            <span className="text-ink-500">الربح المتوقع</span>
            <span className={`num font-semibold ${preview.profit >= 0 ? 'text-[var(--color-profit)]' : 'text-[var(--color-loss)]'}`}>
              {money(preview.profitUsd, 'USD')}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between text-[11px] text-ink-400">
            <span>سعر الصرف المستخدم</span>
            <span className="num">1 USD = {preview.rate.toFixed(2)}</span>
          </div>
        </div>

        <button type="button" onClick={() => setMore((v) => !v)}
          className="flex items-center gap-1 text-[11px] font-medium text-brand-700 dark:text-brand-200">
          {more ? <Icon.chevronUp className="size-3.5" /> : <Icon.chevronDown className="size-3.5" />}
          خيارات إضافية
        </button>

        {more && (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field label="دفعة مقدمة من العميل" hint="تُسجَّل في الخزينة فورًا">
              <Input numeric inputMode="decimal" value={initialPayment}
                onChange={(e) => setInitialPayment(e.target.value)} placeholder="0.00" />
            </Field>
            <Field label="خزينة التحصيل">
              <Select value={initialTreasury} onChange={(e) => setInitialTreasury(e.target.value)}>
                {treasuries.filter((t) => t.is_active).map((t) => (
                  <option key={t.id} value={t.id}>{t.name} ({t.currency})</option>
                ))}
              </Select>
            </Field>
            <Field label="ملاحظات" className="sm:col-span-2">
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="اختياري" />
            </Field>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-1.5 rounded-lg bg-loss/10 px-2.5 py-2 text-[12px] text-loss">
            <Icon.warning className="mt-0.5 size-3.5 shrink-0" /> {error}
          </div>
        )}
        <button type="submit" className="hidden" aria-hidden />
      </form>
    </Modal>
  );
}
