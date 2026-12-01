'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { authApi, onAuthRequired, rpc, type ApiClientError } from '@/lib/client/api';
import { pushToast, useLocalStorage } from '@/lib/client/hooks';
import { Button, Icon, Toaster } from '@/components/ui';
import type { SessionUser } from '@/lib/shared/types';

type Boot = {
  settings: Record<string, string>;
  user: { id: string; username: string; display_name: string | null; role: string; must_change_pin: boolean };
  treasuries: any[];
  categories: any[];
  accounts: any[];
  customers: { id: string; name: string }[];
  periods: any[];
  reporting_rate: number;
  latest_rate: number;
  rates: { rate_date: string; egp_per_usd: string }[];
  counts: { files: number; open_files: number; transactions: number };
};

type Ctx = {
  boot: Boot | null;
  user: SessionUser;
  mode: 'simple' | 'advanced';
  setMode: (m: 'simple' | 'advanced') => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  refreshBoot: () => Promise<void>;
  logout: () => Promise<void>;
  localCurrency: string;
  reportingRate: number;
};

const AppCtx = createContext<Ctx | null>(null);
export function useApp() {
  const ctx = useContext(AppCtx);
  if (!ctx) throw new Error('useApp outside provider');
  return ctx;
}

const NAV_SIMPLE = [
  { href: '/', label: 'لوحة التحكم', icon: Icon.dashboard },
  { href: '/files', label: 'الملفات', icon: Icon.grid },
  { href: '/transactions', label: 'الإيرادات والمصروفات', icon: Icon.receipt },
  { href: '/treasury', label: 'الخزينة', icon: Icon.wallet },
  { href: '/withdrawals', label: 'السحوبات الشخصية', icon: Icon.people },
  { href: '/reports', label: 'التقارير', icon: Icon.chart },
];

const NAV_ADVANCED = [
  { href: '/journal', label: 'قيود اليومية', icon: Icon.clipboard },
  { href: '/ledger', label: 'دفتر الأستاذ', icon: Icon.file },
  { href: '/accounts', label: 'شجرة الحسابات', icon: Icon.grid },
  { href: '/trial-balance', label: 'ميزان المراجعة', icon: Icon.chart },
  { href: '/balance-sheet', label: 'الميزانية العمومية', icon: Icon.chart },
  { href: '/periods', label: 'الفترات المحاسبية', icon: Icon.lock },
  { href: '/settings', label: 'إعدادات متقدمة', icon: Icon.settings },
];

export function AppShell({ children, initialUser }: { children: React.ReactNode; initialUser: SessionUser }) {
  const router = useRouter();
  const pathname = usePathname();
  const [boot, setBoot] = useState<Boot | null>(null);
  const [mode, setModeRaw, modeReady] = useLocalStorage<'simple' | 'advanced'>('afa.mode', 'simple');
  const [theme, setTheme] = useLocalStorage<'light' | 'dark'>('afa.theme', 'light');
  const [drawer, setDrawer] = useState(false);

  const refreshBoot = useCallback(async () => {
    try {
      const data = await rpc<Boot>('bootstrap');
      setBoot(data);
      if (data.settings?.ui_mode === 'advanced') setModeRaw('advanced');
    } catch (e) {
      const err = e as ApiClientError;
      if (err.code !== 'AUTH_REQUIRED') pushToast('error', 'تعذر تحميل البيانات', err.message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onAuthRequired(() => router.replace('/login'));
    void refreshBoot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const d = document.documentElement;
    d.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('afa.theme', JSON.stringify(theme));
  }, [theme]);

  useEffect(() => {
    setDrawer(false);
  }, [pathname]);

  const logout = useCallback(async () => {
    await authApi('logout').catch(() => {});
    router.replace('/login');
  }, [router]);

  const ctx = useMemo<Ctx>(() => ({
    boot,
    user: initialUser,
    mode: modeReady ? mode : 'simple',
    setMode: (m) => {
      setModeRaw(m);
      void rpc('update_settings', { ui_mode: m }).then(refreshBoot).catch(() => {});
    },
    theme,
    toggleTheme: () => setTheme(theme === 'dark' ? 'light' : 'dark'),
    refreshBoot,
    logout,
    localCurrency: boot?.settings?.local_currency ?? 'EGP',
    reportingRate: boot?.reporting_rate ?? 50,
  }), [boot, initialUser, mode, modeReady, setModeRaw, theme, setTheme, refreshBoot, logout]);

  const nav = ctx.mode === 'advanced' ? [...NAV_SIMPLE, ...NAV_ADVANCED] : NAV_SIMPLE;
  const active = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href));

  return (
    <AppCtx.Provider value={ctx}>
      <div className="min-h-dvh bg-ink-50 dark:bg-ink-900">
        {/* Sidebar (desktop) */}
        <aside className="no-print fixed inset-y-0 start-0 z-30 hidden w-60 flex-col border-e border-ink-200 bg-white lg:flex dark:border-ink-700 dark:bg-ink-800">
          <Brand />
          <nav className="flex-1 space-y-0.5 overflow-y-auto scroll-thin px-2 py-2">
            {nav.map((item, i) => (
              <React.Fragment key={item.href}>
                {i === NAV_SIMPLE.length && ctx.mode === 'advanced' && (
                  <div className="px-2 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-wide text-ink-400">متقدم</div>
                )}
                <Link href={item.href}
                  className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition ${
                    active(item.href)
                      ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/50 dark:text-brand-100'
                      : 'text-ink-600 hover:bg-ink-100 dark:text-ink-200 dark:hover:bg-ink-700'}`}>
                  <item.icon className="size-4 shrink-0" />
                  {item.label}
                </Link>
              </React.Fragment>
            ))}
          </nav>
          <ModeSwitch mode={ctx.mode} setMode={ctx.setMode} />
          <UserBox user={initialUser} onLogout={ctx.logout} />
        </aside>

        {/* Mobile drawer */}
        {drawer && (
          <div className="no-print fixed inset-0 z-40 lg:hidden" onClick={() => setDrawer(false)}>
            <div className="absolute inset-0 bg-ink-900/40 backdrop-blur-[2px]" />
            <aside onClick={(e) => e.stopPropagation()}
              className="absolute inset-y-0 start-0 flex w-72 flex-col border-e border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-800">
              <Brand onClose={() => setDrawer(false)} />
              <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
                {nav.map((item, i) => (
                  <React.Fragment key={item.href}>
                    {i === NAV_SIMPLE.length && ctx.mode === 'advanced' && (
                      <div className="px-2 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-wide text-ink-400">متقدم</div>
                    )}
                    <Link href={item.href}
                      className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-sm font-medium ${
                        active(item.href) ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/50 dark:text-brand-100'
                          : 'text-ink-600 dark:text-ink-200'}`}>
                      <item.icon className="size-4" />
                      {item.label}
                    </Link>
                  </React.Fragment>
                ))}
              </nav>
              <ModeSwitch mode={ctx.mode} setMode={ctx.setMode} />
              <UserBox user={initialUser} onLogout={ctx.logout} />
            </aside>
          </div>
        )}

        <div className="lg:ps-60">
          <TopBar
            boot={boot}
            onMenu={() => setDrawer(true)}
            theme={theme}
            toggleTheme={ctx.toggleTheme}
            counts={boot?.counts}
            reportingRate={ctx.reportingRate}
            localCurrency={ctx.localCurrency}
          />
          <main className="mx-auto w-full max-w-[1800px] px-3 pb-24 pt-3 sm:px-4 lg:pb-8">{children}</main>
        </div>

        <MobileTabs nav={NAV_SIMPLE} active={active} />
        <Toaster />
      </div>
    </AppCtx.Provider>
  );
}

function Brand({ onClose }: { onClose?: () => void }) {
  return (
    <div className="flex h-14 items-center justify-between gap-2 border-b border-ink-200 px-3 dark:border-ink-700">
      <div className="flex items-center gap-2">
        <div className="grid size-8 place-items-center rounded-lg bg-brand-600 text-sm font-bold text-white shadow-sm">م</div>
        <div className="leading-tight">
          <div className="text-[13px] font-bold text-ink-900 dark:text-white">المحاسبة المتقدمة</div>
          <div className="text-[10px] text-ink-400">Advanced File Accounting</div>
        </div>
      </div>
      {onClose && <Button variant="ghost" size="xs" onClick={onClose}><Icon.close /></Button>}
    </div>
  );
}

function ModeSwitch({ mode, setMode }: { mode: 'simple' | 'advanced'; setMode: (m: 'simple' | 'advanced') => void }) {
  return (
    <div className="border-t border-ink-200 p-2 dark:border-ink-700">
      <div className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-wide text-ink-400">وضع الواجهة</div>
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-ink-100 p-1 dark:bg-ink-900">
        {(['simple', 'advanced'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)}
            className={`rounded-md px-2 py-1.5 text-[12px] font-semibold transition ${
              mode === m ? 'bg-white text-brand-700 shadow-sm dark:bg-ink-700 dark:text-white' : 'text-ink-500 dark:text-ink-300'}`}>
            {m === 'simple' ? 'بسيط' : 'متقدم'}
          </button>
        ))}
      </div>
    </div>
  );
}

function UserBox({ user, onLogout }: { user: SessionUser; onLogout: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 border-t border-ink-200 px-3 py-2.5 dark:border-ink-700">
      <div className="flex min-w-0 items-center gap-2">
        <div className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-100 text-[11px] font-bold text-brand-700 dark:bg-brand-800 dark:text-brand-100">
          {(user.display_name ?? user.username).slice(0, 2).toUpperCase()}
        </div>
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[12px] font-semibold text-ink-800 dark:text-ink-100">{user.display_name ?? user.username}</div>
          <div className="text-[10px] text-ink-400">{user.role === 'admin' ? 'مدير' : user.role === 'accountant' ? 'محاسب' : 'مشاهد'}</div>
        </div>
      </div>
      <Button variant="ghost" size="xs" onClick={onLogout} title="تسجيل الخروج"><Icon.logout /></Button>
    </div>
  );
}

function TopBar({ boot, onMenu, theme, toggleTheme, counts, reportingRate, localCurrency }: {
  boot: Boot | null; onMenu: () => void; theme: 'light' | 'dark'; toggleTheme: () => void;
  counts?: { files: number; open_files: number; transactions: number }; reportingRate: number; localCurrency: string;
}) {
  const router = useRouter();
  return (
    <header className="no-print sticky top-0 z-20 border-b border-ink-200 bg-white/85 backdrop-blur-md dark:border-ink-700 dark:bg-ink-800/85">
      <div className="flex h-14 items-center gap-2 px-3 sm:px-4">
        <Button variant="ghost" size="sm" className="lg:hidden" onClick={onMenu} aria-label="القائمة"><Icon.grid /></Button>
        <div className="hidden items-center gap-3 text-[11px] text-ink-500 sm:flex dark:text-ink-300">
          <span className="inline-flex items-center gap-1"><Icon.file className="size-3.5" /> {counts?.files ?? '—'} ملف</span>
          <span className="inline-flex items-center gap-1"><Icon.bolt className="size-3.5" /> {counts?.open_files ?? '—'} مفتوح</span>
          <span className="inline-flex items-center gap-1"><Icon.receipt className="size-3.5" /> {counts?.transactions ?? '—'} حركة</span>
        </div>
        <div className="mx-auto" />
        <div className="hidden items-center gap-1 rounded-lg bg-ink-100 px-2 py-1 text-[11px] font-medium text-ink-600 sm:flex dark:bg-ink-900 dark:text-ink-200"
          title="سعر الصرف المستخدم في التقارير">
          <Icon.swap className="size-3.5" />
          1 USD = <span className="num font-semibold">{Number(reportingRate).toFixed(2)}</span> {localCurrency}
        </div>
        <Button variant="ghost" size="sm" onClick={toggleTheme} aria-label="المظهر">
          {theme === 'dark' ? <Icon.sun /> : <Icon.moon />}
        </Button>
        <Button variant="primary" size="sm" onClick={() => router.push('/files?new=1')}>
          <Icon.plus /> <span className="hidden sm:inline">ملف جديد</span>
        </Button>
      </div>
    </header>
  );
}

function MobileTabs({ nav, active }: { nav: typeof NAV_SIMPLE; active: (h: string) => boolean }) {
  return (
    <nav className="no-print fixed inset-x-0 bottom-0 z-30 flex border-t border-ink-200 bg-white/95 backdrop-blur lg:hidden dark:border-ink-700 dark:bg-ink-800/95">
      {nav.slice(0, 5).map((item) => (
        <Link key={item.href} href={item.href}
          className={`flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-medium ${
            active(item.href) ? 'text-brand-700 dark:text-brand-200' : 'text-ink-500 dark:text-ink-300'}`}>
          <item.icon className="size-5" />
          {item.label.split(' ')[0]}
        </Link>
      ))}
    </nav>
  );
}
