'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authApi, ApiClientError } from '@/lib/client/api';
import { Button, Field, Icon, Input } from '@/components/ui';

export function LoginForm({ setupRequired }: { setupRequired: boolean }) {
  const router = useRouter();
  const [username, setUsername] = useState(setupRequired ? 'admin' : '');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (setupRequired && pin !== confirmPin) {
      setError('الرقم السري وتأكيده غير متطابقين');
      return;
    }
    setBusy(true);
    try {
      if (setupRequired) {
        await authApi('setup', { username, pin, display_name: displayName || username });
      } else {
        await authApi('login', { username, pin });
      }
      router.replace('/');
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'تعذر الاتصال بالخادم');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-dvh place-items-center bg-gradient-to-br from-brand-900 via-brand-800 to-ink-900 px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-3 text-center text-white">
          <div className="grid size-14 place-items-center rounded-2xl bg-white/10 text-2xl font-bold backdrop-blur">م</div>
          <div>
            <h1 className="text-lg font-bold">المحاسبة المتقدمة للملفات</h1>
            <p className="mt-1 text-xs text-brand-100/80">بسهولة إكسل ودقة نظام محاسبي احترافي</p>
          </div>
        </div>

        <form onSubmit={submit} className="card space-y-3 p-5">
          <div>
            <h2 className="text-sm font-semibold text-ink-900 dark:text-white">
              {setupRequired ? 'إعداد أول حساب' : 'تسجيل الدخول'}
            </h2>
            <p className="mt-0.5 text-[11px] text-ink-500 dark:text-ink-300">
              {setupRequired
                ? 'اختر اسم المستخدم والرقم السري (4–8 أرقام). يُخزَّن الرقم مشفّرًا على الخادم فقط.'
                : 'أدخل اسم المستخدم والرقم السري.'}
            </p>
          </div>

          <Field label="اسم المستخدم">
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username"
              placeholder="admin" required className="ltr-force" />
          </Field>

          {setupRequired && (
            <Field label="الاسم المعروض" hint="اختياري">
              <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="مدير النظام" />
            </Field>
          )}

          <Field label="الرقم السري">
            <Input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)}
              autoComplete={setupRequired ? 'new-password' : 'current-password'} placeholder="••••" required
              maxLength={8} className="ltr-force tracking-[0.3em]" />
          </Field>

          {setupRequired && (
            <Field label="تأكيد الرقم السري">
              <Input type="password" inputMode="numeric" value={confirmPin} onChange={(e) => setConfirmPin(e.target.value)}
                autoComplete="new-password" placeholder="••••" required maxLength={8} className="ltr-force tracking-[0.3em]" />
            </Field>
          )}

          {error && (
            <div className="flex items-start gap-1.5 rounded-lg bg-loss/10 px-2.5 py-2 text-[12px] font-medium text-loss">
              <Icon.warning className="mt-0.5 size-3.5 shrink-0" /> {error}
            </div>
          )}

          <Button type="submit" variant="primary" loading={busy} className="w-full">
            {setupRequired ? 'إنشاء الحساب والبدء' : 'دخول'}
          </Button>

          <p className="text-center text-[10px] leading-4 text-ink-400">
            جميع الحسابات محمية بجلسة على الخادم، ولا تُحفظ أي بيانات مالية في المتصفح.
          </p>
        {!setupRequired && (
            <Link href="/join" className="block text-center text-[11px] font-semibold text-brand-600">
              معندكش حساب؟ اعمل حساب بالرابط
            </Link>
          )}
        </form>
      </div>
    </div>
  );
}
