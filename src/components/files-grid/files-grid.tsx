'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { rpc, ApiClientError, downloadExport } from '@/lib/client/api';
import { pushToast, useDebounced, useLocalStorage, useRpc } from '@/lib/client/hooks';
import {
  COLUMN_MAP, DEFAULT_LAYOUT, FILE_COLUMNS, ESSENTIAL_COLUMNS,
} from '@/lib/shared/columns';
import {
  formatDate, money, num, parseAmount, rowVisualStatus, statusLabel, toneClass,
} from '@/lib/shared/format';
import {
  fileTypeLabel, paymentStatusLabel, paymentStatusTone, scopeLabel,
} from '@/lib/shared/labels';
import type { FileRow, FilesReport } from '@/lib/shared/types';
import { Badge, Button, ConfirmDialog, Dropdown, Icon, Input, MenuItem, Select, SkeletonRows, Tip } from '@/components/ui';
import { CellEditor } from './cell-editor';
import { ColumnsPanel } from './columns-panel';
import { PasteImportModal } from './paste-import';
import { NewFileModal } from './new-file-modal';
import type { GridLayout, EditingCell } from './types';

type ArchiveImpact = {
  treasury_effects: { treasury_id: string; name: string; currency: 'USD' | 'EGP'; effect: number }[];
  revenue_usd: number;
  cost_usd: number;
  profit_usd: number;
  payables_usd: number;
  remaining_customer_usd: number;
  transaction_count: number;
};

type Filters = {
  search: string;
  status: string;
  flag: string;
  date_from: string;
  date_to: string;
  customer_id: string;
  month: string;
  nationality: string;
  scope: string;
  file_type: string;
};

const EMPTY_FILTERS: Filters = {
  search: '', status: '', flag: '', date_from: '', date_to: '', customer_id: '',
  month: '', nationality: '', scope: '', file_type: '',
};

const FLAGS = [
  { value: '', label: 'كل الملفات' },
  { value: 'profitable', label: 'رابحة' },
  { value: 'loss', label: 'خاسرة' },
  { value: 'over_budget', label: 'تجاوزت الميزانية' },
  { value: 'outstanding', label: 'رصيد مستحق على العميل' },
  { value: 'overpaid', label: 'زيادة سداد' },
  { value: 'fully_paid', label: 'مسددة بالكامل' },
  { value: 'unpaid_costs', label: 'تكاليف غير مسددة' },
  { value: 'unpaid', label: 'لم يدفع' },
  { value: 'late', label: 'متأخرة' },
  { value: 'open', label: 'مفتوحة' },
  { value: 'closed', label: 'مقفلة' },
];

export function FilesGrid({
  customers,
  initialNew,
  compact = false,
}: {
  customers: { id: string; name: string }[];
  initialNew?: boolean;
  compact?: boolean;
}) {
  const router = useRouter();
  const [layout, setLayout] = useLocalStorage<GridLayout>('afa.grid.files', DEFAULT_LAYOUT);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(!!initialNew);
  const [report, setReport] = useState<FilesReport | null>(null);
  const [rows, setRows] = useState<FileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState<EditingCell>(null);
  const [savingCells, setSavingCells] = useState<Set<string>>(new Set());
  const [savedCells, setSavedCells] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'close' | 'archive' | 'delete' | 'reopen'; row: FileRow } | null>(null);
  // Archiving removes a file from the books, so the dialog shows exactly which
  // boxes move and by how much before the owner commits to it.
  const [archiveImpact, setArchiveImpact] = useState<ArchiveImpact | null>(null);
  const [impactBusy, setImpactBusy] = useState(false);
  // Result of the pre-flight check for a delete, so the dialog can explain a
  // refusal instead of failing after the user has already confirmed.
  const [deleteGuard, setDeleteGuard] = useState<{ canDelete: boolean; reason: string | null } | null>(null);
  const debouncedSearch = useDebounced(filters.search);
  const fileMonths = useRpc<{ month_start: string; label: string; files_count: number }[]>('file_months', {}, []);
  const nationalities = useRpc<{ code: string; name_ar: string }[]>('nationalities_list', {}, []);

  const activeFilters = useMemo(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch],
  );

  const load = useCallback(
    async (quiet = false) => {
      if (quiet) setRefreshing(true);
      else setLoading(true);
      try {
        const res = await rpc<FilesReport>('files_report', activeFilters);
        setReport(res);
        setRows(res.rows);
      } catch (e) {
        if ((e as ApiClientError).code !== 'AUTH_REQUIRED') pushToast('error', 'تعذر تحميل الملفات', (e as Error).message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeFilters],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (initialNew) setNewOpen(true);
  }, [initialNew]);

  // visible columns in order
  const visibleColumns = useMemo(() => {
    const order = layout.order?.length ? layout.order : ESSENTIAL_COLUMNS;
    return order
      .filter((k) => !layout.hidden?.includes(k))
      .map((k) => COLUMN_MAP[k])
      .filter(Boolean);
  }, [layout]);

  const sortedRows = useMemo(() => {
    if (!sort) return rows;
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av ?? '').localeCompare(String(bv ?? ''), 'ar') * dir;
    });
  }, [rows, sort]);

  /* --------------------------------------------------- inline cell saving -- */
  const saveCell = useCallback(
    async (row: FileRow, key: string, value: unknown) => {
      const cellKey = `${row.id}:${key}`;
      // optimistic UI
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, [key]: value } : r)));
      setSavingCells((prev) => new Set(prev).add(cellKey));
      setDirty((prev) => new Set(prev).add(key));
      try {
        const updated = await rpc<FileRow>('update_file', {
          id: row.id,
          [key]: value,
          row_version: row.row_version,
        });
        setRows((prev) => prev.map((r) => (r.id === row.id ? updated : r)));
        setSavedCells((prev) => new Set(prev).add(cellKey));
        setTimeout(() => setSavedCells((prev) => {
          const n = new Set(prev);
          n.delete(cellKey);
          return n;
        }), 1600);
        // totals come from the server; refresh quietly
        const res = await rpc<FilesReport>('files_report', activeFilters);
        setReport(res);
        setDirty(new Set());
      } catch (e) {
        const err = e as ApiClientError;
        pushToast('error', 'لم يتم الحفظ', err.message);
        setRows((prev) => prev.map((r) => (r.id === row.id ? row : r)));
        if (err.code === 'CONFLICT') void load(true);
      } finally {
        setSavingCells((prev) => {
          const n = new Set(prev);
          n.delete(cellKey);
          return n;
        });
      }
    },
    [activeFilters, load],
  );

  /* ------------------------------------------------------- keyboard nav -- */
  const gridRef = useRef<HTMLDivElement>(null);

  const editablesAt = useCallback(
    (rowIndex: number) =>
      visibleColumns.filter((c) => c.editable && c.edit).map((c) => c.key),
    [visibleColumns],
  );

  const move = useCallback(
    (rowIndex: number, key: string, dir: 'up' | 'down' | 'next' | 'prev') => {
      const keys = editablesAt(rowIndex);
      const i = keys.indexOf(key);
      if (dir === 'up' || dir === 'down') {
        const nextRow = sortedRows[rowIndex + (dir === 'down' ? 1 : -1)];
        if (!nextRow) { setEditing(null); return; }
        setEditing({ rowId: nextRow.id, key });
        return;
      }
      const nextKey = keys[i + (dir === 'next' ? 1 : -1)];
      if (!nextKey) { setEditing(null); return; }
      setEditing({ rowId: sortedRows[rowIndex].id, key: nextKey });
    },
    [editablesAt, sortedRows],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (editing) return;
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') return;
      const cellEl = (target.closest('[data-cell]') as HTMLElement) ?? null;
      if (!cellEl) return;
      const rowIndex = Number(cellEl.dataset.row);
      const key = cellEl.dataset.col!;
      const col = COLUMN_MAP[key];
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const next = rowIndex + (e.key === 'ArrowDown' ? 1 : -1);
        const cell = gridRef.current?.querySelector<HTMLElement>(`[data-cell][data-row="${next}"][data-col="${key}"]`);
        cell?.focus();
        return;
      }
      if (e.key === 'Enter' || e.key === 'F2') {
        if (!col?.editable) return;
        e.preventDefault();
        setEditing({ rowId: cellEl.dataset.rowid!, key });
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') return;
      if (e.key === 'Tab') {
        e.preventDefault();
        const cols = visibleColumns.map((c) => c.key);
        const i = cols.indexOf(key);
        const nextKey = cols[i + (e.shiftKey ? -1 : 1)];
        const nextRow = nextKey === undefined ? rowIndex + (e.shiftKey ? -1 : 1) : rowIndex;
        const realKey = nextKey ?? cols[e.shiftKey ? cols.length - 1 : 0];
        const cell = gridRef.current?.querySelector<HTMLElement>(`[data-cell][data-row="${nextRow}"][data-col="${realKey}"]`);
        cell?.focus();
        return;
      }
      // typing starts editing
      if (e.key.length === 1 && col?.editable && !e.ctrlKey && !e.metaKey) {
        setEditing({ rowId: cellEl.dataset.rowid!, key });
      }
    },
    [editing, visibleColumns],
  );

  /* ----------------------------------------------------------- totals row -- */
  const totals = report?.totals;
  const quickStats = useMemo(() => {
    const t = totals ?? {};
    return {
      count: Number(t.count ?? 0),
      selling: Number(t.selling_price_usd ?? 0),
      actualCost: Number(t.actual_cost_usd ?? 0),
      profit: Number(t.actual_profit_usd ?? 0),
      due: Number(t.remaining_customer_balance_usd ?? 0),
      payable: Number(t.remaining_unpaid_costs_usd ?? 0),
    };
  }, [totals]);

  function exportAs(format: 'csv' | 'xlsx' | 'pdf' | 'json') {
    const params: Record<string, string> = { kind: 'files', format };
    Object.entries(activeFilters).forEach(([k, v]) => { if (v) params[k] = String(v); });
    downloadExport(params);
  }

  const askDelete = async (row: FileRow) => {
    setDeleteGuard(null);
    setConfirm({ kind: 'delete', row });
    try {
      const guard = await rpc<{ can_delete: boolean; reason: string | null }>('file_delete_guard', { id: row.id });
      setDeleteGuard({ canDelete: guard.can_delete, reason: guard.reason });
    } catch {
      setDeleteGuard({ canDelete: true, reason: null });
    }
  };

  const askArchive = async (row: FileRow) => {
    setConfirm({ kind: 'archive', row });
    setArchiveImpact(null);
    setImpactBusy(true);
    try {
      const impact = await rpc<ArchiveImpact>('archive_preview', { id: row.id });
      setArchiveImpact(impact);
    } catch {
      setArchiveImpact(null);
    } finally {
      setImpactBusy(false);
    }
  };

  const doConfirm = async () => {
    if (!confirm) return;
    const { kind, row } = confirm;
    setConfirm(null);
    try {
      if (kind === 'delete') {
        await rpc('delete_file', { id: row.id });
        pushToast('success', 'تم حذف الملف');
      } else {
        await rpc(`${kind}_file`, { id: row.id });
        pushToast('success', kind === 'close' ? 'تم إقفال الملف' : kind === 'reopen' ? 'تم إعادة فتح الملف' : 'تم أرشفة الملف');
      }
      void load(true);
    } catch (e) {
      pushToast('error', 'تعذر تنفيذ العملية', (e as Error).message);
    }
  };

  return (
    <div className="space-y-2">
      {/* toolbar */}
      <div className="no-print flex flex-wrap items-center gap-1.5">
        {!compact && (
          <Button variant="primary" size="sm" onClick={() => setNewOpen(true)}>
            <Icon.plus /> ملف جديد
          </Button>
        )}
        <div className="relative">
          <Icon.search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" />
          <Input
            value={filters.search}
            onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
            placeholder="ابحث برقم/اسم الملف أو العميل…"
            className="input-sm w-56 ps-7"
          />
        </div>
        <Select
          value={filters.flag}
          onChange={(e) => setFilters((f) => ({ ...f, flag: e.target.value }))}
          className="input-sm w-40"
          aria-label="تصفية"
        >
          {FLAGS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </Select>
        <Button size="sm" variant={showFilters ? 'primary' : 'default'} onClick={() => setShowFilters((v) => !v)}>
          <Icon.filter /> فلاتر
          {Object.entries(filters).filter(([k, v]) => v && k !== 'search' && k !== 'flag').length > 0 && (
            <span className="grid size-4 place-items-center rounded-full bg-white/25 text-[9px]">
              {Object.entries(filters).filter(([k, v]) => v && k !== 'search' && k !== 'flag').length}
            </span>
          )}
        </Button>
        <Button size="sm" onClick={() => setColumnsOpen(true)}>
          <Icon.columns /> الأعمدة
        </Button>
        <Button size="sm" onClick={() => setPasteOpen(true)}>
          <Icon.upload /> لصق من إكسل
        </Button>
        <div className="mx-auto" />
        <span className="hidden text-[11px] text-ink-400 md:inline">
          {refreshing ? 'جارٍ التحديث…' : loading ? 'جارٍ التحميل…' : `${sortedRows.length} ملف`}
        </span>
        <Button size="sm" variant="ghost" onClick={() => load(true)} aria-label="تحديث"><Icon.refresh /></Button>
        <Dropdown trigger={<Button size="sm"><Icon.download /> تصدير <Icon.chevronDown className="size-3" /></Button>}>
          <MenuItem onClick={() => exportAs('xlsx')} icon={<Icon.grid className="size-3.5" />}>Excel</MenuItem>
          <MenuItem onClick={() => exportAs('csv')} icon={<Icon.file className="size-3.5" />}>CSV</MenuItem>
          <MenuItem onClick={() => exportAs('json')} icon={<Icon.clipboard className="size-3.5" />}>JSON</MenuItem>
          <MenuItem onClick={() => exportAs('pdf')} icon={<Icon.print className="size-3.5" />}>PDF (طباعة)</MenuItem>
        </Dropdown>
      </div>

      {showFilters && (
        <div className="no-print grid grid-cols-2 gap-2 rounded-xl border border-ink-200 bg-white p-2.5 sm:grid-cols-4 lg:grid-cols-6 dark:border-ink-700 dark:bg-ink-800">
          <label className="text-[11px] text-ink-500">من تاريخ
            <Input type="date" value={filters.date_from} className="input-sm mt-0.5"
              onChange={(e) => setFilters((f) => ({ ...f, date_from: e.target.value }))} />
          </label>
          <label className="text-[11px] text-ink-500">إلى تاريخ
            <Input type="date" value={filters.date_to} className="input-sm mt-0.5"
              onChange={(e) => setFilters((f) => ({ ...f, date_to: e.target.value }))} />
          </label>
          <label className="text-[11px] text-ink-500">الشهر
            <Select value={filters.month} className="input-sm mt-0.5"
              onChange={(e) => setFilters((f) => ({ ...f, month: e.target.value }))}>
              <option value="">كل الشهور</option>
              {(fileMonths.data ?? []).map((m) => (
                <option key={m.month_start} value={m.month_start}>{m.label} ({m.files_count})</option>
              ))}
            </Select>
          </label>
          <label className="text-[11px] text-ink-500">الجنسية
            <Select value={filters.nationality} className="input-sm mt-0.5"
              onChange={(e) => setFilters((f) => ({ ...f, nationality: e.target.value }))}>
              <option value="">الكل</option>
              {(nationalities.data ?? []).map((n) => <option key={n.code} value={n.code}>{n.name_ar}</option>)}
            </Select>
          </label>
          <label className="text-[11px] text-ink-500">الدولة
            <Select value={filters.scope} className="input-sm mt-0.5"
              onChange={(e) => setFilters((f) => ({ ...f, scope: e.target.value }))}>
              <option value="">الكل</option>
              <option value="EG">مصر</option>
              <option value="JO">الأردن</option>
              <option value="BOTH">مشترك</option>
            </Select>
          </label>
          <label className="text-[11px] text-ink-500">النوع
            <Select value={filters.file_type} className="input-sm mt-0.5"
              onChange={(e) => setFilters((f) => ({ ...f, file_type: e.target.value }))}>
              <option value="">الكل</option>
              <option value="regular">عادي</option>
              <option value="visa_only">فيزا فقط</option>
            </Select>
          </label>
          <label className="text-[11px] text-ink-500">الحالة
            <Select value={filters.status} className="input-sm mt-0.5"
              onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}>
              <option value="">الكل</option>
              <option value="open">مفتوح</option>
              <option value="completed">مكتمل</option>
              <option value="closed">مقفل</option>
              <option value="archived">مؤرشف</option>
            </Select>
          </label>
          <label className="text-[11px] text-ink-500">العميل
            <Select value={filters.customer_id} className="input-sm mt-0.5"
              onChange={(e) => setFilters((f) => ({ ...f, customer_id: e.target.value }))}>
              <option value="">الكل</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </label>
          <div className="col-span-2 flex items-end lg:col-span-1">
            <Button size="sm" variant="ghost" onClick={() => setFilters(EMPTY_FILTERS)}>
              <Icon.close /> مسح الفلاتر
            </Button>
          </div>
        </div>
      )}

      {/* quick stats strip */}
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
        <MiniStat label="عدد الملفات" value={num(quickStats.count, { decimals: 0 })} />
        <MiniStat label="إجمالي البيع (USD)" value={money(quickStats.selling)} tone="neutral" />
        <MiniStat label="التكلفة الفعلية (USD)" value={money(quickStats.actualCost)} tone="loss" />
        <MiniStat label="الربح الفعلي (USD)" value={money(quickStats.profit)} tone={quickStats.profit >= 0 ? 'profit' : 'loss'} />
        <MiniStat label="مستحق على العملاء" value={money(quickStats.due)} tone="due" />
        <MiniStat label="تكاليف غير مسددة" value={money(quickStats.payable)} tone="due" />
      </div>

      {/* grid */}
      <div className="card overflow-hidden" ref={gridRef} onKeyDown={onKeyDown}>
        <div className="max-h-[calc(100dvh-18rem)] overflow-auto scroll-thin">
          <table className="grid-table w-full text-[12.5px]">
            <thead>
              <tr>
                {visibleColumns.map((col, idx) => (
                  <th
                    key={col.key}
                    style={{ width: layout.widths?.[col.key] ?? col.width, minWidth: layout.widths?.[col.key] ?? col.width }}
                    className={`${col.sticky ? 'sticky-col-start' : ''} select-none`}
                    title={`${col.label} / ${col.labelEn}`}
                  >
                    <button
                      className="inline-flex items-center gap-1 hover:text-brand-700 dark:hover:text-brand-200"
                      onClick={() => setSort((s) => (s?.key === col.key ? { key: col.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: col.key, dir: 'asc' }))}
                    >
                      <span className="truncate">{col.label}</span>
                      {sort?.key === col.key && (sort.dir === 'asc' ? <Icon.arrowUp className="size-3" /> : <Icon.arrowDown className="size-3" />)}
                    </button>
                  </th>
                ))}
                <th className="sticky-col-end w-px bg-ink-100 text-center dark:bg-ink-700">إجراءات</th>
              </tr>
            </thead>
            <tbody>
              {loading && rows.length === 0 ? (
                <SkeletonRows rows={10} cols={visibleColumns.length + 1} />
              ) : sortedRows.length === 0 ? (
                <tr>
                  <td colSpan={visibleColumns.length + 1} className="py-10 text-center">
                    <div className="flex flex-col items-center gap-2 text-ink-500">
                      <Icon.file className="size-8 text-ink-300" />
                      <p className="text-sm font-medium">لا توجد ملفات مطابقة</p>
                      <p className="text-[11px]">ابدأ بإضافة ملف جديد أو الصق صفوفًا من إكسل.</p>
                      <div className="mt-1 flex gap-2">
                        <Button size="sm" variant="primary" onClick={() => setNewOpen(true)}><Icon.plus /> ملف جديد</Button>
                        <Button size="sm" onClick={() => setPasteOpen(true)}><Icon.clipboard /> لصق من إكسل</Button>
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                sortedRows.map((row, rowIndex) => {
                  const visual = rowVisualStatus(row);
                  return (
                    <tr key={row.id} className={row.status === 'archived' ? 'opacity-70' : ''}>
                      {visibleColumns.map((col) => {
                        const isEditing = editing?.rowId === row.id && editing.key === col.key;
                        const cellKey = `${row.id}:${col.key}`;
                        const saving = savingCells.has(cellKey);
                        const saved = savedCells.has(cellKey);
                        const value = row[col.key];
                        return (
                          <td
                            key={col.key}
                            data-cell
                            data-row={rowIndex}
                            data-col={col.key}
                            data-rowid={row.id}
                            tabIndex={0}
                            onDoubleClick={() => col.editable && setEditing({ rowId: row.id, key: col.key })}
                            className={`${col.sticky ? 'sticky-col-start bg-white dark:bg-ink-800' : ''} ${isEditing ? 'cell-edit' : ''} relative outline-none focus:bg-brand-50 dark:focus:bg-brand-900/40`}
                            style={{
                              maxWidth: layout.widths?.[col.key] ?? col.width,
                            }}
                          >
                            {isEditing ? (
                              <div className="relative">
                                <CellEditor
                                  column={col}
                                  initial={formatEditable(row, col.key)}
                                  onCommit={(v) => {
                                    setEditing(null);
                                    if (String(v) !== formatEditable(row, col.key)) void saveCell(row, col.key, v);
                                  }}
                                  onCancel={() => setEditing(null)}
                                  onNavigate={(dir) => {
                                    const keys = visibleColumns.filter((c) => c.editable).map((c) => c.key);
                                    const i = keys.indexOf(col.key);
                                    if (dir === 'down' || dir === 'up') {
                                      const nextRow = sortedRows[rowIndex + (dir === 'down' ? 1 : -1)];
                                      if (nextRow) setEditing({ rowId: nextRow.id, key: col.key });
                                      else setEditing(null);
                                    } else {
                                      const nextKey = keys[i + (dir === 'next' ? 1 : -1)];
                                      setEditing(nextKey ? { rowId: row.id, key: nextKey } : null);
                                    }
                                  }}
                                />
                              </div>
                            ) : (
                              <CellValue row={row} col={col.key} visual={visual} />
                            )}
                            {saving && <span className="absolute end-1 top-1"><span className="block size-2 animate-pulse rounded-full bg-brand-400" /></span>}
                            {saved && <span className="absolute end-1 top-1 text-profit"><Icon.check className="size-3" /></span>}
                          </td>
                        );
                      })}
                      <td className="sticky-col-end bg-white px-1 dark:bg-ink-800">
                        <RowActions
                          row={row}
                          onOpen={() => router.push(`/files/${row.id}`)}
                          onAddIncome={() => router.push(`/files/${row.id}?add=income`)}
                          onAddExpense={() => router.push(`/files/${row.id}?add=expense`)}
                          onAddCost={() => router.push(`/files/${row.id}?add=cost`)}
                          onEdit={() => router.push(`/files/${row.id}?edit=1`)}
                          onPrint={() => window.open(`/api/export?kind=file&format=pdf&id=${row.id}`, '_blank')}
                          onClose={() => setConfirm({ kind: 'close', row })}
                          onReopen={() => setConfirm({ kind: 'reopen', row })}
                          onArchive={() => askArchive(row)}
                          onDelete={() => void askDelete(row)}
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {sortedRows.length > 0 && totals && (
              <tfoot className="sticky bottom-0">
                <tr>
                  {visibleColumns.map((col, idx) => (
                    <td
                      key={col.key}
                      className={`bg-ink-100 font-semibold text-ink-800 dark:bg-ink-700 dark:text-white ${col.sticky ? 'sticky-col-start' : ''}`}
                    >
                      {idx === 0 ? `الإجمالي (${quickStats.count})` : col.noTotal || !(col.key in (totals as object)) ? '' : formatTotal(col.key, totals as Record<string, number>)}
                    </td>
                  ))}
                  <td className="sticky-col-end bg-ink-100 dark:bg-ink-700" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[10px] text-ink-400">
        <kbd className="rounded border border-ink-300 px-1">Enter</kbd> تعديل
        <kbd className="rounded border border-ink-300 px-1">Tab</kbd> الخلية التالية
        <kbd className="rounded border border-ink-300 px-1">Esc</kbd> إلغاء
        <span>•</span>
        {dirty.size > 0 ? <span className="text-[var(--color-due)]">يوجد تغييرات قيد الحفظ…</span> : <span>الحفظ التلقائي مُفعّل</span>}
        <span className="ms-auto">آخر تحديث: {new Date().toLocaleTimeString('en-GB')}</span>
      </div>

      <ColumnsPanel open={columnsOpen} onClose={() => setColumnsOpen(false)} layout={layout} onChange={setLayout} />
      <PasteImportModal
        open={pasteOpen}
        onClose={() => setPasteOpen(false)}
        onDone={(n) => { pushToast('success', `تم إنشاء ${n} ملف`); void load(true); }}
      />
      <NewFileModal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        customers={customers}
        onCreated={(row) => {
          pushToast('success', `تم إنشاء الملف ${row.file_number}`, row.file_name);
          setNewOpen(false);
          void load(true);
        }}
      />
      <ConfirmDialog
        open={!!confirm && confirm.kind !== 'delete'}
        onClose={() => { setConfirm(null); setArchiveImpact(null); }}
        onConfirm={doConfirm}
        title={confirm?.kind === 'close' ? 'إقفال الملف' : confirm?.kind === 'reopen' ? 'إعادة فتح الملف' : 'أرشفة الملف'}
        body={
          confirm?.kind === 'close'
            ? `سيتم إقفال الملف ${confirm.row.file_number}. يظل بالإمكان استعراض تقاريره وكشفه، ويمكن إعادة فتحه لاحقًا.`
            : confirm?.kind === 'reopen'
              ? `سيتم إعادة فتح الملف ${confirm?.row.file_number} للسماح بإضافة حركات جديدة.`
              : `سيُستبعد الملف ${confirm?.row.file_number} بالكامل من كل الحسابات النشطة — الإيرادات والتكاليف والأرباح والأرصدة والتقارير — ويُحتفظ به بكامل بياناته داخل الأرشيف. يمكنك استعادته في أي وقت ويعود تأثيره كما كان دون تكرار.`
        }
        confirmLabel={confirm?.kind === 'close' ? 'إقفال' : confirm?.kind === 'reopen' ? 'إعادة فتح' : 'أرشفة'}
        details={
          confirm?.kind !== 'archive' ? undefined
            : impactBusy ? (
              <p className="pt-2 text-[11px] text-ink-400">جارٍ حساب التأثير المالي…</p>
            ) : archiveImpact ? (
              <div className="mt-3 space-y-2 rounded-lg border border-ink-200 p-3 text-[11px] dark:border-ink-700">
                <p className="font-semibold text-ink-700 dark:text-ink-100">التأثير المالي للأرشفة</p>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-ink-600 dark:text-ink-200">
                  <span>الإيرادات المستلمة</span>
                  <span className="text-end font-mono" dir="ltr">{money(archiveImpact.revenue_usd, 'USD')}</span>
                  <span>التكاليف الفعلية</span>
                  <span className="text-end font-mono" dir="ltr">{money(archiveImpact.cost_usd, 'USD')}</span>
                  <span>صافي الربح</span>
                  <span className="text-end font-mono" dir="ltr">{money(archiveImpact.profit_usd, 'USD')}</span>
                  {Number(archiveImpact.payables_usd) > 0 && (<>
                    <span>مستحقات غير مسددة</span>
                    <span className="text-end font-mono" dir="ltr">{money(archiveImpact.payables_usd, 'USD')}</span>
                  </>)}
                  {Number(archiveImpact.remaining_customer_usd) > 0 && (<>
                    <span>متبقي على العميل</span>
                    <span className="text-end font-mono" dir="ltr">{money(archiveImpact.remaining_customer_usd, 'USD')}</span>
                  </>)}
                </div>
                {archiveImpact.treasury_effects.length > 0 && (<>
                  <p className="pt-1 font-semibold text-ink-700 dark:text-ink-100">الخزائن التي ستتأثر</p>
                  <ul className="space-y-1">
                    {archiveImpact.treasury_effects.map((e) => (
                      <li key={e.treasury_id} className="flex justify-between gap-2">
                        <span className="text-ink-600 dark:text-ink-200">{e.name}</span>
                        <span className={`font-mono ${Number(e.effect) < 0 ? 'text-rose-600' : 'text-emerald-600'}`} dir="ltr">
                          {Number(e.effect) < 0 ? '' : '+'}{money(e.effect, e.currency)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>)}
                <p className="pt-1 text-ink-400">
                  {archiveImpact.transaction_count} حركة ستُستبعد من الحسابات. الملف نفسه يبقى في الأرشيف ويمكن استعادته.
                </p>
              </div>
            ) : undefined
        }
      />
      <ConfirmDialog
        open={!!confirm && confirm.kind === 'delete'}
        onClose={() => { setConfirm(null); setDeleteGuard(null); }}
        onConfirm={deleteGuard?.canDelete === false ? () => { setConfirm(null); setDeleteGuard(null); } : doConfirm}
        tone={deleteGuard?.canDelete === false ? 'default' : 'danger'}
        title={deleteGuard?.canDelete === false ? 'لا يمكن حذف هذا الملف' : 'حذف الملف'}
        body={
          deleteGuard?.canDelete === false
            ? `${deleteGuard.reason ?? ''} الملف يبقى متاحًا للعرض، ويمكنك أرشفته بدل الحذف.`
            : `سيتم حذف الملف ${confirm?.row.file_number} نهائيًا. الحذف متاح للملفات التي ليس لها حركات مالية مسجلة — وإلا استخدم الأرشفة.`
        }
        confirmLabel={deleteGuard?.canDelete === false ? 'فهمت' : 'حذف نهائي'}
      />
    </div>
  );
}

/* -------------------------------------------------------------- helpers -- */
function formatEditable(row: FileRow, key: string): string {
  const v = row[key];
  if (v === null || v === undefined) return '';
  if (['selling_price', 'visa_unit_price', 'visa_unit_cost', 'persons'].includes(key)) return String(v);
  if (['file_date', 'arrival_date'].includes(key)) return String(v).slice(0, 10);
  if (key === 'file_type') return String(v); // 'regular' | 'visa_only'
  return String(v);
}

function formatTotal(key: string, totals: Record<string, number>): string {
  const col = COLUMN_MAP[key];
  if (!col) return '';
  const v = Number(totals[key] ?? 0);
  if (col.type === 'int') return num(v, { decimals: 0 });
  return money(v);
}

function formatVal(row: FileRow, col: string): string {
  const column = COLUMN_MAP[col];
  const v = row[col];
  if (column?.type === 'date') return formatDate(v);
  if (column?.type === 'money') return money(v);
  if (column?.type === 'int') return num(v, { decimals: 0 });
  if (column?.type === 'number') return num(v, { decimals: 4 });
  if (column?.type === 'status') return statusLabel(v);
  return String(v ?? '');
}

function CellValue({ row, col, visual }: { row: FileRow; col: string; visual: string }) {
  const column = COLUMN_MAP[col];
  if (!column) return null;
  const value = row[col];
  if (col === 'status') {
    const labels: Record<string, { l: string; tone: any }> = {
      open: { l: 'مفتوح', tone: 'paid' },
      completed: { l: 'مكتمل', tone: 'profit' },
      closed: { l: 'مقفل', tone: 'neutral' },
      archived: { l: 'مؤرشف', tone: 'archived' },
      draft: { l: 'مسودة', tone: 'neutral' },
    };
    const meta = labels[String(value)] ?? labels.open;
    return <Badge tone={visual === 'loss' ? 'loss' : meta.tone}>{meta.l}</Badge>;
  }
  if (col === 'payment_status') {
    return <Badge tone={paymentStatusTone(String(value)) as any}>{paymentStatusLabel(String(value))}</Badge>;
  }
  if (col === 'scope') {
    return <Badge tone={value === 'BOTH' ? 'profit' : value === 'JO' ? 'due' : 'neutral'}>{scopeLabel(String(value))}</Badge>;
  }
  if (col === 'file_type') {
    return <span className="text-ink-600 dark:text-ink-300">{fileTypeLabel(String(value))}</span>;
  }
  if (col === 'file_number') {
    return <Link href={`/files/${row.id}`} className="font-semibold text-brand-700 hover:underline dark:text-brand-200 ltr-force">{String(value)}</Link>;
  }
  if (col === 'file_name') {
    return <span className="line-clamp-1 font-medium text-ink-800 dark:text-ink-100" title={String(value)}>{String(value)}</span>;
  }
  if (column.type === 'money') {
    const n = Number(value ?? 0);
    return (
      <span className={`num ${toneClass(n, column.tone)}`}>
        {money(n)}
        {col === 'remaining_customer_balance_usd' && n > 0.004 && <span className="ms-1 inline-block size-1.5 rounded-full bg-[var(--color-due)] align-middle" />}
      </span>
    );
  }
  if (column.type === 'int') return <span className="num text-ink-500">{num(value, { decimals: 0 })}</span>;
  if (column.type === 'number') return <span className="num text-ink-500">{num(value, { decimals: 4 })}</span>;
  if (column.type === 'date') return <span className="ltr-force text-ink-600 dark:text-ink-300">{formatDate(value)}</span>;
  if (col === 'notes') return <span className="line-clamp-1 text-ink-500" title={String(value ?? '')}>{String(value ?? '—')}</span>;
  return <span className="line-clamp-1">{formatVal(row, col) || '—'}</span>;
}

function MiniStat({ label, value, tone = 'neutral' }: { label: string; value: string; tone?: 'neutral' | 'profit' | 'loss' | 'due' }) {
  const color = tone === 'profit' ? 'text-[var(--color-profit)]' : tone === 'loss' ? 'text-[var(--color-loss)]' : tone === 'due' ? 'text-[var(--color-due)]' : 'text-ink-800 dark:text-ink-100';
  return (
    <div className="rounded-lg border border-ink-200 bg-white px-2 py-1.5 dark:border-ink-700 dark:bg-ink-800">
      <div className="truncate text-[10px] text-ink-400">{label}</div>
      <div className={`num text-[13px] font-semibold ${color}`}>{value}</div>
    </div>
  );
}

function RowActions({
  row, onOpen, onAddIncome, onAddExpense, onAddCost, onEdit, onPrint, onClose, onReopen, onArchive, onDelete,
}: {
  row: FileRow;
  onOpen: () => void; onAddIncome: () => void; onAddExpense: () => void; onAddCost: () => void;
  onEdit: () => void; onPrint: () => void; onClose: () => void; onReopen: () => void;
  onArchive: () => void; onDelete: () => void;
}) {
  return (
    <div className="flex items-center gap-0.5">
      <Tip label="عرض التفاصيل">
        <Button size="xs" variant="ghost" onClick={onOpen} aria-label="تفاصيل"><Icon.eye className="size-3.5" /></Button>
      </Tip>
      <Tip label="إضافة تحصيل">
        <Button size="xs" variant="ghost" onClick={onAddIncome} aria-label="تحصيل"><Icon.plus className="size-3.5 text-[var(--color-profit)]" /></Button>
      </Tip>
      <Tip label="إضافة مصروف">
        <Button size="xs" variant="ghost" onClick={onAddExpense} aria-label="مصروف"><Icon.arrowDown className="size-3.5 text-[var(--color-loss)]" /></Button>
      </Tip>
      <Tip label="إضافة تكلفة">
        <Button size="xs" variant="ghost" onClick={onAddCost} aria-label="تكلفة"><Icon.receipt className="size-3.5 text-[var(--color-due)]" /></Button>
      </Tip>
      <Dropdown
        trigger={<Button size="xs" variant="ghost" aria-label="المزيد"><Icon.chevronDown className="size-3.5" /></Button>}
      >
        <MenuItem onClick={onEdit} icon={<Icon.edit className="size-3.5" />}>تعديل الملف</MenuItem>
        <MenuItem onClick={onPrint} icon={<Icon.print className="size-3.5" />}>طباعة كشف</MenuItem>
        {row.status !== 'closed' && row.status !== 'archived' && (
          <MenuItem onClick={onClose} icon={<Icon.lock className="size-3.5" />}>إقفال الملف</MenuItem>
        )}
        {(row.status === 'closed' || row.status === 'archived') && (
          <MenuItem onClick={onReopen} icon={<Icon.undo className="size-3.5" />}>إعادة فتح</MenuItem>
        )}
        {row.status !== 'archived' && (
          <MenuItem onClick={onArchive} icon={<Icon.file className="size-3.5" />}>أرشفة</MenuItem>
        )}
        <div className="my-1 border-t border-ink-100 dark:border-ink-700" />
        <MenuItem onClick={onDelete} danger icon={<Icon.trash className="size-3.5" />}>حذف</MenuItem>
      </Dropdown>
    </div>
  );
}

