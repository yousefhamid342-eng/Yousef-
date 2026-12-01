'use client';

import { useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { useApp } from '@/components/app-shell';
import { Badge, Button, Field, Icon, Input, Modal, Select, SkeletonRows } from '@/components/ui';
import { money, num, formatDate, parseAmount, today, monthStart } from '@/lib/shared/format';
import { txTypeLabel } from '@/lib/shared/labels';
import type { Treasury } from '@/lib/shared/types';
import { BoxesGrid } from '@/components/boxes-panel';

type LedgerRow = {
  id: string; tx_no: number; tx_date: string; type: string; description: string;
  amount: string; currency: 'USD' | 'EGP'; exchange_rate: string; amount_usd: string; amount_egp: string;
  cash_direction: string; cash_change: string; treasury_id: string; file_number: string | null;
  file_name: string | null; person_name: string | null; running_balance: string; fx_group: string | null;
};

export default function TreasuryPage() {
  const { boot, localCurrency } = useApp();
  const treasuries = (boot?.treasuries ?? []) as Treasury[];
  const [treasuryId, setTreasuryId] = useState<string>('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [fxOpen, setFxOpen] = useState(false);
  const [capitalOpen, setCapitalOpen] = useState(false);

  const balances = useRpc<any[]>('treasury_balances', {}, []);
  const ledger = useRpc<LedgerRow[]>('treasury_ledger', {
    treasury_id: treasuryId || null, type: type || null, date_from: from, date_to: to,
  }, [treasuryId, type, from, to]);

  const rows = ledger.data ?? [];
  const active = treasuryId ? treasuries.find((t) => t.id === treasuryId) : null;
  const rate = Number(boot?.reporting_rate ?? 50);

  const totals = useMemo(() => {
    const usd = rows.reduce((s, r) => s + (r.currency === 'USD' ? Number(r.cash_change) : 0), 0);
    const egp = rows.reduce((s, r) => s + (r.currency === 'EGP' ? Number(r.cash_change) : 0), 0);
    const inUsd = rows.reduce((s, r) => s + (Number(r.cash_change) > 0 ? Number(r.cash_change) : 0), 0);
    const outUsd = rows.reduce((s, r) => s + (Number(r.cash_change) < 0 ? -Number(r.cash_change) : 0), 0);
    return { usd, egp, inUsd, outUsd };
  }, [rows]);

  const usdBalance = balances.data?.filter((b) => b.currency === 'USD').reduce((s, b) => s + Number(b.current_balance), 0) ?? 0;
  const egpBalance = balances.data?.filter((b) => b.currency === 'EGP').reduce((s, b) => s + Number(b.current_balance), 0) ?? 0;

  return (
    <div className="space-y-3">
      <BoxesGrid />
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">الخزينة</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            أرصدة فعلية لكل عملة. تحويل العملات يُسجَّل كحركة داخلية ولا يُحتسب إيرادًا أو مصروفًا.
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={() => setFxOpen(true)}><Icon.swap /> تحويل عملة</Button>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {(balances.data ?? []).map((b) => (
          <div key={b.id} className="card p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-ink-500">{b.name}</span>
              <Badge tone={b.currency === 'USD' ? 'profit' : 'due'}>{b.currency}</Badge>
            </div>
            <div className="num mt-1 text-xl font-bold text-ink-900 dark:text-white">{money(b.current_balance)}</div>
            <div className="num text-[10px] text-ink-400">
              افتتاحي {money(b.opening_balance)} · حركة {money(b.net_movement)}
            </div>
          </div>
        ))}
        <div className="card bg-brand-50 p-2.5 dark:bg-brand-900/40">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-brand-800 dark:text-brand-100">إجمالي النقد المكافئ</span>
            <Button size="xs" variant="ghost" onClick={() => setCapitalOpen(true)}><Icon.plus /> إيداع</Button>
          </div>
          <div className="num mt-1 text-lg font-bold text-brand-900 dark:text-white">
            {money(usdBalance + egpBalance / rate, 'USD')}
          </div>
          <div className="num text-[10px] text-brand-700 dark:text-brand-200">
            {money(egpBalance + usdBalance * rate)} {localCurrency} · سعر {rate.toFixed(2)}
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-ink-200 p-2 dark:border-ink-700">
          <Select value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)} className="input-sm w-40">
            <option value="">كل الخزائن</option>
            {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
          <Select value={type} onChange={(e) => setType(e.target.value)} className="input-sm w-36">
            <option value="">كل الأنواع</option>
            <option value="income">تحصيل</option>
            <option value="expense">مصروف</option>
            <option value="cost">تكلفة</option>
            <option value="payment">سداد مورد</option>
            <option value="withdrawal">سحب شخصي</option>
            <option value="return">إرجاع سحب</option>
            <option value="exchange">تحويل عملة</option>
            <option value="refund">استرداد</option>
          </Select>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input-sm w-36" />
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input-sm w-36" />
          <div className="ms-auto flex items-center gap-2 text-[11px]">
            <span className="text-[var(--color-profit)]">داخل {money(totals.inUsd)}</span>
            <span className="text-[var(--color-loss)]">خارج {money(totals.outUsd)}</span>
            <span className="font-semibold">صافي {money(totals.usd)}</span>
          </div>
        </div>

        <div className="max-h-[calc(100dvh-24rem)] overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead>
              <tr>
                <th>#</th><th>التاريخ</th><th>النوع</th><th>البيان</th><th>الملف</th><th>الشخص</th>
                <th>المبلغ</th><th>السعر</th><th>USD</th><th>EGP</th><th>تأثير نقدي</th><th>الرصيد</th><th>الخزينة</th>
              </tr>
            </thead>
            <tbody>
              {ledger.loading ? (
                <SkeletonRows rows={8} cols={13} />
              ) : rows.length === 0 ? (
                <tr><td colSpan={13} className="py-8 text-center text-[12px] text-ink-400">لا توجد حركات في هذه الفترة.</td></tr>
              ) : (
                rows.map((r) => {
                  const tid = r.treasury_id;
                  const tname = treasuries.find((t) => t.id === tid)?.name ?? '—';
                  return (
                    <tr key={r.id}>
                      <td className="num text-ink-400">{r.tx_no}</td>
                      <td className="ltr-force">{formatDate(r.tx_date)}</td>
                      <td>{txTypeLabel(r.type)}</td>
                      <td className="max-w-56 truncate" title={r.description}>{r.description || '—'}</td>
                      <td className="ltr-force text-brand-700 dark:text-brand-200">{r.file_number ?? '—'}</td>
                      <td>{r.person_name ?? '—'}</td>
                      <td className="num">{money(r.amount)} {r.currency}</td>
                      <td className="num text-ink-500">{num(r.exchange_rate, { decimals: 2 })}</td>
                      <td className="num">{money(r.amount_usd)}</td>
                      <td className="num">{money(r.amount_egp)}</td>
                      <td className={`num font-medium ${Number(r.cash_change) > 0 ? 'text-[var(--color-profit)]' : Number(r.cash_change) < 0 ? 'text-[var(--color-loss)]' : 'text-ink-400'}`}>
                        {money(r.cash_change)}
                      </td>
                      <td className="num text-ink-500">{money(r.running_balance)}</td>
                      <td className="text-ink-500">{tname}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <CapitalModal
        open={capitalOpen}
        onClose={() => setCapitalOpen(false)}
        treasuries={treasuries}
        onSaved={() => { setCapitalOpen(false); pushToast('success', 'تم تسجيل الإيداع'); balances.refresh(); ledger.refresh(); }}
      />

      <ExchangeModal
        open={fxOpen}
        onClose={() => setFxOpen(false)}
        treasuries={treasuries}
        rate={rate}
        onSaved={() => { setFxOpen(false); pushToast('success', 'تم تسجيل التحويل'); balances.refresh(); ledger.refresh(); }}
      />
    </div>
  );
}

function ExchangeModal({ open, onClose, treasuries, rate, onSaved }: {
  open: boolean; onClose: () => void; treasuries: Treasury[]; rate: number; onSaved: () => void;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [fxRate, setFxRate] = useState('');
  const [date, setDate] = useState(today());
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fromT = treasuries.find((t) => t.id === from);
  const toT = treasuries.find((t) => t.id === to);
  const r = fxRate ? parseAmount(fxRate) : rate;
  const amt = parseAmount(amount);
  const converted = fromT?.currency === 'USD' ? amt * r : amt / r;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await rpc('exchange_currency', {
        from_treasury: from, to_treasury: to, amount: amt,
        exchange_rate: fxRate ? parseAmount(fxRate) : null, tx_date: date, description: desc || 'تحويل عملة',
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="تحويل بين الخزائن" size="sm"
      subtitle="يُنشئ زوج حركات مرتبط بين خزينتي USD و EGP — لا يؤثر على الأرباح"
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>تسجيل التحويل</Button></>}>
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <Field label="من خزينة">
            <Select value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">— اختر —</option>
              {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label="إلى خزينة">
            <Select value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">— اختر —</option>
              {treasuries.filter((t) => t.id !== from).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label={`المبلغ ${fromT?.currency ?? ''}`}>
            <Input numeric inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="سعر الصرف" hint={`الحالي ${rate.toFixed(2)}`}>
            <Input numeric inputMode="decimal" value={fxRate} placeholder={String(rate)} onChange={(e) => setFxRate(e.target.value)} />
          </Field>
          <Field label="التاريخ"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="البيان"><Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="تحويل عملة" /></Field>
        </div>
        <div className="rounded-lg bg-ink-50 px-2.5 py-2 text-[12px] dark:bg-ink-900">
          <div className="flex justify-between"><span className="text-ink-500">يُخصم من {fromT?.name ?? '—'}</span><span className="num font-semibold">{money(amt)} {fromT?.currency}</span></div>
          <div className="flex justify-between"><span className="text-ink-500">يُضاف إلى {toT?.name ?? '—'}</span><span className="num font-semibold">{money(converted)} {toT?.currency}</span></div>
        </div>
        {error && <p className="rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
      </div>
    </Modal>
  );
}


function CapitalModal({ open, onClose, treasuries, onSaved }: {
  open: boolean; onClose: () => void; treasuries: Treasury[]; onSaved: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('USD');
  const [treasuryId, setTreasuryId] = useState('');
  const [date, setDate] = useState(today());
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await rpc('add_capital', {
        amount: parseAmount(amount), currency,
        treasury_id: treasuryId || treasuries.find((t) => t.currency === currency)?.id,
        tx_date: date, description: desc || 'رأس مال / إيداع نقدي',
      });
      onSaved();
      setAmount(''); setDesc('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="إيداع نقدي / رأس مال" size="sm"
      subtitle="يُضاف للخزينة ويُسجَّل كحقوق ملكية — لا يُحتسب إيرادًا."
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>ترحيل الإيداع</Button></>}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="المبلغ"><Input numeric inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="العملة">
          <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')}>
            <option value="USD">USD</option><option value="EGP">EGP</option>
          </Select>
        </Field>
        <Field label="الخزينة" className="col-span-2">
          <Select value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)}>
            <option value="">— الافتراضية —</option>
            {treasuries.filter((t) => t.currency === currency).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        <Field label="التاريخ"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="البيان"><Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="رأس مال" /></Field>
        {error && <p className="col-span-2 rounded bg-loss/10 px-2 py-1 text-[11px] text-loss">{error}</p>}
      </div>
    </Modal>
  );
}
