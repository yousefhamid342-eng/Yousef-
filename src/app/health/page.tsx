import { dbHealth } from '@/lib/server/sql-runner';
import { driverDiagnostics, DRIVER } from '@/lib/server/sql-runner';
import { userCount } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

export default async function HealthPage() {
  const [health, users] = await Promise.all([
    dbHealth().catch((e) => ({ ok: false, version: String(e), driver: DRIVER })),
    userCount().catch(() => -1),
  ]);
  const diag = driverDiagnostics();

  return (
    <div className="card mx-auto max-w-2xl space-y-2 p-4 text-sm">
      <h1 className="text-base font-bold">حالة النظام / System health</h1>
      <Row label="قاعدة البيانات / Database" value={health.ok ? 'متصلة ✓' : 'غير متصلة ✗'} />
      <Row label="المشغل / Driver" value={health.driver} />
      <Row label="الإصدار / Version" value={String(health.version).slice(0, 70)} />
      <Row label="عدد المستخدمين / Users" value={String(users)} />
      <Row label="عنوان Supabase / URL variable" value={diag.urlVariable ?? 'غير موجود / missing'} />
      <Row label="مفتاح الخدمة / Service key variable" value={diag.keyVariable ?? 'غير موجود / missing'} />
      <div className="pt-1 text-[11px] text-ink-400">
        المشغل «local» يعني قاعدة PostgreSQL مدمجة داخل التطبيق. «supabase» يعني الاتصال بمشروع Supabase.
        <br />
        driver «local» = embedded database; «supabase» = connected to the Supabase project.
      </div>
      <details className="pt-2 text-[11px]">
        <summary className="cursor-pointer text-ink-500">متغيرات البيئة المتاحة / Visible env names</summary>
        <ul className="mt-1 grid grid-cols-2 gap-x-3">
          {Object.entries(diag.candidates).map(([k, v]) => (
            <li key={k} className="num flex items-center justify-between">
              <span className="truncate text-ink-400">{k}</span>
              <span className={v ? 'text-[var(--color-profit)]' : 'text-ink-300'}>{v ? '✓' : '—'}</span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-ink-100 py-1 text-[12px] last:border-0 dark:border-ink-700/60">
      <span className="text-ink-500">{label}</span>
      <span className="num truncate font-medium">{value}</span>
    </div>
  );
}
