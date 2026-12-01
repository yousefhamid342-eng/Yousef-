'use client';

import { useRpc } from '@/lib/client/hooks';
import { Badge, SkeletonRows } from '@/components/ui';

const TYPE_LABEL: Record<string, string> = {
  asset: 'أصول', liability: 'التزامات', equity: 'حقوق ملكية', income: 'إيرادات', expense: 'مصروفات',
};

export default function AccountsPage() {
  const { data, loading } = useRpc<any>('bootstrap', {}, []);
  const accounts = (data?.accounts ?? []).filter((a: any) => !a.is_group);

  const grouped = ['asset', 'liability', 'equity', 'income', 'expense'].map((type) => ({
    type,
    items: accounts.filter((a: any) => a.type === type),
  }));

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-lg font-bold text-ink-900 dark:text-white">شجرة الحسابات</h1>
        <p className="text-[11px] text-ink-500 dark:text-ink-300">
          الحسابات الجاهزة التي يستخدمها المحرك تلقائيًا — لا تحتاج لإعدادها يدويًا.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
        {grouped.map((g) => (
          <section key={g.type} className="card overflow-hidden">
            <div className="border-b border-ink-200 px-2.5 py-1.5 text-[12px] font-semibold dark:border-ink-700">
              {TYPE_LABEL[g.type]} <span className="text-[10px] font-normal text-ink-400">({g.items.length})</span>
            </div>
            <table className="w-full text-[12px]">
              <tbody>
                {loading ? <SkeletonRows rows={4} cols={2} /> : g.items.map((a: any) => (
                  <tr key={a.code} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                    <td className="num px-2.5 py-1 text-ink-400">{a.code}</td>
                    <td className="px-1 py-1">{a.name}</td>
                    <td className="px-2 py-1 text-end">
                      <Badge tone={a.normal_balance === 'debit' ? 'paid' : 'neutral'}>
                        {a.normal_balance === 'debit' ? 'مدين' : 'دائن'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </div>
  );
}
