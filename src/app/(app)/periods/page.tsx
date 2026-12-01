'use client';

import { useRpc } from '@/lib/client/hooks';
import { Badge, SkeletonRows } from '@/components/ui';
import { formatDate } from '@/lib/shared/format';

export default function PeriodsPage() {
  const { data, loading } = useRpc<any>('bootstrap', {}, []);
  const periods = data?.periods ?? [];

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-lg font-bold text-ink-900 dark:text-white">الفترات المحاسبية</h1>
        <p className="text-[11px] text-ink-500 dark:text-ink-300">
          تُنشأ الفترة تلقائيًا عند أول حركة. الفترة المقفلة تمنع الترحيل فيها لحماية الأرقام المُرحّلة.
        </p>
      </div>
      <div className="card overflow-hidden">
        <table className="grid-table w-full text-[12px]">
          <thead><tr><th>الفترة</th><th>من</th><th>إلى</th><th>الحالة</th></tr></thead>
          <tbody>
            {loading ? <SkeletonRows rows={5} cols={4} /> : periods.length === 0 ? (
              <tr><td colSpan={4} className="py-8 text-center text-ink-400">لا توجد فترات بعد.</td></tr>
            ) : periods.map((p: any) => (
              <tr key={p.period_start}>
                <td className="ltr-force font-medium">{String(p.period_start).slice(0, 7)}</td>
                <td className="ltr-force">{formatDate(p.period_start)}</td>
                <td className="ltr-force">{formatDate(p.period_end)}</td>
                <td>{p.status === 'locked' ? <Badge tone="archived">مقفلة</Badge> : <Badge tone="paid">مفتوحة</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
