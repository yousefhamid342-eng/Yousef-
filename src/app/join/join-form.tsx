'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { authApi, ApiClientError } from '@/lib/client/api';
import { Button, Field, Input } from '@/components/ui';

/** Four big digit boxes — easier to fill on a phone than one long field. */
function PinBoxes({
  value,
  onChange,
  autoFocus,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  label: string;
}) {
  return (
    <div>
      <div className="mb-1 text-[11px] font-medium text-ink-600 dark:text-ink-300">{label}</div>
      <div className="flex flex-row-reverse justify-center gap-2" dir="ltr">
        {[0, 1, 2, 3].map((i) => (
          <input
            key={i}
            id={autoFocus && i === 0 ? 'join-pin-0' : `join-pin-${label}-${i}`}
            autoFocus={autoFocus && i === 0}
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={1}
            value={value[i] ?? ''}
            onChange={(e) => {
              const digit = e.target.value.replace(/\D/g, '').slice(-1);
              const next = (value.slice(0, i) + digit + value.slice(i + 1)).slice(0, 4);
              onChange(next);
              if (digit) {
                const el = document.getElementById(`join-pin-${label}-${i + 1}`) as HTMLInputElement | null;
                el?.focus();
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && !value[i] && i > 0) {
                const el = document.getElementById(`join-pin-${label}-${i - 1}`) as HTMLInputElement | null;
                el?.focus();
              }
            }}
            className="h-12 w-11 rounded-xl border border-ink-200 bg-white text-center text-xl font-bold tabular-nums text-ink-900 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 dark:border-ink-700 dark:bg-ink-900 dark:text-white"
            aria-label={`${label} ${i + 1}`}
          />
        ))}
      </div>
    </div>
  );
}

export function JoinForm({ open }: { open: boolean }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = name.trim().length >= 2 && /^\d{4}$/.test(pin) && pin === confirmPin;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (pin !== confirmPin) {
      setError('الرقم السري وتأكيده غير متطابقين');
      return;
    }
    setBusy(true);
    try {
      await authApi('register', { username: name.trim(), pin });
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
            <h1 className="text-lg font-bold">إنشاء حساب جديد</h1>
            <p className="mt-1 text-xs text-brand-100/80">اسمك هو اسم الدخول، والرقم السري من 4 أرقام تختاره أنت</p>
          </div>
        </div>

        {!open ? (
          <div className="card space-y-3 p-5 text-center">
            <div className="text-sm font-semibold text-ink-900 dark:text-white">التسجيل مغلق حاليًا</div>
            <p className="text-[11px] text-ink-500 dark:text-ink-300">
              وصل عدد الحسابات للحد الأقصى. كلّم مدير النظام ليفتح مكانًا أو ينشئ لك حسابًا.
            </p>
            <Link href="/login" className="block text-xs font-semibold text-brand-600">رجوع لتسجيل الدخول</Link>
          </div>
        ) : (
          <form onSubmit={submit} className="card space-y-4 p-5">
            <Field label="اسمك" hint="هو نفسه اسم الدخول">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="مثال: أحمد علي"
                autoComplete="name"
                autoFocus
                maxLength={40}
                required
              />
            </Field>

            <PinBoxes label="الرقم السري" value={pin} onChange={setPin} autoFocus={false} />
            <PinBoxes label="تأكيد" value={confirmPin} onChange={setConfirmPin} />

            {error && (
              <div className="rounded-lg bg-danger-50 px-3 py-2 text-[11px] text-danger-700 dark:bg-danger-900/30 dark:text-danger-200">
                {error}
              </div>
            )}

            <Button type="submit" disabled={busy || !canSubmit} className="w-full">
              {busy ? 'جارٍ الإنشاء…' : 'إنشاء الحساب والدخول'}
            </Button>

            <p className="text-center text-[10px] leading-relaxed text-ink-400">
              الحساب الجديد يفتح لك الشاشات للعرض والإدخال، لكن صلاحية المدير وسجل التغييرات تبقى للحساب الأساسي وحده.
            </p>
            <Link href="/login" className="block text-center text-[11px] font-semibold text-brand-600">
              عندي حساب — تسجيل الدخول
            </Link>
          </form>
        )}
      </div>
    </div>
  );
}
