const TX_LABELS: Record<string, string> = {
  income: 'تحصيل من العميل',
  expense: 'مصروف',
  cost: 'تكلفة',
  payment: 'سداد مورد',
  withdrawal: 'سحب شخصي',
  return: 'إرجاع سحب',
  exchange: 'تحويل عملة',
  refund: 'استرداد',
  adjustment: 'تسوية',
  transfer_in: 'تحويل إلى الخزنة',
  transfer_out: 'تحويل من الخزنة',
};
export function txTypeLabel(type: string): string {
  return TX_LABELS[type] ?? type;
}

/** Country codes: Egypt and Jordan, or a file that spans both. */
export const SCOPE_LABELS: Record<string, string> = {
  EG: 'مصر',
  JO: 'الأردن',
  BOTH: 'مصر والأردن',
};
export function scopeLabel(scope: string | null | undefined): string {
  if (!scope) return '—';
  return SCOPE_LABELS[scope] ?? scope;
}

export const FILE_TYPE_LABELS: Record<string, string> = {
  regular: 'ملف عادي',
  visa_only: 'فيزا فقط',
  general: 'عام (قديم)',
};
export function fileTypeLabel(t: string | null | undefined): string {
  if (!t) return '—';
  return FILE_TYPE_LABELS[t] ?? t;
}

/** Where the customer stands on money — the spec's five states. */
export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  unpaid: 'لم يدفع',
  partial: 'جزئي',
  paid: 'كامل',
  overpaid: 'مدفوع بالزيادة',
  late: 'متأخر',
};
export function paymentStatusLabel(s: string | null | undefined): string {
  if (!s) return '—';
  return PAYMENT_STATUS_LABELS[s] ?? s;
}
export function paymentStatusTone(s: string | null | undefined): 'profit' | 'loss' | 'due' | 'paid' | 'neutral' {
  if (s === 'paid') return 'paid';
  if (s === 'overpaid') return 'profit';
  if (s === 'late') return 'loss';
  if (s === 'partial') return 'due';
  return 'neutral';
}

/** Cost lines carry a type; this is the same list the server accepts. */
export const COST_TYPES = [
  { value: 'visa', label: 'فيزا' },
  { value: 'ticket', label: 'تذكرة طيران' },
  { value: 'accommodation', label: 'إقامة' },
  { value: 'service', label: 'خدمة / أتعاب' },
  { value: 'transport', label: 'مواصلات' },
  { value: 'materials', label: 'مواد' },
  { value: 'labor', label: 'عمالة' },
  { value: 'subcontractor', label: 'مقاول من الباطن' },
  { value: 'other', label: 'أخرى' },
] as const;
export function costTypeLabel(t: string | null | undefined): string {
  return COST_TYPES.find((c) => c.value === t)?.label ?? (t || 'أخرى');
}

export const COST_STATUS_LABELS: Record<string, string> = {
  unpaid: 'غير مسددة',
  partial: 'مسددة جزئيًا',
  paid: 'مسددة',
  void: 'ملغاة',
};
export function costStatusLabel(s: string | null | undefined): string {
  return COST_STATUS_LABELS[s ?? ''] ?? (s || '—');
}

/** Payment channel — cash in a treasury box, or a bank transfer. */
export const METHOD_LABELS: Record<string, string> = {
  cash: 'نقدي',
  bank: 'بنك / تحويل',
};
export function methodLabel(m: string | null | undefined): string {
  if (!m) return '—';
  return METHOD_LABELS[m] ?? m;
}

export const WITHDRAWAL_KIND_LABELS: Record<string, string> = {
  normal: 'سحب عادي',
  personal: 'سحب شخصي',
};
export function withdrawalKindLabel(k: string | null | undefined): string {
  return WITHDRAWAL_KIND_LABELS[k ?? ''] ?? 'سحب عادي';
}

/** Treasury kinds, matching the accounts the ledger derives balances from. */
export const BOX_KIND_LABELS: Record<string, string> = {
  cash: 'نقدية',
  bank: 'بنك',
  company: 'الشركة',
  credit: 'فيزا / ائتمان',
  country: 'دولة',
};
