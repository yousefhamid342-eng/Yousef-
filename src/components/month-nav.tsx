'use client';

import { useMemo } from 'react';
import { Button, Icon, Select } from '@/components/ui';
import { today } from '@/lib/shared/format';

/** Shift a yyyy-mm-dd month start by N months, without timezone drift. */
export function shiftMonth(monthStart: string, delta: number): string {
  const [y, m] = monthStart.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

export function monthLabel(monthStart: string): string {
  const [y, m] = monthStart.split('-');
  return `${m}/${y}`;
}

/**
 * Previous / next / current / pick / all. `value === null` means "all months":
 * the caller then drops the month filter entirely rather than defaulting to one.
 */
export function MonthNav({
  value,
  onChange,
  months,
  allowAll = true,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  months?: { month_start: string; label: string }[];
  allowAll?: boolean;
}) {
  const current = useMemo(() => `${today().slice(0, 7)}-01`, []);
  const options = useMemo(() => {
    const set = new Map<string, string>();
    for (const m of months ?? []) set.set(m.month_start, m.label);
    // Always let the user reach the surrounding months, even when they are empty.
    for (let i = -12; i <= 12; i++) {
      const s = shiftMonth(current, i);
      if (!set.has(s)) set.set(s, monthLabel(s));
    }
    if (value) set.set(value, monthLabel(value));
    return [...set.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [months, current, value]);

  return (
    <div className="flex items-center gap-1">
      <Button size="xs" variant="ghost" aria-label="الشهر السابق"
        onClick={() => onChange(shiftMonth(value ?? current, -1))}>
        <Icon.chevronDown className="size-3.5 rotate-90" />
      </Button>
      <Select
        value={value ?? '__all__'}
        onChange={(e) => onChange(e.target.value === '__all__' ? null : e.target.value)}
        className="input-sm w-28"
        aria-label="الشهر"
      >
        {allowAll && <option value="__all__">كل الفترات</option>}
        {options.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </Select>
      <Button size="xs" variant="ghost" aria-label="الشهر التالي"
        onClick={() => onChange(shiftMonth(value ?? current, 1))}>
        <Icon.chevronDown className="size-3.5 -rotate-90" />
      </Button>
      <Button size="xs" variant="ghost" onClick={() => onChange(current)}>الحالي</Button>
      <Button size="xs" variant="ghost" onClick={() => onChange(null)}>الكل</Button>
    </div>
  );
}
