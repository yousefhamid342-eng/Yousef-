'use client';

import { useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { PASTE_ALIASES } from '@/lib/shared/columns';
import { parseAmount, parseDate } from '@/lib/shared/format';
import { Badge, Button, ConfirmDialog, Icon, Modal } from '@/components/ui';

export type ParsedRow = {
  index: number;
  data: Record<string, string>;
  errors: string[];
};

/** Turn clipboard text (tab separated, as Excel copies it) into file rows. */
export function parseClipboard(text: string): { rows: ParsedRow[]; header: string[]; mapped: string[] } {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return { rows: [], header: [], mapped: [] };
  const grid = lines.map((line) => line.split('\t'));
  const first = grid[0].map((h) => h.trim().toLowerCase());
  const isHeader = first.some((h) => h in PASTE_ALIASES);
  const headerCells = isHeader ? grid[0] : [];
  const mapped: string[] = [];
  let fields: string[];
  if (isHeader) {
    fields = first.map((h) => PASTE_ALIASES[h] ?? '');
    // keep only recognised columns
    const keep = fields.map((f, i) => ({ f, i })).filter((x) => x.f);
    mapped.push(...keep.map((k) => k.f));
    const body = grid.slice(1);
    const rows = body.map((cells, idx) => {
      const data: Record<string, string> = {};
      for (const k of keep) data[k.f] = (cells[k.i] ?? '').trim();
      return { index: idx + 1, data: normalize(data), errors: validate(data) };
    });
    return { rows, header: headerCells, mapped };
  }
  // No header: assume the documented quick-entry order.
  const order = ['file_name', 'customer_name', 'nationality', 'scope', 'arrival_date', 'persons', 'selling_price', 'selling_currency'];
  mapped.push(...order);
  const rows = grid.map((cells, idx) => {
    const data: Record<string, string> = {};
    order.forEach((key, i) => {
      if (cells[i] !== undefined) data[key] = String(cells[i]).trim();
    });
    return { index: idx + 1, data: normalize(data), errors: validate(data) };
  });
  return { rows, header: [], mapped };
}

function normalize(data: Record<string, string>): Record<string, string> {
  const out = { ...data };
  for (const k of ['selling_price', 'persons', 'visa_unit_price', 'visa_unit_cost']) {
    if (out[k] !== undefined) out[k] = String(parseAmount(out[k]));
  }
  if (out.arrival_date) out.arrival_date = parseDate(out.arrival_date);
  if (out.file_date) out.file_date = parseDate(out.file_date);
  else out.file_date = out.arrival_date ? parseDate(out.arrival_date) : parseDate('');
  for (const k of ['selling_currency', 'estimated_currency']) {
    if (out[k]) {
      const v = out[k].toUpperCase();
      out[k] = v === 'EGP' || v === 'جنيه' || v === 'ج.م' ? 'EGP' : 'USD';
    }
  }
  return out;
}

function validate(data: Record<string, string>): string[] {
  const errors: string[] = [];
  if (!data.file_name?.trim() && !data.file_number?.trim()) errors.push('اسم الملف مطلوب');
  for (const k of ['selling_price', 'persons']) {
    if (data[k] !== undefined && data[k] !== '') {
      const n = Number(data[k]);
      const label = k === 'selling_price' ? 'سعر البيع' : 'عدد الأفراد';
      if (Number.isNaN(n)) errors.push(`${label} ليس رقمًا`);
      else if (n < 0) errors.push(`${label} سالب`);
    }
  }
  if (data.file_date && !/^\d{4}-\d{2}-\d{2}$/.test(data.file_date)) errors.push('التاريخ غير صحيح');
  return errors;
}

/** Paste-import dialog: preview, validate, then bulk-create atomically. */
export function PasteImportModal({
  open,
  onClose,
  onDone,
  initialText = '',
}: {
  open: boolean;
  onClose: () => void;
  onDone: (count: number) => void;
  initialText?: string;
}) {
  const [text, setText] = useState(initialText);
  const [stage, setStage] = useState<'input' | 'preview'>('input');
  const [serverCheck, setServerCheck] = useState<{ errors: any[]; valid_count: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: number; errors: { row: number; message: string }[] } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const parsed = useMemo(() => (text.trim() ? parseClipboard(text) : { rows: [], header: [], mapped: [] }), [text]);
  const badRows = parsed.rows.filter((r) => r.errors.length > 0);
  const goodRows = parsed.rows.filter((r) => r.errors.length === 0);

  async function preview() {
    setStage('preview');
    setBusy(true);
    try {
      const res = await rpc<{ errors: any[]; valid_count: number }>('import_preview', {
        rows: parsed.rows.map((r) => r.data),
      });
      setServerCheck(res);
    } catch {
      setServerCheck(null);
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    setConfirmOpen(false);
    setBusy(true);
    try {
      const res = await rpc<{ created: number; errors: { row: number; message: string }[] }>('create_files_bulk', {
        rows: goodRows.map((r) => r.data),
      });
      setResult(res);
      if (res.created > 0) onDone(res.created);
    } catch (e) {
      setResult({ created: 0, errors: [{ row: 0, message: (e as Error).message }] });
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setText('');
    setStage('input');
    setResult(null);
    setServerCheck(null);
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="لصق ملفات من إكسل"
        subtitle="انسخ الصفوف من إكسل والصقها هنا — سيتم التحقق من كل صف قبل الحفظ"
        size="xl"
        footer={
          stage === 'input' ? (
            <>
              <Button onClick={onClose}>إلغاء</Button>
              <Button variant="primary" onClick={preview} disabled={parsed.rows.length === 0} loading={busy}>
                معاينة {parsed.rows.length > 0 ? `(${parsed.rows.length} صف)` : ''}
              </Button>
            </>
          ) : result ? (
            <Button variant="primary" onClick={() => { reset(); onClose(); }}>تم</Button>
          ) : (
            <>
              <Button onClick={() => setStage('input')}><Icon.arrowRight /> رجوع</Button>
              <Button variant="primary" onClick={() => setConfirmOpen(true)} disabled={goodRows.length === 0} loading={busy}>
                حفظ {goodRows.length} ملف
              </Button>
            </>
          )
        }
      >
        {stage === 'input' && (
          <div className="space-y-3">
            <div className="rounded-lg border border-dashed border-ink-300 bg-ink-50 p-3 text-[12px] leading-5 text-ink-600 dark:border-ink-600 dark:bg-ink-900 dark:text-ink-200">
              <div className="mb-1 font-semibold text-ink-800 dark:text-white">طريقة الاستخدام</div>
              في إكسل: حدّد الصفوف ثم <b>Ctrl+C</b> ثم الصق هنا (Ctrl+V). يمكن أن يحتوي الصف الأول على عناوين
              بالعربية أو الإنجليزية: <code className="rounded bg-white px-1 dark:bg-ink-800">اسم الملف، اسم العميل، الجنسية، الدولة، تاريخ الوصول، عدد الأفراد، سعر البيع، العملة</code>.
              <div className="mt-1 text-ink-500">بدون عناوين، سيُفهم الترتيب السابق تلقائيًا.</div>
            </div>
            <textarea
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={(e) => {
                const t = e.clipboardData.getData('text');
                if (t.includes('\t')) {
                  e.preventDefault();
                  setText((prev) => (prev ? prev + '\n' + t : t));
                }
              }}
              placeholder={'شقة 12\tأحمد المصري\t12000\t8000\tUSD\t2026-11-01'}
              rows={9}
              className="input h-auto min-h-40 w-full resize-y py-2 font-mono text-[12px] leading-6"
              dir="ltr"
            />
            {parsed.mapped.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-[11px]">
                <span className="text-ink-500">الأعمدة المكتشفة:</span>
                {parsed.mapped.map((m) => <Badge key={m} tone="paid">{m}</Badge>)}
              </div>
            )}
          </div>
        )}

        {stage === 'preview' && !result && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <Badge tone="profit">{goodRows.length} صف صالح</Badge>
              {badRows.length > 0 && <Badge tone="loss">{badRows.length} صف به أخطاء</Badge>}
              {serverCheck && serverCheck.errors.length > 0 && (
                <Badge tone="due">{serverCheck.errors.length} ملاحظة من الخادم</Badge>
              )}
              <span className="text-ink-400">— لن يتم حفظ الصفوف التي بها أخطاء.</span>
            </div>
            <div className="max-h-80 overflow-auto scroll-thin rounded-lg border border-ink-200 dark:border-ink-600">
              <table className="w-full text-[12px]">
                <thead className="sticky top-0 bg-ink-100 text-[11px] text-ink-600 dark:bg-ink-700 dark:text-ink-100">
                  <tr>
                    <th className="px-2 py-1.5 text-start">#</th>
                    <th className="px-2 py-1.5 text-start">الملف</th>
                    <th className="px-2 py-1.5 text-start">العميل</th>
                    <th className="px-2 py-1.5 text-start">البيع</th>
                    <th className="px-2 py-1.5 text-start">التكلفة</th>
                    <th className="px-2 py-1.5 text-start">العملة</th>
                    <th className="px-2 py-1.5 text-start">التاريخ</th>
                    <th className="px-2 py-1.5 text-start">الحالة</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.rows.map((r) => (
                    <tr key={r.index} className={r.errors.length ? 'bg-loss/5' : ''}>
                      <td className="px-2 py-1 text-ink-400">{r.index}</td>
                      <td className="px-2 py-1">{r.data.file_name || r.data.file_number || '—'}</td>
                      <td className="px-2 py-1">{r.data.customer_name || '—'}</td>
                      <td className="num px-2 py-1">{parseAmount(r.data.selling_price)}</td>
                      <td className="num px-2 py-1">{parseAmount(r.data.selling_price)}</td>
                      <td className="px-2 py-1">{r.data.selling_currency || 'USD'}</td>
                      <td className="ltr-force px-2 py-1">{r.data.file_date}</td>
                      <td className="px-2 py-1">
                        {r.errors.length === 0
                          ? <Badge tone="profit"><Icon.check className="size-3" /> صالح</Badge>
                          : <span className="text-loss">{r.errors.join(' • ')}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {result && (
          <div className="space-y-2 py-4 text-center">
            <div className={`mx-auto grid size-12 place-items-center rounded-full ${result.created > 0 ? 'bg-profit/10 text-profit' : 'bg-loss/10 text-loss'}`}>
              {result.created > 0 ? <Icon.check className="size-6" /> : <Icon.warning className="size-6" />}
            </div>
            <div className="text-sm font-semibold text-ink-800 dark:text-white">
              تم إنشاء {result.created} ملف
            </div>
            {result.errors.length > 0 && (
              <ul className="mx-auto max-w-md space-y-1 text-start text-[12px] text-loss">
                {result.errors.map((e, i) => <li key={i}>• صف {e.row}: {e.message}</li>)}
              </ul>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={commit}
        title="تأكيد إنشاء الملفات"
        body={`سيتم إنشاء ${goodRows.length} ملف جديد وإنشاء فواتيرها تلقائيًا. لا يمكن التراجع عن العملية دفعة واحدة، لكن يمكن تعديل أو أرشفة أي ملف لاحقًا.`}
        confirmLabel="نعم، أنشئ الملفات"
      />
    </>
  );
}
