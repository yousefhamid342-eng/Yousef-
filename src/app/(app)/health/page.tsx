import { dbHealth } from '@/lib/server/sql-runner';
import { userCount } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

export default async function HealthPage() {
  const [health, users] = await Promise.all([dbHealth().catch((e) => ({ ok: false, driver: 'unknown', version: String(e) })), userCount().catch(() => -1)]);
  return (
    <div className="card max-w-xl space-y-2 p-4 text-sm">
      <h1 className="text-base font-bold">حالة النظام</h1>
      <Row label="قاعدة البيانات" value={health.ok ? 'متصلة ✓' : 'غير متصلة ✗'} />
      <Row label="المشغل (Driver)" value={health.driver} />
      <Row label="الإصدار" value={String(health.version).slice(0, 60)} />
      <Row label="عدد المستخدمين" value={String(users)} />
      <p className="text-[11px] text-ink-400">
        المشغل «local» يعني قاعدة PostgreSQL مدمجة داخل التطبيق. «supabase» يعني الاتصال بمشروع Supabase.
      </p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between border-b border-ink-100 py-1 text-[12px] last:border-0 dark:border-ink-700/60">
      <span className="text-ink-500">{label}</span>
      <span className="num font-medium">{value}</span>
    </div>
  );
}
