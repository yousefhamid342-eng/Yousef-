'use client';

import { useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { money, parseAmount } from '@/lib/shared/format';
import type { FileRow, NationalityRow } from '@/lib/shared/types';
import { Button, Field, Icon, Input, Modal, Select } from '@/components/ui';

/**
 * Editing a file's header data. The estimated cost is deliberately absent: it
 * no longer exists in the model. Changing the selling price posts a linked
 * revenue adjustment; it never rewrites a posted transaction.
 */
export function EditFileModal({
  open, file, onClose, onSaved,
}: { open: boolean; file: FileRow; onClose: () => void; onSaved: () => void }) {
  const nationalities = useRpc<NationalityRow[]>('nationalities_list', {}, []);

  const [name, setName] = useState(file.file_name);
  const [customer, setCustomer] = useState(file.customer_name ?? '');
  const [arrival, setArrival] = useState(String(file.arrival_date ?? file.file_date).slice(0, 10));
  const [scope, setScope] = useState(file.scope);
  const [nationality, setNationality] = useState(file.nationality ?? '');
  const [persons, setPersons] = useState(String(file.persons ?? 1));
  const [price, setPrice] = useState(String(file.selling_price));
  const [unitPrice, setUnitPrice] = useState(String(file.visa_unit_price ?? ''));
  const [unitCost, setUnitCost] = useState(String(file.visa_unit_cost ?? ''));
  const [currency, setCurrency] = useState(file.selling_currency);
  const [notes, setNotes] = useState(file.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isVisa = file.file_type === 'visa_only';
  const newPrice = isVisa
    ? parseAmount(unitPrice) * Math.max(1, Math.trunc(parseAmount(persons)) || 1)
    : parseAmount(price);
  const priceChanged = Math.abs(newPrice - Number(file.selling_price)) > 0.004;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await rpc('update_file', {
        id: file.id,
        row_version: file.row_version,
        file_name: name,
        customer_name: customer,
        arrival_date: arrival,
        scope: isVisa ? 'JO' : scope,
        nationality,
        persons: Math.max(1, Math.trunc(parseAmount(persons)) || 1),
        selling_price: isVisa ? 0 : parseAmount(price),
        selling_currency: currency,
        visa_unit_price: isVisa ? parseAmount(unitPrice) : null,
        visa_unit_cost: isVisa ? parseAmount(unitCost) : null,
        notes,
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addNationality() {
    const typed = window.prompt('اسم الجنسية الجديدة');
    if (!typed?.trim()) return;
    try {
      const created = await rpc<{ code: string }>('nationality_create', { name_ar: typed.trim() });
      setNationality(created.code);
      void nationalities.refresh();
      pushToast('success', 'أُضيفت الجنسية', 'متاحة في كل الملفات');
    } catch (e) {
      pushToast('error', 'تعذر الإضافة', (e as Error).message);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`تعديل الملف ${file.file_number}`}
      subtitle="تعديل سعر البيع يُحدث تسوية إيراد مرتبطة تلقائيًا. تغيير الدولة أو النوع ممنوع بعد وجود حركات."
      size="md"
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>حفظ التعديلات</Button></>}
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Field label="اسم الملف" className="sm:col-span-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="العميل"><Input value={customer} onChange={(e) => setCustomer(e.target.value)} /></Field>
        <Field label="تاريخ الوصول" hint="شهر الملف">
          <Input type="date" value={arrival} onChange={(e) => setArrival(e.target.value)} />
        </Field>

        {!isVisa && (
          <Field label="الدولة">
            <Select value={scope} onChange={(e) => setScope(e.target.value as any)}>
              <option value="EG">مصر</option>
              <option value="JO">الأردن — دولار فقط</option>
              <option value="BOTH">مصر والأردن</option>
            </Select>
          </Field>
        )}

        <Field label="الجنسية">
          <div className="flex gap-1">
            <Select value={nationality} onChange={(e) => setNationality(e.target.value)}>
              <option value="">— بدون —</option>
              {(nationalities.data ?? []).map((n) => <option key={n.code} value={n.code}>{n.name_ar}</option>)}
            </Select>
            <Button size="xs" variant="ghost" onClick={addNationality} aria-label="إضافة جنسية">
              <Icon.plus />
            </Button>
          </div>
        </Field>

        <Field label="عدد الأفراد">
          <Input numeric value={persons} onChange={(e) => setPersons(e.target.value)} />
        </Field>

        {isVisa ? (
          <>
            <Field label="سعر الفيزا للفرد">
              <Input numeric value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
            </Field>
            <Field label="تكلفة الفيزا للفرد">
              <Input numeric value={unitCost} onChange={(e) => setUnitCost(e.target.value)} />
            </Field>
            <div className="sm:col-span-2 rounded-lg bg-ink-50 px-2.5 py-1.5 text-[11px] dark:bg-ink-900">
              إجمالي البيع بعد الحفظ: <span className="num font-semibold">{money(newPrice, 'USD')}</span>
            </div>
          </>
        ) : (
          <Field label="سعر البيع" className="sm:col-span-2">
            <div className="flex gap-1">
              <Input numeric value={price} onChange={(e) => setPrice(e.target.value)} />
              <Select value={currency} className="w-24" disabled={scope === 'JO'}
                onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')}>
                <option value="USD">USD</option>
                <option value="EGP">EGP</option>
              </Select>
            </div>
          </Field>
        )}

        {priceChanged && (
          <p className="sm:col-span-2 rounded bg-[color-mix(in_oklab,var(--color-due)_12%,transparent)] px-2 py-1 text-[11px] text-[var(--color-due)]">
            تغيّر السعر من {money(file.selling_price_usd, 'USD')} إلى {money(newPrice, 'USD')} — سيُسجَّل قيد تسوية مرتبط.
          </p>
        )}

        <Field label="ملاحظات" className="sm:col-span-2">
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2}
            className="input h-auto w-full py-1.5 text-[13px]" />
        </Field>
        {error && <p className="sm:col-span-2 rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
      </div>
    </Modal>
  );
}
