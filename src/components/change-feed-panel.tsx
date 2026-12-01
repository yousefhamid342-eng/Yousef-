'use client';

import { useRpc } from '@/lib/client/hooks';
import { Badge, SkeletonRows } from '@/components/ui';
import { formatDate } from '@/lib/shared/format';

/** Admins only: who changed what, when. */
export function ChangeFeedPanel({ limit = 60 }: { limit?: number }) {
  const { data, loading } = useRpc<any[]>('change_feed', { limit }, []);

  const labeled = (a: any) => {
    const f = a.file_number ? `${a.file_number}${a.file_name ? ' — ' + a.file_name : ''}` : null;
    switch (a.action) {
      case 'create': return f ? `أنشأ الملف ${f}` : 'أنشأ سجلًا جديدًا';
      case 'update': return f ? `عدّل الملف ${f}` : 'عدّل بيانات';
      case 'delete': return f ? `حذف الملف ${f}` : 'حذف سجلًا';
      case 'due_date': return f ? `حدد موعد الدفع للملف ${f}` : 'حدد موعد دفع';
      case 'reset_pin': return 'أعاد تعيين رقم سري';
      case 'update_profile': return 'عدّل ملفه الشخصي';
      case 'void': return 'ألغى حركة';
      case 'capital': return 'أضاف رأس مال';
      case 'pay_credit': return 'سدّد فيزا';
      default: return `${a.action} — ${a.table_name}`;
    }
  };

  const tone = (a: string) =>
    a === 'delete' || a === 'void' ? 'loss' : a === 'create' || a === 'capital' ? 'profit' : 'neutral';

  return (
    <section className="card overflow-hidden">
      <div className="border-b border-ink-200 px-2.5 py-1.5 dark:border-ink-700">
        <h2 className="text-[12px] font-semibold">سجل التغييرات</h2>
        <p className="text-[10px] text-ink-400">من عدّل، ماذا عدّل، ومتى — أنت فقط ترى هذا السجل</p>
      </div>
      <div className="max-h-80 overflow-auto scroll-thin">
        <table className="grid-table w-full text-[11px]">
          <thead><tr><th>الوقت</th><th>من</th><th>ماذا</th></tr></thead>
          <tbody>
            {loading ? <SkeletonRows rows={5} cols={3} /> : (data ?? []).length === 0 ? (
              <tr><td colSpan={3} className="py-6 text-center text-ink-400">لا يوجد سجل بعد.</td></tr>
            ) : (data ?? []).map((a: any) => (
              <tr key={a.id}>
                <td className="ltr-force whitespace-nowrap text-ink-500">
                  {formatDate(a.created_at)} {String(a.created_at).slice(11, 16)}
                </td>
                <td>
                  <span className="font-medium">{a.username ?? '—'}</span>
                  {a.user_handle && a.user_handle !== a.username && (
                    <span className="ltr-force ms-1 text-[10px] text-ink-400">{a.user_handle}</span>
                  )}
                </td>
                <td><Badge tone={tone(a.action) as any}>{labeled(a)}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
