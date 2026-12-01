/** Formatting + client-side preview math. Never authoritative: the server
 *  recomputes every number; these helpers only shape output for display. */

export type Currency = 'USD' | 'EGP';

const arabicDigits = false; // keep Western digits: they scan faster in tables

export function num(value: unknown, opts: { decimals?: number; signed?: boolean } = {}): string {
  const n = typeof value === 'number' ? value : Number(value ?? 0);
  if (!Number.isFinite(n)) return '—';
  const decimals = opts.decimals ?? 2;
  const formatted = n.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: true,
  });
  return opts.signed && n > 0 ? `+${formatted}` : formatted;
}

export function money(value: unknown, currency?: Currency | string, opts: { decimals?: number; signed?: boolean } = {}): string {
  const n = typeof value === 'number' ? value : Number(value ?? 0);
  if (!Number.isFinite(n)) return '—';
  const s = num(n, opts);
  return currency ? `${s} ${currency}` : s;
}

/** Compact money for KPI cards: 1.2M / 34.5K. */
export function moneyCompact(value: unknown, currency?: string): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  let out: string;
  if (abs >= 1_000_000) out = (n / 1_000_000).toFixed(2) + 'M';
  else if (abs >= 10_000) out = (n / 1_000).toFixed(1) + 'K';
  else out = num(n);
  return currency ? `${out} ${currency}` : out;
}

export function pct(value: unknown, decimals = 1): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '—';
  return `${n.toFixed(decimals)}%`;
}

export function formatDate(value: unknown): string {
  if (!value) return '—';
  const s = String(value);
  const d = new Date(s.length <= 10 ? s + 'T00:00:00' : s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function formatDateTime(value: unknown): string {
  if (!value) return '—';
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString('en-GB', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

export function today(): string {
  const d = new Date();
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function monthStart(dateStr = today()): string {
  return dateStr.slice(0, 8) + '01';
}

/** Parse any user-typed amount: "1,250.50", "1.250,50", "١٢٣", "12 000". */
export function parseAmount(input: unknown): number {
  if (typeof input === 'number') return input;
  let s = String(input ?? '').trim();
  if (!s) return 0;
  // Arabic-Indic digits
  s = s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  s = s.replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  s = s.replace(/[٬,\s]/g, '');
  // "1.250,50" style → 1250.50
  if (/^\d+\.\d{3},\d+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  s = s.replace(/,/g, '');
  const n = Number(s.replace(/[^\d.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/** Normalise a pasted date: 2026-01-31, 31/01/2026, 1/31/2026, 31-01-2026. */
export function parseDate(input: unknown, fallback = today()): string {
  const s = String(input ?? '').trim();
  if (!s) return fallback;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,4})[\/\-.](\d{1,2})[\/\-.](\d{1,4})$/);
  if (m) {
    const [, a, b, c] = m;
    if (a.length === 4) return `${a}-${b.padStart(2, '0')}-${c.padStart(2, '0')}`;
    const year = c.length === 2 ? `20${c}` : c;
    // Prefer day/month; if first part > 12 it must be a day.
    const dayFirst = Number(a) > 12 || Number(b) <= 12;
    const day = dayFirst ? a : b;
    const month = dayFirst ? b : a;
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  return fallback;
}

/** Visual status for the row (spec §6 colour system). */
export type VisualStatus = 'profit' | 'loss' | 'due' | 'paid' | 'archived' | 'open' | 'over_budget';

export function rowVisualStatus(row: Record<string, any>): VisualStatus {
  if (row.status === 'archived') return 'archived';
  if (Number(row.actual_profit_usd) < 0) return 'loss';
  if (Number(row.remaining_customer_balance_usd) > 0.004) return 'due';
  if (row.is_fully_paid) return 'paid';
  if (row.status === 'closed') return 'paid';
  if (Number(row.actual_profit_usd) > 0) return 'profit';
  return 'open';
}

export const STATUS_META: Record<VisualStatus, { label: string; className: string; dot: string }> = {
  profit: { label: 'رابح', className: 'bg-[color-mix(in_oklab,var(--color-profit)_12%,transparent)] text-[var(--color-profit)]', dot: 'bg-[var(--color-profit)]' },
  loss: { label: 'خاسر', className: 'bg-[color-mix(in_oklab,var(--color-loss)_12%,transparent)] text-[var(--color-loss)]', dot: 'bg-[var(--color-loss)]' },
  due: { label: 'مستحق على العميل', className: 'bg-[color-mix(in_oklab,var(--color-due)_14%,transparent)] text-[var(--color-due)]', dot: 'bg-[var(--color-due)]' },
  paid: { label: 'مسدد بالكامل', className: 'bg-[color-mix(in_oklab,var(--color-paid)_12%,transparent)] text-[var(--color-paid)]', dot: 'bg-[var(--color-paid)]' },
  archived: { label: 'مؤرشف', className: 'bg-[color-mix(in_oklab,var(--color-archived)_14%,transparent)] text-[var(--color-archived)]', dot: 'bg-[var(--color-archived)]' },
  open: { label: 'مفتوح', className: 'bg-ink-100 text-ink-600', dot: 'bg-ink-400' },
  over_budget: { label: 'تجاوز الميزانية', className: 'bg-[color-mix(in_oklab,var(--color-loss)_10%,transparent)] text-[var(--color-loss)]', dot: 'bg-[var(--color-loss)]' },
};

export function toneClass(value: number, tone?: string): string {
  if (!tone || !Number.isFinite(value) || Math.abs(value) < 0.005) return '';
  if (tone === 'profit') return value > 0 ? 'text-[var(--color-profit)]' : 'text-[var(--color-loss)]';
  if (tone === 'loss') return value > 0 ? 'text-[var(--color-loss)]' : '';
  if (tone === 'cost') return 'text-ink-700';
  if (tone === 'collection') return value > 0 ? 'text-[var(--color-due)]' : '';
  return '';
}

export const TX_TYPE_META: Record<string, { label: string; labelEn: string; tone: string; sign: 1 | -1 | 0 }> = {
  income: { label: 'تحصيل من العميل', labelEn: 'Customer receipt', tone: 'text-[var(--color-profit)]', sign: 1 },
  expense: { label: 'مصروف', labelEn: 'Expense', tone: 'text-[var(--color-loss)]', sign: -1 },
  cost: { label: 'تكلفة', labelEn: 'Cost', tone: 'text-[var(--color-loss)]', sign: -1 },
  payment: { label: 'سداد مورد', labelEn: 'Supplier payment', tone: 'text-[var(--color-loss)]', sign: -1 },
  withdrawal: { label: 'سحب شخصي', labelEn: 'Withdrawal', tone: 'text-[var(--color-due)]', sign: -1 },
  return: { label: 'إرجاع سحب', labelEn: 'Withdrawal return', tone: 'text-[var(--color-profit)]', sign: 1 },
  exchange: { label: 'تحويل عملة', labelEn: 'FX transfer', tone: 'text-[var(--color-paid)]', sign: 0 },
  refund: { label: 'استرداد للعميل', labelEn: 'Refund', tone: 'text-[var(--color-due)]', sign: -1 },
  adjustment: { label: 'تسوية', labelEn: 'Adjustment', tone: 'text-ink-500', sign: 0 },
};

export function statusLabel(status: unknown): string {
  return ({ open: 'مفتوح', closed: 'مقفل', archived: 'مؤرشف', draft: 'مسودة' } as Record<string, string>)[String(status)] ?? String(status ?? '');
}

export const WITHDRAWAL_SUBTYPES = [
  { value: 'owner_drawing', label: 'مسحوبات المالك' },
  { value: 'employee_advance', label: 'سلفة موظف' },
  { value: 'operating_expense', label: 'مصروف تشغيلي' },
  { value: 'other', label: 'أخرى' },
];
