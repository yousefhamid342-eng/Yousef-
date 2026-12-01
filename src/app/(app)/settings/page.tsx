'use client';

import { useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { useApp } from '@/components/app-shell';
import { Badge, Button, Field, Icon, Input, Select, SkeletonRows, Switch } from '@/components/ui';
import { money, parseAmount, formatDate } from '@/lib/shared/format';
import { UsersPanel } from '@/components/users-panel';
import { ChangeFeedPanel } from '@/components/change-feed-panel';
import { DueReminders } from '@/components/due-reminders';

export default function SettingsPage() {
  const { boot, refreshBoot, setMode, mode } = useApp();
  const [company, setCompany] = useState(boot?.settings?.company_name ?? '');
  const [rate, setRate] = useState(boot?.settings?.reporting_egp_per_usd ?? String(boot?.reporting_rate ?? 50));
  const [defaultRate, setDefaultRate] = useState(boot?.settings?.default_egp_per_usd ?? '50');
  const [saving, setSaving] = useState(false);
  const [newDate, setNewDate] = useState('');
  const [newRate, setNewRate] = useState('');
  const audit = useRpc<any[]>('audit_log', { limit: 60 }, []);

  async function save() {
    setSaving(true);
    try {
      await rpc('update_settings', {
        company_name: company,
        reporting_egp_per_usd: String(parseAmount(rate)),
        default_egp_per_usd: String(parseAmount(defaultRate)),
      });
      await refreshBoot();
      pushToast('success', 'تم حفظ الإعدادات');
    } catch (e) {
      pushToast('error', 'تعذر الحفظ', (e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-lg font-bold text-ink-900 dark:text-white">إعدادات متقدمة</h1>
        <p className="text-[11px] text-ink-500 dark:text-ink-300">سعر التقارير، العملة، سجل التدقيق، ومعدلات الصرف.</p>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <section className="card space-y-2 p-3">
          <h2 className="text-[12px] font-semibold">عام</h2>
          <Field label="اسم الشركة"><Input value={company} onChange={(e) => setCompany(e.target.value)} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="سعر التقارير (EGP لكل USD)" hint={`الحالي ${Number(boot?.reporting_rate ?? 50).toFixed(2)}`}>
              <Input numeric value={rate} onChange={(e) => setRate(e.target.value)} />
            </Field>
            <Field label="السعر الافتراضي للحركات الجديدة">
              <Input numeric value={defaultRate} onChange={(e) => setDefaultRate(e.target.value)} />
            </Field>
          </div>
          <div className="flex items-center justify-between rounded-lg border border-ink-200 px-2.5 py-1.5 dark:border-ink-600">
            <div>
              <div className="text-[12px] font-medium">الوضع المتقدم</div>
              <div className="text-[10px] text-ink-400">إظهار القيود ودفتر الأستاذ وميزان المراجعة</div>
            </div>
            <Switch checked={mode === 'advanced'} onChange={(v) => setMode(v ? 'advanced' : 'simple')} />
          </div>
          <Button variant="primary" loading={saving} onClick={save}><Icon.save /> حفظ الإعدادات</Button>
        </section>

        <section className="card space-y-2 p-3">
          <h2 className="text-[12px] font-semibold">أسعار الصرف التاريخية</h2>
          <p className="text-[10px] text-ink-400">
            كل حركة تحتفظ بسعرها التاريخي. تغيير السعر هنا لا يعيد حساب أي حركة سابقة.
          </p>
          <div className="flex items-end gap-1.5">
            <Field label="التاريخ"><Input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} /></Field>
            <Field label="EGP لكل USD"><Input numeric value={newRate} onChange={(e) => setNewRate(e.target.value)} /></Field>
            <Button onClick={async () => {
              if (!newDate || !newRate) return;
              try {
                await rpc('add_exchange_rate', { rate_date: newDate, egp_per_usd: parseAmount(newRate) });
                await refreshBoot();
                setNewDate('');
                setNewRate('');
                pushToast('success', 'تم تسجيل سعر الصرف', 'الحركات السابقة تحتفظ بأسعارها التاريخية');
              } catch (e) {
                pushToast('error', 'تعذر الحفظ', (e as Error).message);
              }
            }}>إضافة</Button>
          </div>
          <div className="max-h-40 overflow-auto scroll-thin rounded-lg border border-ink-200 dark:border-ink-600">
            <table className="w-full text-[11px]">
              <tbody>
                {(boot?.rates ?? []).map((r) => (
                  <tr key={r.rate_date} className="border-b border-ink-100 last:border-0 dark:border-ink-700/60">
                    <td className="ltr-force px-2 py-1">{formatDate(r.rate_date)}</td>
                    <td className="num px-2 py-1 text-end font-medium">{Number(r.egp_per_usd).toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {boot?.user?.role === 'admin' && <DueReminders days={2} />}
      {boot?.user?.role === 'admin' && <UsersPanel meId={boot.user.id} />}
      {boot?.user?.role === 'admin' && <ChangeFeedPanel limit={60} />}

      <section className="card overflow-hidden">
        <div className="border-b border-ink-200 px-2.5 py-1.5 text-[12px] font-semibold dark:border-ink-700">سجل التدقيق (آخر 60 عملية)</div>
        <div className="max-h-80 overflow-auto scroll-thin">
          <table className="grid-table w-full text-[11px]">
            <thead><tr><th>الوقت</th><th>الجدول</th><th>العملية</th><th>المستخدم</th><th>السجل</th></tr></thead>
            <tbody>
              {audit.loading ? <SkeletonRows rows={6} cols={5} /> : (audit.data ?? []).length === 0 ? (
                <tr><td colSpan={5} className="py-6 text-center text-ink-400">لا يوجد سجل بعد.</td></tr>
              ) : (audit.data ?? []).map((a: any) => (
                <tr key={a.id}>
                  <td className="ltr-force text-ink-500">{formatDate(a.created_at)} {String(a.created_at).slice(11, 16)}</td>
                  <td>{a.table_name}</td>
                  <td><Badge tone={a.action === 'void' || a.action === 'delete' ? 'loss' : a.action === 'create' ? 'profit' : 'neutral'}>{a.action}</Badge></td>
                  <td>{a.username ?? '—'}</td>
                  <td className="ltr-force text-ink-400">{String(a.record_id ?? '').slice(0, 8)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
