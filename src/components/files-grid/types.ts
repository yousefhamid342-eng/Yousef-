import type { FieldColumn } from '@/lib/shared/columns';

export type GridLayout = {
  order: string[];
  hidden: string[];
  widths: Record<string, number>;
};

export type EditingCell = { rowId: string; key: string } | null;

export type PendingEdit = {
  rowId: string;
  key: string;
  value: unknown;
  patch: Record<string, unknown>;
  rowVersion: number;
};

export type SortSpec = { key: string; dir: 'asc' | 'desc' } | null;

export type BatchProgress = { total: number; done: number; errors: { row: number; message: string }[] } | null;

export type ColumnDef = FieldColumn;
