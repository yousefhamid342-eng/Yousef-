'use client';

import { useState } from 'react';
import { useRpc } from '@/lib/client/hooks';
import { Button, Icon, Input, SkeletonRows } from '@/components/ui';
import { money, formatDate, monthStart, today } from '@/lib/shared/format';

export default function JournalPage() {
  const [account, setAccount] = useState('');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const { data, loading } = useRpc<any>('general_ledger', { account_code: account || '1010', date_from: from, date_to: to }, [account, from, to]);

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-lg font-bold text-ink-900 dark:text-white">قيود اليومية ودفتر الأستاذ</h1>
        <p className="text-[11px] text-ink-500 dark:text-ink-300">
          كل حركة في الواجهة البسيطة تُنشئ قيدًا مزدوجًا متوازنًا تلقائيًا بعملة الأساس USD.
        </p>
      </div>
      <div className="card flex flex-wrap items-center gap-1.5 p-2">
        <Input value={account} onChange={(e) => setAccount(e.target.value.toUpperCase())} placeholder="كود الحساب (1010)" className="input-sm w-32 ltr-force" />
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input-sm w-36" />
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input-sm w-36" />
        <Button size="sm" variant="ghost" onClick={() => (window.location.href = '/ledger')}><Icon.file /> دفتر الأستاذ الكامل</Button>
      </div>
      <div className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-ink-200 p-2 text-[12px] dark:border-ink-700">
          <span className="font-semibold">الحساب {data?.account_code ?? '—'}</span>
          <span className="text-ink-500">رصيد افتتاحي: <b className="num">{money(data?.opening_balance)}</b></span>
        </div>
        <div className="max-h-[32rem] overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12px]">
            <thead><tr><th>القيد</th><th>التاريخ</th><th>الملف</th><th>البيان</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr></thead>
            <tbody>
              {loading ? <SkeletonRows rows={8} cols={7} /> : (data?.rows ?? []).length === 0 ? (
                <tr><td colSpan={7} className="py-8 text-center text-ink-400">لا توجد حركات على هذا الحساب في الفترة.</td></tr>
              ) : (data?.rows ?? []).map((r: any, i: number) => (
                <tr key={i}>
                  <td className="num text-ink-400">{r.entry_no}</td>
                  <td className="ltr-force">{formatDate(r.entry_date)}</td>
                  <td className="ltr-force">{r.file_number ?? '—'}</td>
                  <td className="max-w-72 truncate">{r.memo}</td>
                  <td className="num">{r.debit ? money(r.debit) : '—'}</td>
                  <td className="num">{r.credit ? money(r.credit) : '—'}</td>
                  <td className="num font-medium">{money(r.running_balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
