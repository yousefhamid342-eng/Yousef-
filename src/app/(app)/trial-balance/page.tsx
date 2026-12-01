'use client';

import { useState } from 'react';
import { useRpc } from '@/lib/client/hooks';
import { Badge, Input, SkeletonRows } from '@/components/ui';
import { money, monthStart, today, formatDate } from '@/lib/shared/format';

export default function TrialBalancePage() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const { data, loading } = useRpc<any>('trial_balance', { date_from: from, date_to: to }, [from, to]);
  const rows = (data?.rows ?? []).filter((r: any) => Number(r.debit) !== 0 || Number(r.credit) !== 0);
  const balanced = Number(data?.totals?.debit ?? 0) === Number(data?.totals?.credit ?? 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">ميزان المراجعة</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">يجب أن يتساوى المدين مع الدائن دائمًا.</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input-sm w-36" />
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input-sm w-36" />
          <Badge tone={balanced ? 'profit' : 'loss'}>{balanced ? 'متوازن' : 'غير متوازن'}</Badge>
        </div>
      </div>
      <div className="card overflow-hidden">
        <div className="overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead><tr><th>الكود</th><th>الحساب</th><th>النوع</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr></thead>
            <tbody>
              {loading ? <SkeletonRows rows={10} cols={6} /> : rows.length === 0 ? (
                <tr><td colSpan={6} className="py-8 text-center text-ink-400">لا توجد قيود في الفترة ({formatDate(from)} → {formatDate(to)}).</td></tr>
              ) : rows.map((r: any) => (
                <tr key={r.account_code}>
                  <td className="num">{r.account_code}</td>
                  <td>{r.account_name}</td>
                  <td className="text-ink-500">{{ asset: 'أصول', liability: 'التزامات', equity: 'حقوق ملكية', income: 'إيرادات', expense: 'مصروفات' }[r.account_type as string]}</td>
                  <td className="num">{money(r.debit)}</td>
                  <td className="num">{money(r.credit)}</td>
                  <td className="num font-medium">{money(r.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3} className="bg-ink-100 font-semibold dark:bg-ink-700">الإجمالي</td>
                <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(data?.totals?.debit)}</td>
                <td className="num bg-ink-100 font-semibold dark:bg-ink-700">{money(data?.totals?.credit)}</td>
                <td className="bg-ink-100 dark:bg-ink-700" />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
}
