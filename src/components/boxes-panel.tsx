'use client';

import { useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { Badge, Button, Field, Icon, Input, Modal, Select, SkeletonRows } from '@/components/ui';
import { money } from '@/lib/shared/format';

export type Box = {
  id: string;
  name: string;
  currency: 'USD' | 'EGP';
  kind: 'cash' | 'bank' | 'company' | 'credit' | 'country';
  country: string | null;
  account_code: string | null;
  opening_balance: number;
  current_balance: number;
  money_in: number;
  money_out: number;
  net_usd: number;
  is_active: boolean;
};

const KIND_LABEL: Record<Box['kind'], string> = {
  cash: 'نقدية',
  bank: 'بنك',
  company: 'الشركة',
  credit: 'فيزا',
  country: 'دولة',
};

const KIND_ICON: Record<Box['kind'], keyof typeof Icon> = {
  cash: 'wallet',
  bank: 'cash',
  company: 'chart',
  credit: 'receipt',
  country: 'grid',
};

/** One card per box: money in, money out, and what it holds now. */
export function BoxCard({ box, onPay, onOpen }: { box: Box; onPay?: () => void; onOpen?: () => void }) {
  const IconCmp = (Icon[KIND_ICON[box.kind]] ?? Icon.wallet) as React.ComponentType<{ className?: string }>;
  const isCredit = box.kind === 'credit';
  const owed = Math.abs(Number(box.current_balance));

  return (
    <div className="card space-y-2 p-2.5">
      <div className="flex items-start justify-between gap-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-brand-100 text-brand-700 dark:bg-brand-800 dark:text-brand-100">
            <IconCmp className="size-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-semibold text-ink-900 dark:text-white">{box.name}</div>
            <div className="text-[10px] text-ink-400">
              {KIND_LABEL[box.kind]} · <span className="ltr-force">{box.currency}</span>
              {box.country ? ` · ${box.country}` : ''}
            </div>
          </div>
        </div>
        {onOpen && (
          <Button size="xs" variant="ghost" onClick={onOpen} aria-label="التفاصيل">
            <Icon.eye className="size-3.5" />
          </Button>
        )}
      </div>

      <div className={isCredit ? 'rounded-lg bg-[var(--color-due)]/10 px-2 py-1.5' : 'rounded-lg bg-ink-50 px-2 py-1.5 dark:bg-ink-800/50'}>
        <div className="text-[10px] text-ink-400">{isCredit ? 'المستحق على الفيزا' : 'الرصيد الحالي'}</div>
        <div className={`num text-[15px] font-bold ${isCredit && owed > 0 ? 'text-[var(--color-due)]' : 'text-ink-900 dark:text-white'}`}>
          {money(isCredit ? owed : box.current_balance, box.currency)}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1 text-[10px]">
        <div className="rounded-md border border-ink-100 px-1.5 py-1 dark:border-ink-700/60">
          <div className="text-ink-400">داخل</div>
          <div className="num font-semibold text-[var(--color-profit)]">{money(box.money_in, box.currency)}</div>
        </div>
        <div className="rounded-md border border-ink-100 px-1.5 py-1 dark:border-ink-700/60">
          <div className="text-ink-400">خارج</div>
          <div className="num font-semibold text-[var(--color-loss)]">{money(Math.abs(box.money_out), box.currency)}</div>
        </div>
      </div>

      {isCredit && onPay && (
        <Button size="xs" variant="primary" className="w-full" onClick={onPay}>
          <Icon.cash className="size-3.5" /> سداد الفيزا
        </Button>
      )}
    </div>
  );
}

/** All boxes grouped by kind, each in its own card. */
export function BoxesGrid({ onSelect }: { onSelect?: (box: Box) => void }) {
  const { data, loading, refresh } = useRpc<Box[]>('treasuries_list', {}, []);
  const [creating, setCreating] = useState(false);
  const [payTarget, setPayTarget] = useState<Box | null>(null);
  const boxes = data ?? [];

  const groups = [
    { kind: 'cash' as const, title: 'النقدية' },
    { kind: 'bank' as const, title: 'البنك' },
    { kind: 'company' as const, title: 'الشركة' },
    { kind: 'credit' as const, title: 'الفيزا' },
    { kind: 'country' as const, title: 'الأردن والدول' },
  ];

  if (loading) return <SkeletonRows rows={3} cols={4} />;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-[12px] font-semibold">الخانات</h2>
          <p className="text-[10px] text-ink-400">كل خانة برصيدها المستقل — يدخل ويخرج على حدة، وينعكس على الميزانية.</p>
        </div>
        <Button size="sm" onClick={() => setCreating(true)}><Icon.plus /> خانة جديدة</Button>
      </div>

      {groups.map((g) => {
        const items = boxes.filter((b) => b.kind === g.kind);
        if (items.length === 0) return null;
        const credit = g.kind === 'credit';
        const total = items.reduce((s, b) => s + (credit ? Math.abs(Number(b.current_balance)) : Number(b.current_balance)), 0);
        return (
          <section key={g.kind} className="space-y-1.5">
            <div className="flex items-baseline justify-between">
              <h3 className="text-[11px] font-semibold text-ink-600 dark:text-ink-300">{g.title}</h3>
              <span className="num text-[11px] text-ink-500">{money(total, items[0].currency)}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-4">
              {items.map((b) => (
                <BoxCard key={b.id} box={b} onPay={() => setPayTarget(b)} onOpen={() => onSelect?.(b)} />
              ))}
            </div>
          </section>
        );
      })}

      <CreateBoxModal open={creating} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); void refresh?.(); }} />
      <PayCardModal
        card={payTarget}
        cashBoxes={boxes.filter((b) => b.kind !== 'credit' && b.currency === payTarget?.currency)}
        onClose={() => setPayTarget(null)}
        onDone={() => { setPayTarget(null); void refresh?.(); }}
      />
    </div>
  );
}

function CreateBoxModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Box['kind']>('bank');
  const [currency, setCurrency] = useState<'USD' | 'EGP'>('EGP');
  const [opening, setOpening] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim()) return pushToast('error', 'اسم الخانة مطلوب');
    setBusy(true);
    try {
      await rpc('treasury_create', { name: name.trim(), kind, currency, opening_balance: Number(opening) || 0 });
      pushToast('success', `تم إنشاء خانة ${name}`, `حساب مستقل في الميزانية`);
      setName(''); setOpening('');
      onCreated();
    } catch (e) {
      pushToast('error', 'تعذر الإنشاء', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="خانة جديدة" subtitle="تحصل على حساب مستقل في الميزانية" size="sm"
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>إنشاء</Button></>}>
      <div className="space-y-2">
        <Field label="الاسم"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="بنك مصر" /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="النوع" hint={kind === 'credit' ? 'التزام — يُخصم منه السداد' : undefined}>
            <Select value={kind} onChange={(e) => setKind(e.target.value as Box['kind'])}>
              {(Object.keys(KIND_LABEL) as Box['kind'][]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
          </Field>
          <Field label="العملة">
            <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'USD' | 'EGP')}>
              <option value="EGP">جنيه EGP</option>
              <option value="USD">دولار USD</option>
            </Select>
          </Field>
        </div>
        <Field label="الرصيد الافتتاحي" hint="اختياري">
          <Input numeric value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="0" />
        </Field>
      </div>
    </Modal>
  );
}

function PayCardModal({ card, cashBoxes, onClose, onDone }: {
  card: Box | null; cashBoxes: Box[]; onClose: () => void; onDone: () => void;
}) {
  const [fromId, setFromId] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!card) return;
    const value = Number(amount);
    if (!value || value <= 0) return pushToast('error', 'أدخل مبلغًا صحيحًا');
    if (!fromId) return pushToast('error', 'اختر الخانة التي تدفع منها');
    setBusy(true);
    try {
      await rpc('credit_card_pay', { card_id: card.id, from_id: fromId, amount: value });
      pushToast('success', 'تم سداد الفيزا', 'نقل بين خانتين — لا يؤثر على صافي الربح');
      setAmount('');
      onDone();
    } catch (e) {
      pushToast('error', 'تعذر السداد', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={!!card} onClose={onClose} title={`سداد ${card?.name ?? ''}`}
      subtitle="ينقل المبلغ من خانة إلى الفيزا ويقلل المستحق" size="sm"
      footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" loading={busy} onClick={submit}>سداد</Button></>}>
      <div className="space-y-2">
        <div className="rounded-lg bg-ink-50 px-2 py-1.5 text-[11px] dark:bg-ink-800/50">
          المستحق حاليًا: <span className="num font-bold">{money(Math.abs(Number(card?.current_balance ?? 0)), card?.currency ?? 'EGP')}</span>
        </div>
        <Field label="من خانة">
          <Select value={fromId} onChange={(e) => setFromId(e.target.value)}>
            <option value="">— اختر —</option>
            {cashBoxes.map((b) => <option key={b.id} value={b.id}>{b.name} ({b.currency})</option>)}
          </Select>
        </Field>
        <Field label="المبلغ" hint={card ? `بالـ ${card.currency}` : undefined}>
          <Input numeric value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <p className="text-[10px] text-ink-400">السداد حركة بين خانتين: لا يزيد المصروف ولا ينقص الربح.</p>
      </div>
    </Modal>
  );
}
