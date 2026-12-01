'use client';

import Link from 'next/link';
import { useRpc } from '@/lib/client/hooks';
import { Badge, Icon } from '@/components/ui';
import { money, formatDate } from '@/lib/shared/format';

type Reminder = {
  id: string;
  file_number: string;
  file_name: string;
  due_date: string;
  days_left: number;
  remaining_customer_balance_usd: number;
  urgency: 'overdue' | 'today' | 'soon';
};

/** The banner that appears before a payment date arrives. */
export function DueReminders({ days = 2 }: { days?: number }) {
  const { data } = useRpc<Reminder[]>('due_reminders', { days }, [days]);
  const items = data ?? [];
  if (items.length === 0) return null;

  const overdue = items.filter((i) => i.urgency === 'overdue');
  const dueSoon = items.filter((i) => i.urgency !== 'overdue');

  return (
    <section className={`card p-2.5 ${overdue.length ? 'border-[var(--color-loss)]/40' : 'border-[var(--color-due)]/40'}`}>
      <div className="mb-1.5 flex items-center gap-1.5">
        <Icon.warning className={`size-3.5 ${overdue.length ? 'text-[var(--color-loss)]' : 'text-[var(--color-due)]'}`} />
        <h2 className="text-[12px] font-semibold">مواعيد الدفع</h2>
        <span className="text-[10px] text-ink-400">
          {overdue.length > 0 && `${overdue.length} متأخر`}
          {overdue.length > 0 && dueSoon.length > 0 && ' · '}
          {dueSoon.length > 0 && `${dueSoon.length} خلال ${days} أيام`}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {items.slice(0, 8).map((r) => (
          <Link key={r.id} href={`/files/${r.id}`}
            className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition hover:bg-ink-50 dark:hover:bg-ink-800 ${
              r.urgency === 'overdue' ? 'border-[var(--color-loss)]/50' : 'border-ink-200 dark:border-ink-700'
            }`}>
            <span className="ltr-force font-semibold">{r.file_number}</span>
            <span className="max-w-28 truncate text-ink-500">{r.file_name}</span>
            <Badge tone={r.urgency === 'overdue' ? 'loss' : r.urgency === 'today' ? 'due' : 'neutral'}>
              {r.urgency === 'overdue'
                ? `متأخر ${Math.abs(r.days_left)} يوم`
                : r.urgency === 'today' ? 'اليوم' : `بعد ${r.days_left} يوم`}
            </Badge>
            <span className="num text-ink-400">{money(r.remaining_customer_balance_usd, 'USD')}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
