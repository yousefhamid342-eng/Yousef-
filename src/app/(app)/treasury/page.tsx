'use client';

import { useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { useApp } from '@/components/app-shell';
import { Badge, Button, Field, Icon, Input, Modal, Select, SkeletonRows } from '@/components/ui';
import { money, num, formatDate, parseAmount, today, monthStart } from '@/lib/shared/format';
import { BOX_KIND_LABELS, txTypeLabel } from '@/lib/shared/labels';
import type { Treasury } from '@/lib/shared/types';
import { BoxesGrid } from '@/components/boxes-panel';
import { MonthNav, monthLabel } from '@/components/month-nav';

type MonthRow = {
  treasury_id: string; name: string; currency: 'USD' | 'EGP'; month_start: string;
  opening_balance: number; money_in: number; money_out: number; closing_balance: number;
};

export default function TreasuryPage() {
  const { boot, localCurrency } = useApp();
  const treasuries = (boot?.treasuries ?? []) as Treasury[];

  const [month, setMonth] = useState<string | null>(monthStart());
  const [treasuryId, setTreasuryId] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [fxOpen, setFxOpen] = useState(false);
  const [capitalOpen, setCapitalOpen] = useState(false);

  const balances = useRpc<any[]>('treasury_balances', {}, []);
  // Opening / in / out / closing per account, carried forward by the server.
  const monthly = useRpc<MonthRow[]>('treasury_months', { month }, [month ?? 'all']);
  const months = useRpc<MonthRow[]>('treasury_months', {}, []);
  const ledger = useRpc<any[]>('treasury_ledger', {
    treasury_id: treasuryId || null, type: type || null, date_from: from, date_to: to,
  }, [treasuryId, type, from, to]);

  const rows = ledger.data ?? [];
  const rate = Number(boot?.reporting_rate ?? 50);

  // The month's rows, grouped by account. When "all months" is picked we roll the
  // whole ledger forward per account, which is exactly what the server returns.
  const monthRows = useMemo<MonthRow[]>(() => {
    const all = monthly.data ?? [];
    if (!month) return all;
    return all.filter((r) => r.month_start === month);
  }, [monthly.data, month]);

  const totals = useMemo(() => {
    const acc = { openingUsd: 0, inUsd: 0, outUsd: 0, closingUsd: 0, openingEgp: 0, inEgp: 0, outEgp: 0, closingEgp: 0 };
    for (const r of monthRows) {
      if (r.currency === 'USD') {
        acc.openingUsd += Number(r.opening_balance);
        acc.inUsd += Number(r.money_in);
        acc.outUsd += Number(r.money_out);
        acc.closingUsd += Number(r.closing_balance);
      } else {
        acc.openingEgp += Number(r.opening_balance);
        acc.inEgp += Number(r.money_in);
        acc.outEgp += Number(r.money_out);
        acc.closingEgp += Number(r.closing_balance);
      }
    }
    return acc;
  }, [monthRows]);

  // The two balances the dashboard leads with — read straight from the ledger.
  const mainCash = (balances.data ?? []).filter((b) => b.kind === 'cash');

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">الخزينة</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">
            كل خانة برصيدها المشتق من الحركات فقط — لا تعديل مباشر على الرصيد. الرصيد = افتتاحي + داخل − خارج.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <MonthNav value={month} onChange={setMonth} allowAll={false} />
          <Button size="sm" variant="primary" onClick={() => setFxOpen(true)}><Icon.swap /> تحويل</Button>
          <Button size="sm" onClick={() => setCapitalOpen(true)}><Icon.plus /> إيداع</Button>
        </div>
      </div>

      {/* the two main boxes, one card each */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {mainCash.map((b: any) => (
          <div key={b.id} className="card flex items-center justify-between p-3">
            <div>
              <div className="flex items-center gap-1.5">
                <Icon.wallet className="size-4 text-brand-600 dark:text-brand-300" />
                <span className="text-[13px] font-semibold text-ink-800 dark:text-ink-100">{b.name}</span>
                <Badge tone={b.currency === 'USD' ? 'profit' : 'due'}>{b.currency}</Badge>
              </div>
              <div className="num mt-0.5 text-[10px] text-ink-400">
                افتتاحي {money(b.opening_balance)} · حركة {money(b.net_movement)}
              </div>
            </div>
            <div className="num text-xl font-bold text-ink-900 dark:text-white">{money(b.current_balance)}</div>
          </div>
        ))}
      </div>

      {/* monthly summary table: opening / in / out / closing, every account */}
      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 px-3 py-2 dark:border-ink-700">
          <div>
            <h2 className="text-[12px] font-semibold text-ink-700 dark:text-ink-100">
              حركة الشهر {month ? monthLabel(month) : ''} — كل الخزائن
            </h2>
            <p className="text-[10px] text-ink-400">الافتتاحي مرحّل تلقائيًا من الشهور السابقة، والختامي يُرحّل للشهر التالي.</p>
          </div>
          <div className="num flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-ink-500">افتتاحي {money(totals.openingUsd, 'USD')}</span>
            <span className="text-[var(--color-profit)]">داخل {money(totals.inUsd, 'USD')}</span>
            <span className="text-[var(--color-loss)]">خارج {money(totals.outUsd, 'USD')}</span>
            <span className="font-semibold">ختامي {money(totals.closingUsd, 'USD')}</span>
          </div>
        </div>
        <div className="overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead>
              <tr>
                <th>الخزانة</th><th>النوع</th><th>العملة</th>
                <th>افتتاحي</th><th>داخل</th><th>خارج</th><th>ختامي</th>
              </tr>
            </thead>
            <tbody>
              {monthly.loading ? <SkeletonRows rows={6} cols={7} /> : monthRows.length === 0 ? (
                <tr><td colSpan={7} className="py-8 text-center text-ink-400">لا توجد خزائن في هذا الشهر.</td></tr>
              ) : monthRows.map((r) => {
                const meta = (balances.data ?? []).find((b) => b.id === r.treasury_id);
                return (
                  <tr key={`${r.treasury_id}-${r.month_start}`}>
                    <td className="font-medium">{r.name}</td>
                    <td className="text-ink-500">{meta ? BOX_KIND_LABELS[meta.kind] ?? meta.kind : '—'}</td>
                    <td><Badge tone={r.currency === 'USD' ? 'profit' : 'due'}>{r.currency}</Badge></td>
                    <td className="num text-ink-500">{money(r.opening_balance)}</td>
                    <td className="num text-[var(--color-profit)]">{money(r.money_in)}</td>
                    <td className="num text-[var(--color-loss)]">{money(r.money_out)}</td>
                    <td className="num font-semibold">{money(r.closing_balance)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* the full ledger */}
      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-ink-200 p-2 dark:border-ink-700">
          <Select value={treasuryId} onChange={(e) => setTreasuryId(e.target.value)} className="input-sm w-40">
            <option value="">كل الخزائن</option>
            {(balances.data ?? []).map((b: any) => (
              <option key={b.id} value={b.id}>{b.name} ({b.currency})</option>
            ))}
          </Select>
          <Select value={type} onChange={(e) => setType(e.target.value)} className="input-sm w-36">
            <option value="">كل الأنواع</option>
            <option value="income">تحصيل</option>
            <option value="payment">سداد مورد</option>
            <option value="withdrawal">سحب</option>
            <option value="transfer_in">تحويل داخل</option>
            <option value="transfer_out">تحويل خارج</option>
            <option value="exchange">تحويل عملة</option>
          </Select>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input-sm w-36" />
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input-sm w-36" />
          <span className="ms-auto text-[10px] text-ink-400">
            {rows.length} حركة · الإجمالي المكافئ {money(totals.closingUsd + totals.closingEgp / rate, 'USD')}
          </span>
        </div>
        <div className="max-h-[calc(100dvh-26rem)] overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead>
              <tr>
                <th>#</th><th>التاريخ</th><th>النوع</th><th>البيان</th><th>الملف</th><th>الشخص</th>
                <th>المبلغ</th><th>USD</th><th>تأثير نقدي</th><th>الرصيد</th><th>الخزينة</th>
              </tr>
            </thead>
            <tbody>
              {ledger.loading ? <SkeletonRows rows={8} cols={11} /> : rows.length === 0 ? (
                <tr><td colSpan={11} className="py-8 text-center text-[12px] text-ink-400">لا توجد حركات في هذه الفترة.</td></tr>
              ) : rows.map((r: any) => (
                <tr key={r.id}>
                  <td className="num text-ink-400">{r.tx_no}</td>
                  <td className="ltr-force">{formatDate(r.tx_date)}</td>
                  <td>{txTypeLabel(r.type)}</td>
                  <td className="max-w-56 truncate" title={r.description}>{r.description || '—'}</td>
                  <td className="ltr-force text-brand-700 dark:text-brand-200">{r.file_number ?? '—'}</td>
                  <td>{r.person_name ?? '—'}</td>
                  <td className="num">{money(r.amount)} {r.currency}</td>
                  <td className="num">{money(r.amount_usd)}</td>
                  <td className={`num font-medium ${Number(r.cash_change) > 0 ? 'text-[var(--color-profit)]' : Number(r.cash_change) < 0 ? 'text-[var(--color-loss)]' : 'text-ink-400'}`}>
                    {Number(r.cash_change) ? money(r.cash_change) : '—'}
                  </td>
                  <td className="num text-ink-500">{money(r.running_balance)}</td>
                  <td className="text-ink-500">{r.treasury_name ?? (balances.data ?? []).find((b: any) => b.id === r.treasury_id)?.name ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <BoxesGrid />

      <p className="text-[10px] text-ink-400">
        سعر الصرف المرجعي 1 USD = {num(rate, { decimals: 2 })} {localCurrency} — يُحفظ لكل حركة سعرها التاريخي ولا يُعاد حسابه.
        • {months.data?.length ?? 0} شهر مُرحّل.
      </p>

      <TransferModal
        open={fxOpen}
        onClose={() => setFxOpen(false)}
        treasuries={(balances.data ?? []).map((b: any) => ({ id: b.id, name: b.name, currency: b.currency }))}
        onSaved={() => { setFxOpen(false); pushToast('success', 'تم التحويل', 'نقل بين خانتين — لا يؤثر على الربح ولا على الإيراد'); balances.refresh(); monthly.refresh(); ledger.refresh(); }}
      />

      <CapitalModal
        open={capitalOpen}
        onClose={() => setCapitalOpen(false)}
        treasuries={treasuries}
        onSaved={() => { setCapitalOpen(false); pushToast('success', 'تم تسجيل الإيداع'); balances.refresh(); monthly.refresh(); ledger.refresh(); }}
      />
    </div>
  );
}

/** Internal transfer: balance-sheet only, so it is never income or expense. */
function TransferModal({ open, onClose, treasuries, onSaved }: {
  open: boolean; onClose: () => void;
  treasuries: { id: string; name: string; currency: 'USD' | 'EGP' }[];
  onSaved: () => void;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fromT = treasuries.find((t) => t.id === from);
  const toT = treasuries.find((t) => t.id === to);
  const amt = parseAmount(amount);
  // A transfer keeps the currency, so the two boxes must match unless the user
  // is explicitly converting — that path belongs to exchange_currency.
  const usable = treasuries.filter((t) => t.id !== from);

  async function submit() {
    setError(null);
    if (!from || !to) return setError('اختر الخانتين');
    if (fromT && toT && fromT.currency !== toT.currency) {
      return setError('التحويل بين عملتين مختلفتين ليس تحويلًا داخليًا — استخدم «تحويل عملة»');
    }
    if (amt <= 0) return setError('أدخل مبلغًا صحيحًا');
    setBusy(true);
    try {
      await rpc('transfer_funds', {
        from_treasury: from, to_treasury: to, amount: amt,
        tx_date: date, description: desc || 'تحويل داخلي',
      });
      setAmount(''); setDesc('');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="تحويل بين الخزائن" size="sm"
      subtitle="نقل داخلي: يخرج من خانة ويدخل أخرى بنفس العملة — لا إيراد ولا مصروف ولا تغيير في الربح"
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>تسجيل التحويل</Button></>}>
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <Field label="من خزانة">
            <Select value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">— اختر —</option>
              {treasuries.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.currency})</option>)}
            </Select>
          </Field>
          <Field label="إلى خزانة">
            <Select value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">— اختر —</option>
              {usable.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.currency})</option>)}
            </Select>
          </Field>
          <Field label="المبلغ"><Input numeric value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="التاريخ"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="البيان" className="col-span-2">
            <Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="تحويل داخلي" />
          </Field>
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
      setAmount(''); setDesc('');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="إيداع نقدي / رأس مال" size="sm"
      subtitle="حقوق ملكية — لا يُحتسب إيرادًا ولا يظهر في ربح أي ملف."
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>ترحيل الإيداع</Button></>}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="المبلغ"><Input numeric value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="العملة">
          <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')}>
            <option value="USD">USD</option><option value="EGP">EGP</option>
          </Select>
        </Field>
        <Field label="الخزنة" className="col-span-2">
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
