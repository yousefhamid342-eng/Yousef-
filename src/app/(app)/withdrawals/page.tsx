'use client';

import { useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { useApp } from '@/components/app-shell';
import { Badge, Button, Field, Icon, Input, Modal, Select, SkeletonRows } from '@/components/ui';
import { money, num, formatDate, parseAmount, today } from '@/lib/shared/format';
import { withdrawalKindLabel } from '@/lib/shared/labels';

type Kind = 'normal' | 'personal';

/**
 * Two independent sections, because the spec treats them differently:
 * a regular withdrawal is operating money out of the business; a personal one
 * is the owner's own money. Neither is ever a file cost or a file loss.
 */
export default function WithdrawalsPage() {
  const { localCurrency } = useApp();
  const regular = useRpc<any[]>('treasury_ledger', { type: 'withdrawal', date_from: null, date_to: null }, []);
  const [formKind, setFormKind] = useState<Kind | null>(null);
  const balances = useRpc<any[]>('treasury_balances', {}, []);

  const rows = regular.data ?? [];

  const split = useMemo(() => {
    const normal: any[] = [];
    const personal: any[] = [];
    for (const r of rows) (r.withdrawal_kind === 'personal' ? personal : normal).push(r);
    const sum = (list: any[], cur: string) =>
      list.filter((r) => r.currency === cur).reduce((s, r) => s + Number(r.amount), 0);
    return {
      normal, personal,
      normalUsd: sum(normal, 'USD'), normalEgp: sum(normal, 'EGP'),
      personalUsd: sum(personal, 'USD'), personalEgp: sum(personal, 'EGP'),
    };
  }, [rows]);

  // Only real cash boxes: a withdrawal is never a bank transfer or a card.
  const cashBoxes = (balances.data ?? [])
    .filter((b) => b.kind === 'cash')
    .map((b) => ({ id: b.id, name: b.name, currency: b.currency as 'USD' | 'EGP' }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">السحوبات</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            من الخزينة فقط — لا مسحوبات من البنك. لا تدخل في تكلفة أي ملف ولا في مصروفاته التشغيلية.
          </p>
        </div>
        <div className="flex gap-1">
          <Button size="sm" onClick={() => setFormKind('normal')}><Icon.arrowUp /> سحب عادي</Button>
          <Button size="sm" variant="primary" onClick={() => setFormKind('personal')}>
            <Icon.arrowUp /> سحب شخصي
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Section
          title="السحوبات العادية"
          hint="مصروف تشغيلي للمالك أو للشركة — يخرج من الخزينة، ولا يُحمَّل على أي ملف."
          rows={split.normal}
          loading={regular.loading}
          totals={{ usd: split.normalUsd, egp: split.normalEgp }}
          localCurrency={localCurrency}
          tone="due"
          onAdd={() => setFormKind('normal')}
        />
        <Section
          title="السحوبات الشخصية"
          hint="مال المالك الشخصي — منفصل تمامًا عن حساب الأرباح ولا يظهر في تكلفة أي ملف."
          rows={split.personal}
          loading={regular.loading}
          totals={{ usd: split.personalUsd, egp: split.personalEgp }}
          localCurrency={localCurrency}
          tone="loss"
          onAdd={() => setFormKind('personal')}
        />
      </div>

      <WithdrawalModal
        kind={formKind}
        cashBoxes={cashBoxes}
        onClose={() => setFormKind(null)}
        onSaved={() => { setFormKind(null); regular.refresh(); balances.refresh(); }}
      />
    </div>
  );
}

function Section({
  title, hint, rows, loading, totals, localCurrency, tone, onAdd,
}: {
  title: string; hint: string; rows: any[]; loading: boolean;
  totals: { usd: number; egp: number }; localCurrency: string;
  tone: 'due' | 'loss'; onAdd: () => void;
}) {
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-ink-200 px-3 py-2 dark:border-ink-700">
        <div>
          <div className="flex items-center gap-1.5">
            <h2 className="text-[12px] font-semibold text-ink-700 dark:text-ink-100">{title}</h2>
            <Badge tone={tone}>{num(rows.length, { decimals: 0 })} سحب</Badge>
          </div>
          <p className="mt-0.5 max-w-sm text-[10px] text-ink-400">{hint}</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="text-end">
            <div className="num text-[12px] font-bold text-ink-800 dark:text-ink-100">{money(totals.usd, 'USD')}</div>
            <div className="num text-[10px] text-ink-400">{money(totals.egp)} {localCurrency}</div>
          </div>
          <Button size="xs" variant="ghost" onClick={onAdd} aria-label="إضافة"><Icon.plus /></Button>
        </div>
      </div>
      <div className="max-h-80 overflow-auto scroll-thin">
        <table className="w-full text-[12px]">
          <thead className="sticky top-0 bg-ink-100 text-[10px] text-ink-600 dark:bg-ink-700 dark:text-ink-100">
            <tr>
              <th className="px-2 py-1.5 text-start">التاريخ</th>
              <th className="px-2 py-1.5 text-start">الشخص</th>
              <th className="px-2 py-1.5 text-start">البيان</th>
              <th className="px-2 py-1.5 text-start">المبلغ</th>
              <th className="px-2 py-1.5 text-start">الخزينة</th>
            </tr>
          </thead>
          <tbody>
            {loading ? <SkeletonRows rows={4} cols={5} /> : rows.length === 0 ? (
              <tr><td colSpan={5} className="py-6 text-center text-ink-400">لا توجد سحوبات.</td></tr>
            ) : rows.map((r) => (
              <tr key={r.id} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                <td className="ltr-force px-2 py-1">{formatDate(r.tx_date)}</td>
                <td className="px-2 py-1 font-medium">{r.person_name || '—'}</td>
                <td className="max-w-40 truncate px-2 py-1 text-ink-500" title={r.description}>{r.description || '—'}</td>
                <td className="num px-2 py-1 font-semibold">{money(r.amount)} {r.currency}</td>
                <td className="px-2 py-1 text-ink-500">{r.treasury_name ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function WithdrawalModal({
  kind, cashBoxes, onClose, onSaved,
}: {
  kind: Kind | null; cashBoxes: { id: string; name: string; currency: 'USD' | 'EGP' }[];
  onClose: () => void; onSaved: () => void;
}) {
  const [person, setPerson] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('EGP');
  const [treasuryId, setTreasuryId] = useState('');
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const boxes = cashBoxes.filter((b) => b.currency === currency);
  const isPersonal = kind === 'personal';

  async function submit() {
    setError(null);
    const value = parseAmount(amount);
    if (value <= 0) return setError('أدخل مبلغًا صحيحًا');
    if (!person.trim()) return setError('اسم الشخص مطلوب');
    if (!treasuryId) return setError('اختر الخزينة — المسحوبات من الخزينة فقط');
    setBusy(true);
    try {
      await rpc(isPersonal ? 'add_personal_withdrawal' : 'withdrawals_regular', {
        person_name: person.trim(),
        amount: value,
        currency,
        treasury_id: treasuryId,
        tx_date: date,
        description: reason.trim() || null,
      });
      pushToast('success', isPersonal ? 'تم تسجيل السحب الشخصي' : 'تم تسجيل السحب العادي',
        'خُصم من الخزينة ولم يؤثر على ربح أي ملف');
      setPerson(''); setAmount(''); setReason('');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={!!kind}
      onClose={onClose}
      title={isPersonal ? 'سحب شخصي' : 'سحب عادي'}
      subtitle={isPersonal
        ? 'مال المالك الشخصي — منفصل عن الأرباح ولا يدخل في تكلفة الملفات.'
        : 'مصروف تشغيلي — يخرج من الخزينة ولا يُحمَّل على ملف.'}
      size="sm"
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>تسجيل السحب</Button></>}
    >
      <div className="grid grid-cols-2 gap-2">
        <Field label="اسم الشخص" className="col-span-2">
          <Input value={person} onChange={(e) => setPerson(e.target.value)} placeholder="مثال: محمود" />
        </Field>
        <Field label="المبلغ">
          <Input numeric value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="العملة">
          <Select value={currency} onChange={(e) => {
            const cur = e.target.value as 'USD' | 'EGP';
            setCurrency(cur);
            setTreasuryId(cashBoxes.find((b) => b.currency === cur)?.id ?? '');
          }}>
            <option value="EGP">EGP</option><option value="USD">USD</option>
          </Select>
        </Field>
        <Field label="الخزينة" hint="نقدية فقط — لا بنك" className="col-span-2">
          <Select value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)}>
            <option value="">— اختر —</option>
            {boxes.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="التاريخ"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="السبب"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="اختياري" /></Field>
        <PassThrough kind={kind} />
        {error && <p className="col-span-2 rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
      </div>
    </Modal>
  );
}

function PassThrough({ kind }: { kind: Kind | null }) {
  if (!kind) return null;
  return (
    <p className="col-span-2 rounded bg-ink-50 px-2 py-1 text-[10px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
      {kind === 'personal'
        ? 'يُسجَّل كسحب شخصي ويُستثنى من تكلفة الملفات ومن المصروف التشغيلي.'
        : `يُسجَّل كـ«${withdrawalKindLabel('normal')}» ويُستثنى من تكلفة الملفات.`}
    </p>
  );
}
