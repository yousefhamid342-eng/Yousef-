'use client';

import { useEffect, useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { money, parseAmount, today } from '@/lib/shared/format';
import { fileTypeLabel, scopeLabel } from '@/lib/shared/labels';
import type { FileRow, NationalityRow } from '@/lib/shared/types';
import { Button, Field, Icon, Input, Modal, Select } from '@/components/ui';

/**
 * File creation, redesigned around the real-cost model.
 *
 * The estimated cost is gone: a file is created with its selling price and
 * nothing else. Real costs arrive later as cost lines, so creating a file
 * moves no cash at all — no invoice, no receipt.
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
  const nationalities = useRpc<NationalityRow[]>('nationalities_list', {}, []);

  const [fileName, setFileName] = useState('');
  const [customer, setCustomer] = useState('');
  const [fileType, setFileType] = useState<'regular' | 'visa_only'>('regular');
  const [scope, setScope] = useState<'EG' | 'JO' | 'BOTH'>('EG');
  const [nationality, setNationality] = useState('');
  const [otherNationality, setOtherNationality] = useState('');
  const [arrival, setArrival] = useState(today());
  const [persons, setPersons] = useState('1');
  const [sellingPrice, setSellingPrice] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('USD');
  const [notes, setNotes] = useState('');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Jordan and visa files are USD-only; the server refuses anything else, so the
  // form must not offer it in the first place.
  useEffect(() => {
    if (fileType === 'visa_only' || scope === 'JO') setCurrency('USD');
  }, [fileType, scope]);

  const isVisa = fileType === 'visa_only';
  const count = Math.max(1, Math.trunc(parseAmount(persons)) || 1);

  const preview = useMemo(() => {
    if (isVisa) {
      const up = parseAmount(unitPrice);
      const uc = parseAmount(unitCost);
      return { total: up * count, cost: uc * count, profit: (up - uc) * count };
    }
    return { total: parseAmount(sellingPrice), cost: 0, profit: parseAmount(sellingPrice) };
  }, [isVisa, unitPrice, unitCost, sellingPrice, count]);

  const nationalityValue = () =>
    nationality === '__other__' ? otherNationality.trim().toLowerCase() : nationality;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!fileName.trim()) return setError('اسم الملف مطلوب');
    if (!nationalityValue()) return setError('اختر الجنسية — أو أضف جنسية جديدة');
    setBusy(true);
    try {
      const row = await rpc<FileRow>('create_file', {
        file_name: fileName.trim(),
        customer_name: customer.trim(),
        file_type: fileType,
        scope: isVisa ? 'JO' : scope,
        nationality: nationalityValue(),
        arrival_date: arrival,
        file_date: arrival,
        persons: count,
        selling_price: isVisa ? 0 : parseAmount(sellingPrice),
        visa_unit_price: isVisa ? parseAmount(unitPrice) : null,
        visa_unit_cost: isVisa ? parseAmount(unitCost) : null,
        selling_currency: currency,
        notes: notes.trim() || null,
      });
      onCreated(row);
      setFileName('');
      setCustomer('');
      setSellingPrice('');
      setUnitPrice('');
      setUnitCost('');
      setPersons('1');
      setNotes('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addNationality() {
    const name = otherNationality.trim();
    if (!name) return pushToast('error', 'اكتب اسم الجنسية أولًا');
    try {
      await rpc('nationality_create', { name_ar: name });
      pushToast('success', `أُضيفت جنسية: ${name}`, 'متاحة الآن في كل الملفات الجديدة');
      setOtherNationality('');
      setNationality('__other__');
      void nationalities.refresh();
    } catch (e) {
      pushToast('error', 'تعذر إضافة الجنسية', (e as Error).message);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="ملف جديد"
      subtitle="لا تُسجَّل أي حركة نقدية عند إنشاء الملف — التحصيل والتكاليف تُضاف لاحقًا لكل حركة بتاريخها."
      size="lg"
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

          <Field label="نوع الملف" hint={isVisa ? 'فيزا فقط: بالدولار، مرتبط بخزنة الفيزا والخزنة الأساسية' : undefined}>
            <Select value={fileType} onChange={(e) => setFileType(e.target.value as 'regular' | 'visa_only')}>
              <option value="regular">ملف عادي</option>
              <option value="visa_only">فيزا فقط</option>
            </Select>
          </Field>

          {!isVisa && (
            <Field label="الدولة" hint="مصر أو الأردن أو الاثنان في ملف واحد مشترك">
              <Select value={scope} onChange={(e) => setScope(e.target.value as 'EG' | 'JO' | 'BOTH')}>
                <option value="EG">مصر</option>
                <option value="JO">الأردن — دولار فقط</option>
                <option value="BOTH">مصر والأردن (ملف مشترك)</option>
              </Select>
            </Field>
          )}

          <Field label="الجنسية *">
            <div className="flex gap-1">
              <Select value={nationality} onChange={(e) => setNationality(e.target.value)}>
                <option value="">— اختر —</option>
                {(nationalities.data ?? []).map((n) => (
                  <option key={n.code} value={n.code}>{n.name_ar}</option>
                ))}
                <option value="__other__">جنسية أخرى…</option>
              </Select>
              {nationality === '__other__' && (
                <Input value={otherNationality} onChange={(e) => setOtherNationality(e.target.value)}
                  placeholder="اكتب الجنسية" className="w-32" />
              )}
            </div>
            {nationality === '__other__' && (
              <button type="button" onClick={addNationality}
                className="mt-0.5 text-[10px] font-medium text-brand-700 dark:text-brand-200">
                + إضافتها للقائمة لتظهر لكل الملفات بدون تعديل كود
              </button>
            )}
          </Field>

          <Field label="تاريخ الوصول" hint="شهر الملف يُؤخذ من تاريخ الوصول">
            <Input type="date" value={arrival} onChange={(e) => setArrival(e.target.value)} />
          </Field>

          <Field label="عدد الأفراد">
            <Input numeric inputMode="numeric" value={persons} onChange={(e) => setPersons(e.target.value)} />
          </Field>

          {isVisa ? (
            <>
              <Field label="سعر الفيزا للفرد" hint={`الإجمالي = ${count} × السعر`}>
                <Input numeric inputMode="decimal" value={unitPrice}
                  onChange={(e) => setUnitPrice(e.target.value)} placeholder="0.00" />
              </Field>
              <Field label="تكلفة الفيزا للفرد" hint="تنزل مباشرة كتكلفة فعلية على الملف">
                <Input numeric inputMode="decimal" value={unitCost}
                  onChange={(e) => setUnitCost(e.target.value)} placeholder="0.00" />
              </Field>
            </>
          ) : (
            <Field label={`سعر البيع ${currency}`} className="sm:col-span-2">
              <div className="flex gap-1">
                <Input numeric inputMode="decimal" value={sellingPrice}
                  onChange={(e) => setSellingPrice(e.target.value)} placeholder="0.00" />
                <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')}
                  className="w-24" disabled={scope === 'JO'}>
                  <option value="USD">USD</option>
                  <option value="EGP">EGP</option>
                </Select>
              </div>
            </Field>
          )}
        </div>

        <div className="rounded-lg bg-ink-50 p-2.5 text-[12px] dark:bg-ink-900">
          <div className="flex items-center justify-between">
            <span className="text-ink-500">{isVisa ? 'إجمالي البيع' : 'سعر البيع'}</span>
            <span className="num font-semibold text-ink-800 dark:text-ink-100">
              {money(preview.total, isVisa ? 'USD' : currency)}
            </span>
          </div>
          {isVisa && (
            <>
              <div className="mt-0.5 flex items-center justify-between text-[11px]">
                <span className="text-ink-500">إجمالي التكلفة</span>
                <span className="num text-ink-600 dark:text-ink-200">{money(preview.cost, 'USD')}</span>
              </div>
              <div className="mt-0.5 flex items-center justify-between text-[11px]">
                <span className="text-ink-500">صافي الربح</span>
                <span className={`num font-semibold ${preview.profit >= 0 ? 'text-[var(--color-profit)]' : 'text-[var(--color-loss)]'}`}>
                  {money(preview.profit, 'USD')}
                </span>
              </div>
            </>
          )}
          <div className="mt-1 text-[10px] text-ink-400">
            {fileTypeLabel(fileType)} · {scopeLabel(isVisa ? 'JO' : scope)} · {count} فرد · لا حركة نقدية الآن
          </div>
        </div>

        <button type="button" onClick={() => setMore((v) => !v)}
          className="flex items-center gap-1 text-[11px] font-medium text-brand-700 dark:text-brand-200">
          {more ? <Icon.chevronUp className="size-3.5" /> : <Icon.chevronDown className="size-3.5" />}
          ملاحظات
        </button>
        {more && (
          <Field label="ملاحظات">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="اختياري" />
          </Field>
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
