'use client';

import { useRpc } from '@/lib/client/hooks';
import { Badge, SkeletonRows } from '@/components/ui';
import { money, today, formatDate } from '@/lib/shared/format';

export default function BalanceSheetPage() {
  const { data, loading } = useRpc<any>('balance_sheet', { date_to: today() }, []);
  const t = data?.totals ?? {};

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-ink-900 dark:text-white">الميزانية العمومية</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-300">كما في {formatDate(today())} — بعملة الأساس USD.</p>
        </div>
        <Badge tone={Math.abs(Number(t.balanced ?? 0)) < 0.02 ? 'profit' : 'loss'}>
          {Math.abs(Number(t.balanced ?? 0)) < 0.02 ? 'متوازنة' : `فرق ${money(t.balanced)}`}
        </Badge>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Sheet title="الأصول" rows={data?.assets ?? []} total={t.assets} loading={loading} tone="profit" />
        <div className="space-y-3">
          <Sheet title="الالتزامات" rows={data?.liabilities ?? []} total={t.liabilities} loading={loading} tone="due" />
          <Sheet title="حقوق الملكية" rows={data?.equity ?? []} total={t.equity} loading={loading} tone="paid"
            extra={[{ account_name: 'صافي ربح/خسارة الفترة', balance: t.net_profit }]} />
          <div className="card flex items-center justify-between p-2.5 text-[12px]">
            <span className="text-ink-500">إجمالي الالتزامات + حقوق الملكية</span>
            <span className="num font-bold">{money(t.liabilities_and_equity)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Sheet({ title, rows, total, loading, tone, extra = [] }: {
  title: string; rows: any[]; total: number; loading: boolean; tone: 'profit' | 'due' | 'paid'; extra?: any[];
}) {
  return (
    <section className="card overflow-hidden">
      <div className="flex items-center justify-between border-b border-ink-200 px-2.5 py-1.5 dark:border-ink-700">
        <h2 className="text-[12px] font-semibold">{title}</h2>
        <Badge tone={tone}>{money(total)}</Badge>
      </div>
      <table className="w-full text-[12px]">
        <tbody>
          {loading ? <SkeletonRows rows={4} cols={2} /> : rows.length === 0 && extra.length === 0 ? (
            <tr><td className="px-2.5 py-4 text-center text-ink-400">لا توجد أرصدة.</td></tr>
          ) : (
            <>
              {rows.map((r: any) => (
                <tr key={r.account_code} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                  <td className="px-2.5 py-1"><span className="num text-ink-400">{r.account_code}</span> {r.account_name}</td>
                  <td className="num px-2.5 py-1 text-end">{money(r.balance)}</td>
                </tr>
              ))}
              {extra.map((r: any) => (
                <tr key={r.account_name} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                  <td className="px-2.5 py-1">{r.account_name}</td>
                  <td className="num px-2.5 py-1 text-end">{money(r.balance)}</td>
                </tr>
              ))}
            </>
          )}
        </tbody>
      </table>
    </section>
  );
}
