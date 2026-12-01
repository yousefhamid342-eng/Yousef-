'use client';

import React, { useEffect, useRef, useState } from 'react';
import { pushToast, subscribeToasts, type Toast } from '@/lib/client/hooks';

/* ------------------------------------------------------------------ icons -- */
type IconProps = { className?: string };
const S = (p: IconProps, d: string, fill = false) => (
  <svg viewBox="0 0 24 24" className={p.className ?? 'size-4'} aria-hidden="true"
    fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'}
    strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
export const Icon = {
  plus: (p: IconProps) => S(p, 'M12 5v14M5 12h14'),
  search: (p: IconProps) => S(p, 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm9 3-4.35-4.35'),
  filter: (p: IconProps) => S(p, 'M3 5h18l-7 8v6l-4 2v-8L3 5Z'),
  columns: (p: IconProps) => S(p, 'M4 5h16v14H4zM9 5v14M15 5v14'),
  download: (p: IconProps) => S(p, 'M12 3v12m0 0 4-4m-4 4-4-4M4 19h16'),
  upload: (p: IconProps) => S(p, 'M12 21V9m0 0 4 4m-4-4-4 4M4 5h16'),
  print: (p: IconProps) => S(p, 'M6 9V3h12v6M6 18H4v-6h16v6h-2M8 14h8v7H8z'),
  close: (p: IconProps) => S(p, 'M6 6l12 12M18 6 6 18'),
  check: (p: IconProps) => S(p, 'M20 6 9 17l-5-5'),
  warning: (p: IconProps) => S(p, 'M12 3 2 21h20L12 3Zm0 6v6m0 3h.01'),
  arrowLeft: (p: IconProps) => S(p, 'M19 12H5m0 0 6-6m-6 6 6 6'),
  arrowRight: (p: IconProps) => S(p, 'M5 12h14m0 0-6-6m6 6-6 6'),
  arrowUp: (p: IconProps) => S(p, 'M12 19V5m0 0-6 6m6-6 6 6'),
  arrowDown: (p: IconProps) => S(p, 'M12 5v14m0 0 6-6m-6 6-6-6'),
  chevronDown: (p: IconProps) => S(p, 'm6 9 6 6 6-6'),
  chevronUp: (p: IconProps) => S(p, 'm6 15 6-6 6 6'),
  chevronLeft: (p: IconProps) => S(p, 'm15 18-6-6 6-6'),
  chevronRight: (p: IconProps) => S(p, 'm9 18 6-6-6-6'),
  receipt: (p: IconProps) => S(p, 'M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2V3Zm4 5h6M9 12h6'),
  wallet: (p: IconProps) => S(p, 'M3 7h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 0V6a2 2 0 0 1 2-2h11M17 13h.01'),
  cash: (p: IconProps) => S(p, 'M12 8v8m-3-4h6M3 6h18v12H3z'),
  chart: (p: IconProps) => S(p, 'M4 19V5m0 14h16M8 15l3-4 3 2 4-6'),
  dashboard: (p: IconProps) => S(p, 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z'),
  file: (p: IconProps) => S(p, 'M14 3H6v18h12V7l-4-4Zm0 0v4h4'),
  people: (p: IconProps) => S(p, 'M16 19v-1a4 4 0 0 0-8 0v1M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm8 7v-1a3 3 0 0 0-2-2.8'),
  settings: (p: IconProps) => S(p, 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.1l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-1.9-1.1L14.6 3H9.4L9 5.8c-.7.2-1.3.6-1.9 1.1l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.2l-2 1.6 2 3.4 2.4-1c.6.5 1.2.9 1.9 1.1l.4 2.8h5.2l.4-2.8c.7-.2 1.3-.6 1.9-1.1l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.1Z'),
  edit: (p: IconProps) => S(p, 'M4 20h4l10-10-4-4L4 16v4Zm10-14 4 4'),
  trash: (p: IconProps) => S(p, 'M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13'),
  eye: (p: IconProps) => S(p, 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'),
  lock: (p: IconProps) => S(p, 'M6 10V7a6 6 0 0 1 12 0v3M5 10h14v10H5z'),
  refresh: (p: IconProps) => S(p, 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6'),
  grid: (p: IconProps) => S(p, 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z'),
  moon: (p: IconProps) => S(p, 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z'),
  sun: (p: IconProps) => S(p, 'M12 4V2m0 20v-2m8-8h2M2 12h2m13.7-5.7 1.4-1.4M4.9 19.1l1.4-1.4m0-11.4L4.9 4.9m14.2 14.2-1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z'),
  logout: (p: IconProps) => S(p, 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9'),
  swap: (p: IconProps) => S(p, 'M7 4v13m0 0-3-3m3 3 3-3M17 20V7m0 0 3 3m-3-3-3 3'),
  info: (p: IconProps) => S(p, 'M12 16v-4m0-4h.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z'),
  clipboard: (p: IconProps) => S(p, 'M9 3h6v3H9zM7 5H5v16h14V5h-2M9 12h6M9 16h4'),
  bolt: (p: IconProps) => S(p, 'M13 2 4 14h6l-1 8 9-12h-6l1-8Z'),
  save: (p: IconProps) => S(p, 'M5 3h11l3 3v15H5zM8 3v6h8V3M8 21v-7h8v7'),
  undo: (p: IconProps) => S(p, 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3'),
  expand: (p: IconProps) => S(p, 'M4 9V4h5M20 15v5h-5M4 15v5h5M20 9V4h-5'),
};

/* ------------------------------------------------------------------ button -- */
type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  size?: 'xs' | 'sm' | 'md';
  loading?: boolean;
};
export function Button({ variant = 'default', size = 'md', loading, className = '', children, ...rest }: ButtonProps) {
  const v = variant === 'primary' ? 'btn-primary' : variant === 'danger' ? 'btn-danger' : variant === 'ghost' ? 'btn-ghost' : '';
  const s = size === 'xs' ? 'btn-xs' : size === 'sm' ? 'btn-sm' : '';
  return (
    <button {...rest} disabled={rest.disabled || loading} className={`btn ${v} ${s} ${className}`}>
      {loading && <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />}
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ inputs -- */
export function Field({ label, hint, error, children, className = '' }: {
  label?: string; hint?: string; error?: string; children: React.ReactNode; className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      {label && <span className="label">{label}</span>}
      {children}
      {hint && !error && <span className="mt-1 block text-[11px] text-ink-400">{hint}</span>}
      {error && <span className="mt-1 block text-[11px] font-medium text-loss">{error}</span>}
    </label>
  );
}

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { numeric?: boolean }>(
  function Input({ className = '', numeric, ...rest }, ref) {
    return <input ref={ref} {...rest} className={`input ${numeric ? 'num' : ''} ${className}`} />;
  },
);

export function Select({ className = '', children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={`input ${className}`}>
      {children}
    </select>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
      className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition ${checked ? 'border-brand-600 bg-brand-600' : 'border-ink-300 bg-ink-200'}`}>
      <span className={`size-4 rounded-full bg-white shadow-sm transition ${checked ? 'translate-x-[22px]' : 'translate-x-[3px]'}`} />
      {label && <span className="sr-only">{label}</span>}
    </button>
  );
}

/* ------------------------------------------------------------------- modal -- */
export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md' }: {
  open: boolean; onClose: () => void; title: string; subtitle?: string;
  children: React.ReactNode; footer?: React.ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;
  const w = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-5xl' }[size];
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-900/40 p-0 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={onClose}>
      <div
        role="dialog" aria-modal="true" aria-label={title}
        className={`w-full ${w} max-h-[92dvh] overflow-hidden rounded-t-2xl bg-white shadow-pop dark:bg-ink-800 sm:rounded-2xl`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-ink-200 px-4 py-3 dark:border-ink-700">
          <div>
            <h2 className="text-base font-semibold text-ink-900 dark:text-white">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-ink-500 dark:text-ink-300">{subtitle}</p>}
          </div>
          <Button variant="ghost" size="xs" onClick={onClose} aria-label="إغلاق"><Icon.close /></Button>
        </div>
        <div className="max-h-[calc(92dvh-8.5rem)] overflow-y-auto scroll-thin px-4 py-3">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-ink-200 bg-ink-50 px-4 py-2.5 dark:border-ink-700 dark:bg-ink-900">{footer}</div>}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- confirm -- */
export function ConfirmDialog({ open, onClose, onConfirm, title, body, confirmLabel = 'تأكيد', tone = 'default', details }: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: string; body?: string;
  confirmLabel?: string; tone?: 'default' | 'danger'; details?: React.ReactNode;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm"
      footer={<>
        <Button onClick={onClose}>إلغاء</Button>
        <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={onConfirm}>{confirmLabel}</Button>
      </>}>
      {body && <p className="text-sm leading-6 text-ink-600 dark:text-ink-200">{body}</p>}
      {details}
    </Modal>
  );
}

/* ------------------------------------------------------------------ toasts -- */
export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    const unsub = subscribeToasts((t) => {
      setItems((prev) => [...prev.slice(-3), t]);
      setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== t.id)), t.kind === 'error' ? 7000 : 3800);
    });
    return () => void unsub();
  }, []);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:start-4 sm:items-start">
      {items.map((t) => (
        <div key={t.id}
          className={`pointer-events-auto flex w-full max-w-sm items-start gap-2 rounded-xl border px-3 py-2 text-sm shadow-pop ${
            t.kind === 'error' ? 'border-loss/30 bg-white text-loss dark:bg-ink-800'
            : t.kind === 'success' ? 'border-profit/30 bg-white text-ink-800 dark:bg-ink-800 dark:text-ink-100'
            : 'border-ink-200 bg-white text-ink-700 dark:border-ink-600 dark:bg-ink-800 dark:text-ink-100'}`}>
          <span className={`mt-0.5 shrink-0 ${t.kind === 'error' ? 'text-loss' : t.kind === 'success' ? 'text-profit' : 'text-[var(--color-paid)]'}`}>
            {t.kind === 'error' ? <Icon.warning /> : t.kind === 'success' ? <Icon.check /> : <Icon.info />}
          </span>
          <div className="min-w-0">
            <div className="font-semibold">{t.title}</div>
            {t.message && <div className="mt-0.5 break-words text-xs opacity-80">{t.message}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ badges -- */
export function Badge({ children, tone = 'neutral', className = '' }: {
  children: React.ReactNode; tone?: 'neutral' | 'profit' | 'loss' | 'due' | 'paid' | 'archived'; className?: string;
}) {
  const map = {
    neutral: 'bg-ink-100 text-ink-600 dark:bg-ink-700 dark:text-ink-200',
    profit: 'bg-[color-mix(in_oklab,var(--color-profit)_12%,transparent)] text-[var(--color-profit)]',
    loss: 'bg-[color-mix(in_oklab,var(--color-loss)_12%,transparent)] text-[var(--color-loss)]',
    due: 'bg-[color-mix(in_oklab,var(--color-due)_14%,transparent)] text-[var(--color-due)]',
    paid: 'bg-[color-mix(in_oklab,var(--color-paid)_12%,transparent)] text-[var(--color-paid)]',
    archived: 'bg-[color-mix(in_oklab,var(--color-archived)_16%,transparent)] text-[var(--color-archived)]',
  } as const;
  return <span className={`chip ${map[tone]} ${className}`}>{children}</span>;
}

/* ------------------------------------------------------------------ states -- */
export function EmptyState({ icon, title, body, action }: {
  icon?: React.ReactNode; title: string; body?: string; action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <div className="grid size-11 place-items-center rounded-xl bg-ink-100 text-ink-400 dark:bg-ink-700">{icon ?? <Icon.grid className="size-5" />}</div>
      <div className="text-sm font-semibold text-ink-700 dark:text-ink-100">{title}</div>
      {body && <p className="max-w-sm text-xs leading-5 text-ink-500 dark:text-ink-300">{body}</p>}
      {action}
    </div>
  );
}

export function Spinner({ className = '' }: { className?: string }) {
  return <span className={`inline-block size-4 animate-spin rounded-full border-2 border-ink-300 border-t-brand-500 ${className}`} />;
}

export function SkeletonRows({ rows = 8, cols = 8 }: { rows?: number; cols?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, r) => (
        <tr key={r}>
          {Array.from({ length: cols }).map((_, c) => (
            <td key={c}><div className="skeleton h-4" style={{ width: 40 + ((r * 7 + c * 13) % 60) }} /></td>
          ))}
        </tr>
      ))}
    </>
  );
}

/* ----------------------------------------------------------------- tooltip -- */
export function Tip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="group relative inline-flex">
      {children}
      <span className="pointer-events-none absolute bottom-full mb-1 start-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-md bg-ink-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-lg transition group-hover:opacity-100 dark:bg-ink-700 rtl:translate-x-1/2">
        {label}
      </span>
    </span>
  );
}

/* --------------------------------------------------------------- menu ---- */
export function Dropdown({ trigger, children, align = 'end' }: {
  trigger: React.ReactNode; children: React.ReactNode; align?: 'start' | 'end';
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <div onClick={() => setOpen((v) => !v)}>{trigger}</div>
      {open && (
        <div
          onClick={() => setOpen(false)}
          className={`absolute top-full z-40 mt-1 min-w-48 rounded-xl border border-ink-200 bg-white p-1 shadow-pop dark:border-ink-600 dark:bg-ink-800 ${align === 'end' ? 'end-0' : 'start-0'}`}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onClick, children, danger, icon }: {
  onClick?: () => void; children: React.ReactNode; danger?: boolean; icon?: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-start text-[13px] transition hover:bg-ink-100 dark:hover:bg-ink-700 ${danger ? 'text-loss' : 'text-ink-700 dark:text-ink-100'}`}>
      {icon}
      {children}
    </button>
  );
}

/* ------------------------------------------------------------- progress ---- */
export function ProgressBar({ value, tone = 'profit' }: { value: number; tone?: 'profit' | 'loss' | 'due' }) {
  const v = Math.max(0, Math.min(100, value));
  const color = tone === 'loss' ? 'var(--color-loss)' : tone === 'due' ? 'var(--color-due)' : 'var(--color-profit)';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-200 dark:bg-ink-700">
      <div className="h-full rounded-full transition-all" style={{ width: `${v}%`, background: color }} />
    </div>
  );
}
