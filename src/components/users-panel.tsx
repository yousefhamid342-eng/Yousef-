'use client';

import { useMemo, useState } from 'react';
import { rpc } from '@/lib/client/api';
import { pushToast, useRpc } from '@/lib/client/hooks';
import { Badge, Button, ConfirmDialog, Field, Icon, Input, Modal, Select, SkeletonRows, Tip } from '@/components/ui';
import { formatDate } from '@/lib/shared/format';

type Role = 'admin' | 'accountant' | 'viewer';

type UserRow = {
  id: string;
  username: string;
  display_name: string | null;
  role: Role;
  is_active: boolean;
  must_change_pin: boolean;
  is_owner: boolean;
  is_me: boolean;
  is_locked: boolean;
  last_login_at: string | null;
  created_at: string;
};

const ROLE_LABEL: Record<Role, string> = { admin: 'مدير', accountant: 'محاسب', viewer: 'مشاهد' };
const ROLE_HINT: Record<Role, string> = {
  admin: 'كل الصلاحيات، بما فيها إدارة المستخدمين والإعدادات',
  accountant: 'يدير الملفات والحركات والتقارير',
  viewer: 'يستعرض ويطبع فقط، بدون أي تعديل',
};

const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;
const PIN_RE = /^\d{4,8}$/;

/** Mirrors hashPin() on the server; the pepper never leaves the server. */
async function digestPin(pin: string, username: string): Promise<string> {
  const res = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'pin_digest', username, pin }),
    credentials: 'same-origin',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(json.error?.message ?? 'تعذر تجزئة الرقم السري');
  return json.data.digest as string;
}

export function UsersPanel({ meId }: { meId: string }) {
  const users = useRpc<UserRow[]>('users_list', {}, []);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<UserRow | null>(null);
  const [pinTarget, setPinTarget] = useState<UserRow | null>(null);
  const [toggleTarget, setToggleTarget] = useState<UserRow | null>(null);
  const [busy, setBusy] = useState(false);

  const list = useMemo(() => users.data ?? [], [users.data]);
  const activeAdmins = list.filter((u) => u.role === 'admin' && u.is_active).length;

  async function save(payload: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      await rpc('user_update', payload);
      pushToast('success', done);
      await users.refresh?.();
    } catch (e) {
      pushToast('error', 'تعذر الحفظ', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 px-2.5 py-2 dark:border-ink-700">
        <div>
          <h2 className="text-[12px] font-semibold">المستخدمون والصلاحيات</h2>
          <p className="text-[10px] text-ink-400">
            كل مستخدم يدخل برقمه السري. الحساب الرئيسي محمي ولا يمكن تعطيله أو تخفيض صلاحيته.
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
          <Icon.plus /> مستخدم جديد
        </Button>
      </div>

      <div className="overflow-auto scroll-thin">
        <table className="grid-table w-full text-[11px]">
          <thead>
            <tr>
              <th>المستخدم</th>
              <th>الصلاحية</th>
              <th>الحالة</th>
              <th>آخر دخول</th>
              <th className="w-24">إجراءات</th>
            </tr>
          </thead>
          <tbody>
            {users.loading ? (
              <SkeletonRows rows={3} cols={5} />
            ) : list.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-6 text-center text-ink-400">لا يوجد مستخدمون.</td>
              </tr>
            ) : (
              list.map((u) => {
                const lastAdmin = u.role === 'admin' && u.is_active && activeAdmins <= 1;
                const protectedRow = u.is_owner || u.is_me || lastAdmin;
                return (
                  <tr key={u.id} className={u.is_active ? '' : 'opacity-60'}>
                    <td>
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium">{u.display_name ?? u.username}</span>
                        <span className="ltr-force text-ink-400">{u.username}</span>
                        {u.is_owner && <Badge tone="profit">رئيسي</Badge>}
                        {u.is_me && <Badge tone="neutral">أنت</Badge>}
                      </div>
                    </td>
                    <td>
                      <Select
                        className="input-sm w-32"
                        value={u.role}
                        disabled={u.is_owner || busy}
                        onChange={(e) => {
                          const role = e.target.value as Role;
                          if (u.is_owner) return;
                          if (role !== 'admin' && u.role === 'admin' && activeAdmins <= 1) {
                            pushToast('error', 'لا يمكن تخفيض آخر مدير نشط');
                            return;
                          }
                          void save({ id: u.id, role }, `تم تحديث صلاحية ${u.username}`);
                        }}
                      >
                        {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                          <option key={r} value={r}>{ROLE_LABEL[r]}</option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      <div className="flex flex-wrap items-center gap-1">
                        {u.is_active
                          ? <Badge tone="paid">نشط</Badge>
                          : <Badge tone="loss">معطّل</Badge>}
                        {u.is_locked && <Badge tone="due">مقفل مؤقتًا</Badge>}
                        {u.must_change_pin && <Badge tone="neutral">يجب تغيير الرقم</Badge>}
                      </div>
                    </td>
                    <td className="ltr-force text-ink-500">
                      {u.last_login_at ? `${formatDate(u.last_login_at)} ${String(u.last_login_at).slice(11, 16)}` : '—'}
                    </td>
                    <td>
                      <div className="flex items-center gap-0.5">
                        <Tip label="إعادة تعيين الرقم السري">
                          <Button size="xs" variant="ghost" aria-label="إعادة تعيين" onClick={() => setPinTarget(u)}>
                            <Icon.lock className="size-3.5" />
                          </Button>
                        </Tip>
                        {u.is_active ? (
                          <Tip label={protectedRow ? 'حساب محمي من التعطيل' : 'تعطيل الحساب'}>
                            <Button
                              size="xs"
                              variant="ghost"
                              aria-label="تعطيل"
                              disabled={protectedRow}
                              onClick={() => setToggleTarget(u)}
                            >
                              <Icon.close className="size-3.5" />
                            </Button>
                          </Tip>
                        ) : (
                          <Tip label="إعادة تنشيط الحساب">
                            <Button
                              size="xs"
                              variant="ghost"
                              aria-label="تنشيط"
                              onClick={() => void save({ id: u.id, is_active: true }, `تم تنشيط ${u.username}`)}
                            >
                              <Icon.check className="size-3.5" />
                            </Button>
                          </Tip>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <CreateUserModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void users.refresh?.();
        }}
      />

      <ResetPinModal
        user={pinTarget}
        onClose={() => setPinTarget(null)}
        onDone={() => {
          setPinTarget(null);
          void users.refresh?.();
        }}
      />

      <ConfirmDialog
        open={!!toggleTarget}
        onClose={() => setToggleTarget(null)}
        onConfirm={async () => {
          const t = toggleTarget;
          setToggleTarget(null);
          if (t) await save({ id: t.id, is_active: false }, `تم تعطيل ${t.username}`);
        }}
        tone="danger"
        title="تعطيل المستخدم"
        body={`لن يستطيع ${toggleTarget?.username ?? ''} تسجيل الدخول بعد الآن. الحركات والسجلات المرتبطة به تبقى كما هي، ويمكنك إعادة تنشيطه في أي وقت.`}
        confirmLabel="تعطيل"
      />
    </section>
  );
}

/* --------------------------------------------------------------- create -- */

function CreateUserModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<Role>('accountant');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setUsername(''); setDisplayName(''); setRole('accountant');
    setPin(''); setConfirmPin(''); setError(null);
  };

  const submit = async () => {
    const name = username.trim().toLowerCase();
    if (!USERNAME_RE.test(name)) {
      setError('اسم المستخدم 3–32 حرفًا: a-z، 0-9، . _ -');
      return;
    }
    if (!PIN_RE.test(pin)) {
      setError('الرقم السري من 4 إلى 8 أرقام');
      return;
    }
    if (pin !== confirmPin) {
      setError('الرقمان غير متطابقين');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const pin_digest = await digestPin(pin, name);
      await rpc('user_create', {
        username: name,
        pin_digest,
        display_name: displayName.trim() || null,
        role,
        must_change_pin: false,
      });
      pushToast('success', `تم إنشاء المستخدم ${name}`, `الصلاحية: ${ROLE_LABEL[role]}`);
      reset();
      onCreated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => { reset(); onClose(); }}
      title="مستخدم جديد"
      subtitle="يدخل باسم المستخدم والرقم السري الذي تحدد هنا"
      size="sm"
      footer={
        <>
          <Button onClick={() => { reset(); onClose(); }}>إلغاء</Button>
          <Button variant="primary" loading={busy} onClick={submit}>إنشاء</Button>
        </>
      }
    >
      <div className="space-y-2">
        <Field label="اسم المستخدم" hint="حروف إنجليزية صغيرة وأرقام، بدون مسافات">
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="sara"
            autoComplete="off"
            dir="ltr"
            className="ltr-force"
          />
        </Field>
        <Field label="الاسم الظاهر" hint="يظهر في القوائم وسجل التدقيق">
          <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="سارة محمد" />
        </Field>
        <Field label="الصلاحية" hint={ROLE_HINT[role]}>
          <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
              <option key={r} value={r}>{ROLE_LABEL[r]}</option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="الرقم السري" hint="4–8 أرقام">
            <Input numeric type="password" value={pin} onChange={(e) => setPin(e.target.value)} maxLength={8} />
          </Field>
          <Field label="تأكيد الرقم">
            <Input numeric type="password" value={confirmPin} onChange={(e) => setConfirmPin(e.target.value)} maxLength={8} />
          </Field>
        </div>
        {error && <p className="text-[11px] font-medium text-loss">{error}</p>}
        <p className="text-[10px] text-ink-400">
          لا يُخزَّن الرقم السري نفسه في أي مكان — تُخزَّن بصمة مشفّرة فقط.
        </p>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------- reset pin -- */

function ResetPinModal({ user, onClose, onDone }: { user: UserRow | null; onClose: () => void; onDone: () => void }) {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    setPin(''); setConfirmPin(''); setError(null);
    onClose();
  };

  const submit = async () => {
    if (!user) return;
    if (!PIN_RE.test(pin)) return setError('الرقم السري من 4 إلى 8 أرقام');
    if (pin !== confirmPin) return setError('الرقمان غير متطابقين');
    setBusy(true);
    setError(null);
    try {
      const pin_digest = await digestPin(pin, user.username);
      await rpc('user_reset_pin', { id: user.id, pin_digest });
      pushToast('success', `تم تغيير رقم ${user.username}`, 'سيُطلب منه تغييره عند أول دخول');
      setPin(''); setConfirmPin('');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!user}
      onClose={close}
      title={`إعادة تعيين رقم ${user?.username ?? ''}`}
      subtitle="سيُطلب من المستخدم تغيير الرقم عند أول دخول"
      size="sm"
      footer={
        <>
          <Button onClick={close}>إلغاء</Button>
          <Button variant="primary" loading={busy} onClick={submit}>تعيين</Button>
        </>
      }
    >
      <div className="space-y-2">
        {user?.is_locked && (
          <p className="rounded-lg bg-[var(--color-due)]/10 px-2 py-1.5 text-[11px] text-[var(--color-due)]">
            الحساب مقفل مؤقتًا بسبب محاولات خاطئة. التعيين هنا يرفع القفل فورًا.
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field label="الرقم الجديد" hint="4–8 أرقام">
            <Input numeric type="password" value={pin} onChange={(e) => setPin(e.target.value)} maxLength={8} />
          </Field>
          <Field label="تأكيد الرقم">
            <Input numeric type="password" value={confirmPin} onChange={(e) => setConfirmPin(e.target.value)} maxLength={8} />
          </Field>
        </div>
        {error && <p className="text-[11px] font-medium text-loss">{error}</p>}
        <p className="text-[10px] text-ink-400">سيتم تسجيل خروج المستخدم من أي جلسة مفتوحة.</p>
      </div>
    </Modal>
  );
}
