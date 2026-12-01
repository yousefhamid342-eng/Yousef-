'use client';

import { useEffect, useRef, useState } from 'react';
import type { ColumnDef } from './types';
import { parseAmount, parseDate } from '@/lib/shared/format';

/**
 * Inline cell editor. Only non-posted header fields are editable; derived
 * financial columns are computed by the database and render in read-only
 * cells. Enter commits + moves down, Tab commits + moves across, Escape
 * cancels, and pasted multi-line values preview before commit.
 */
export function CellEditor({
  column,
  initial,
  onCommit,
  onCancel,
  onNavigate,
}: {
  column: ColumnDef;
  initial: string;
  onCommit: (value: unknown) => void;
  onCancel: () => void;
  onNavigate: (dir: 'up' | 'down' | 'next' | 'prev') => void;
}) {
  const [value, setValue] = useState(initial);
  const [raw, setRaw] = useState(initial);
  const ref = useRef<HTMLInputElement | HTMLSelectElement>(null);

  useEffect(() => {
    ref.current?.focus();
    if (ref.current instanceof HTMLInputElement) ref.current.select();
  }, []);

  const commit = (navigate?: 'up' | 'down' | 'next' | 'prev') => {
    let out: unknown = value;
    if (column.edit === 'money') out = parseAmount(value);
    else if (column.edit === 'date') out = parseDate(value);
    else if (column.edit === 'text') out = value.trim();
    onCommit(out);
    if (navigate) onNavigate(navigate);
  };

  if (column.edit === 'select') {
    return (
      <select
        ref={ref as React.RefObject<HTMLSelectElement>}
        className="cell-input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => commit()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Enter') commit('down');
          if (e.key === 'Tab') {
            e.preventDefault();
            commit(e.shiftKey ? 'prev' : 'next');
          }
        }}
      >
        {column.options?.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    );
  }

  return (
    <>
      <input
        ref={ref as React.RefObject<HTMLInputElement>}
        className="cell-input"
        style={column.edit === 'money' ? { direction: 'ltr', textAlign: 'right', fontVariantNumeric: 'tabular-nums' } : undefined}
        type={column.edit === 'date' ? 'date' : 'text'}
        inputMode={column.edit === 'money' ? 'decimal' : undefined}
        value={value}
        placeholder={column.edit === 'date' ? 'YYYY-MM-DD' : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          setRaw(e.target.value);
        }}
        onBlur={() => commit()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
          else if (e.key === 'Enter') { e.preventDefault(); commit(e.shiftKey ? 'up' : 'down'); }
          else if (e.key === 'Tab') { e.preventDefault(); commit(e.shiftKey ? 'prev' : 'next'); }
        }}
        onPaste={(e) => {
          const text = e.clipboardData.getData('text');
          if (text.includes('\n') || text.includes('\t')) {
            // Multi-cell paste into a single editing cell: take the first value,
            // the grid-level paste handler deals with the full block.
            e.preventDefault();
            const first = text.split(/[\n\t]/)[0] ?? '';
            setValue(first);
          }
        }}
      />
      {column.edit === 'money' && raw !== '' && !Number.isNaN(parseAmount(value)) && (
        <span className="pointer-events-none absolute -top-6 start-0 z-10 rounded bg-ink-900 px-1.5 py-0.5 text-[10px] text-white">
          {parseAmount(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      )}
    </>
  );
}
