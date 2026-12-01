'use client';

import { useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { useApp } from '@/components/app-shell';
import { Badge, Button, Field, Icon, Input, Modal, Select, SkeletonRows } from '@/components/ui';
import { money, formatDate, parseAmount, today, WITHDRAWAL_SUBTYPES } from '@/lib/shared/format';
import type { Treasury } from '@/lib/shared/types';

export default function WithdrawalsPage() {
  const { boot, localCurrency } = useApp();
  const [formOpen, setFormOpen] = useState<false | 'withdrawal' | 'return'>(false);
  const [selected, setSelected] = useState<string | null>(null);
  const people = useRpc<any[]>('people_balances', {}, []);
  const ledger = useRpc<any[]>('treasury_ledger', { type: 'withdrawal', date_from: null, date_to: null }, []);
  const returns = useRpc<any[]>('treasury_ledger', { type: 'return', date_from: null, date_to: null }, []);

  const all = [...(ledger.data ?? []), ...(returns.data ?? [])].sort(
    (a, b) => String(b.tx_date).localeCompare(String(a.tx_date)) || b.tx_no - a.tx_no,
  );
  const filtered = selected ? all.filter((r) => r.person_name === selected) : all;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">السحوبات الشخصية</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            مسحوبات المالك وسلف الموظفين والمصروفات التشغيلية — تُخصم من الخزينة ولا تؤثر على ربحية الملفات.
          </p>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant="primary" onClick={() => setFormOpen('withdrawal')}><Icon.arrowUp /> سحب جديد</Button>
          <Button size="sm" onClick={() => setFormOpen('return')}><Icon.arrowDown /> إرجاع مبلغ</Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {(people.data ?? []).map((p) => (
          <button key={p.person_name} onClick={() => setSelected(selected === p.person_name ? null : p.person_name)}
            className={`card p-2.5 text-start transition ${selected === p.person_name ? 'ring-2 ring-brand-400' : ''}`}>
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-ink-800 dark:text-ink-100">{p.person_name}</span>
              <Badge tone="due">{p.withdrawal_count} سحب</Badge>
            </div>
            <div className="mt-1 flex justify-between text-[11px]">
              <span className="text-ink-400">USD</span>
              <span className="num font-medium">{money(p.net_usd)}</span>
            </div>
            <div className="flex justify-between text-[11px]">
              <span className="text-ink-400">{localCurrency}</span>
              <span className="num font-medium">{money(p.net_egp)}</span>
            </div>
            <div className="mt-0.5 text-[10px] text-ink-400">
              سُحب {money(p.withdrawn_usd)} / أُرجع {money(p.returned_usd)}
            </div>
          </button>
        ))}
        {(people.data ?? []).length === 0 && !people.loading && (
          <div className="card col-span-full p-6 text-center text-[12px] text-ink-400">
            لا توجد سحوبات مسجلة. اضغط «سحب جديد» للبدء.
          </div>
        )}
      </div>

      <div className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-ink-200 p-2 text-[12px] dark:border-ink-700">
          <span className="font-semibold text-ink-700 dark:text-ink-100">
            {selected ? `حركات ${selected}` : 'كل الحركات'}
          </span>
          {selected && <Button size="xs" variant="ghost" onClick={() => setSelected(null)}><Icon.close /> إلغاء التصفية</Button>}
        </div>
        <div className="max-h-[26rem] overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead><tr><th>#</th><th>التاريخ</th><th>الشخص</th><th>النوع</th><th>البيان</th><th>المبلغ</th><th>USD</th><th>EGP</th><th>الخزينة</th></tr></thead>
            <tbody>
              {ledger.loading ? <SkeletonRows rows={6} cols={9} /> : filtered.length === 0 ? (
                <tr><td colSpan={9} className="py-8 text-center text-ink-400">لا توجد حركات.</td></tr>
              ) : filtered.map((r) => (
                <tr key={r.id}>
                  <td className="num text-ink-400">{r.tx_no}</td>
                  <td className="ltr-force">{formatDate(r.tx_date)}</td>
                  <td className="font-medium">{r.person_name}</td>
                  <td>{r.type === 'withdrawal' ? <Badge tone="due">سحب</Badge> : <Badge tone="profit">إرجاع</Badge>}</td>
                  <td className="max-w-56 truncate">{r.description || '—'}</td>
                  <td className="num">{money(r.amount)} {r.currency}</td>
                  <td className="num">{money(r.amount_usd)}</td>
                  <td className="num">{money(r.amount_egp)}</td>
                  <td className="text-ink-500">{(boot?.treasuries ?? []).find((t: any) => t.id === r.treasury_id)?.name ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <WithdrawalModal
        mode={formOpen || null}
        onClose={() => setFormOpen(false)}
        treasuries={(boot?.treasuries ?? []) as Treasury[]}
        onSaved={() => { setFormOpen(false); people.refresh(); ledger.refresh(); returns.refresh(); }}
      />
    </div>
  );
}

function WithdrawalModal({ mode, onClose, treasuries, onSaved }: {
  mode: 'withdrawal' | 'return' | null;
  onClose: () => void; treasuries: Treasury[]; onSaved: () => void;
}) {
  const [person, setPerson] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('EGP');
  const [treasuryId, setTreasuryId] = useState('');
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const [subtype, setSubtype] = useState('owner_drawing');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isReturn = mode === 'return';

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await rpc(isReturn ? 'add_withdrawal_return' : 'add_withdrawal', {
        person_name: person,
        amount: parseAmount(amount),
        currency,
        treasury_id: treasuryId || treasuries.find((t) => t.currency === currency)?.id,
        tx_date: date,
        description: reason || (isReturn ? 'إرجاع سحب' : 'سحب شخصي'),
        subtype: isReturn ? null : subtype,
      });
      onSaved();
      setPerson(''); setAmount(''); setReason('');
      pushToast('success', isReturn ? 'تم تسجيل الإرجاع' : 'تم تسجيل السحب');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!mode} onClose={onClose} title={isReturn ? 'إرجاع مبلغ مسحوب' : 'سحب شخصي جديد'} size="sm"
      subtitle={isReturn ? 'يُضاف إلى الخزينة ويُخصم من رصيد الشخص المسحوب.' : 'يُخصم من الخزينة فورًا. لا يؤثر على ربحية أي ملف.'}
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>{isReturn ? 'تسجيل الإرجاع' : 'تسجيل السحب'}</Button></>}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="اسم الشخص" className="col-span-2">
          <Input value={person} onChange={(e) => setPerson(e.target.value)} placeholder="مثال: محمود / أحمد" />
        </Field>
        <Field label="المبلغ">
          <Input numeric inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="العملة">
          <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')}>
            <option value="USD">USD</option><option value="EGP">EGP</option>
          </Select>
        </Field>
        <Field label="الخزينة">
          <Select value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)}>
            <option value="">— الافتراضية —</option>
            {treasuries.filter((t) => t.currency === currency).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="التاريخ"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        {!isReturn && (
          <Field label="النوع" className="col-span-2">
            <Select value={subtype} onChange={(e) => setSubtype(e.target.value)}>
              {WITHDRAWAL_SUBTYPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </Select>
          </Field>
        )}
        <Field label="السبب / البيان" className="col-span-2">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="اختياري" />
        </Field>
        {error && <p className="col-span-2 rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
      </div>
    </Modal>
  );
}
