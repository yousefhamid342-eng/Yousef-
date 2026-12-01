'use client';

import { useState } from 'react';
import { useRpc } from '@/lib/client/hooks';
import { Input, SkeletonRows } from '@/components/ui';
import { money, formatDate, monthStart, today } from '@/lib/shared/format';

export default function LedgerPage() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [account, setAccount] = useState('');
  const { data, loading } = useRpc<any>('trial_balance', { date_from: from, date_to: to }, [from, to]);

  const rows = (data?.rows ?? []).filter((r: any) => !account || r.account_code.includes(account));

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-lg font-bold text-ink-900 dark:text-white">دفتر الأستاذ العام</h1>
        <p className="text-[11px] text-ink-500 dark:text-ink-300">أرصدة كل الحسابات في الفترة المحددة بعملة الأساس USD.</p>
      </div>
      <div className="card flex flex-wrap items-center gap-1.5 p-2">
        <Input value={account} onChange={(e) => setAccount(e.target.value)} placeholder="بحث بالكود أو الاسم" className="input-sm w-44" />
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input-sm w-36" />
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input-sm w-36" />
        <span className="ms-auto text-[11px] text-ink-400">{rows.length} حساب</span>
      </div>
      <div className="card overflow-hidden">
        <div className="max-h-[34rem] overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead><tr><th>الكود</th><th>الحساب</th><th>النوع</th><th>طبيعة الرصيد</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr></thead>
            <tbody>
              {loading ? <SkeletonRows rows={10} cols={7} /> : rows.map((r: any) => (
                <tr key={r.account_code}>
                  <td className="num">{r.account_code}</td>
                  <td>
                    <a href={`/journal?account=${r.account_code}`} className="text-brand-700 hover:underline dark:text-brand-200">{r.account_name}</a>
                  </td>
                  <td className="text-ink-500">{{ asset: 'أصول', liability: 'التزامات', equity: 'حقوق ملكية', income: 'إيرادات', expense: 'مصروفات' }[r.account_type as string]}</td>
                  <td className="text-ink-500">{r.normal_balance === 'debit' ? 'مدين' : 'دائن'}</td>
                  <td className="num">{money(r.debit)}</td>
                  <td className="num">{money(r.credit)}</td>
                  <td className={`num font-semibold ${Number(r.balance) >= 0 ? '' : 'text-[var(--color-loss)]'}`}>{money(r.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
