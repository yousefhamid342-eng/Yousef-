/**
 * Column registry for the files worksheet.
 *
 * One definition drives: the grid, column visibility/reordering, inline
 * editing, keyboard navigation, totals, CSV/Excel/PDF/JSON exports and
 * Excel-paste mapping. Adding a column here makes it appear everywhere.
 */
export type ColumnType = 'text' | 'number' | 'money' | 'int' | 'date' | 'select' | 'status' | 'percent';

export type ExportColumn = { key: string; label: string; type?: ColumnType };

export type FieldColumn = ExportColumn & {
  key: string;
  label: string;
  labelEn: string;
  type: ColumnType;
  /** Editable inline (non-posted header data only). */
  editable?: boolean;
  /** Edit kind for inline cells. */
  edit?: 'text' | 'money' | 'int' | 'date' | 'select';
  options?: { value: string; label: string }[];
  /** Included in the default (essential) view. */
  essential?: boolean;
  /** Not summable (identifiers, dates, text). */
  noTotal?: boolean;
  /** Width hint in px for the grid. */
  width?: number;
  /** Sticky to the start of the table. */
  sticky?: boolean;
  /** Column group used for filtering the picker. */
  group: 'identity' | 'sales' | 'costs' | 'collections' | 'results' | 'cash' | 'meta';
  /** Direction of "better": used for colouring. */
  tone?: 'profit' | 'loss' | 'cost' | 'collection' | 'neutral';
  /** Never export (internal ids). */
  internal?: boolean;
};

const STATUS_OPTIONS = [
  { value: 'open', label: 'مفتوح' },
  { value: 'completed', label: 'مكتمل' },
  { value: 'closed', label: 'مقفل' },
  { value: 'archived', label: 'مؤرشف' },
  { value: 'draft', label: 'مسودة' },
];

const CURRENCY_OPTIONS = [
  { value: 'USD', label: 'USD' },
  { value: 'EGP', label: 'EGP' },
];

/** Which country (or countries) a file belongs to. Drives the treasury box. */
const SCOPE_OPTIONS = [
  { value: 'EG', label: 'مصر' },
  { value: 'JO', label: 'الأردن' },
  { value: 'BOTH', label: 'مصر والأردن' },
];

/** Payment state of the client account. Computed, never typed by hand. */
const PAYMENT_STATUS_OPTIONS = [
  { value: 'unpaid', label: 'لم يدفع' },
  { value: 'partial', label: 'جزئي' },
  { value: 'paid', label: 'كامل' },
  { value: 'overpaid', label: 'مدفوع بالزيادة' },
  { value: 'late', label: 'متأخر' },
];

export const FILE_COLUMNS: FieldColumn[] = [
  // identity
  { key: 'file_number', label: 'رقم الملف', labelEn: 'File No', type: 'text', noTotal: true, sticky: true, group: 'identity', width: 96, essential: true },
  { key: 'file_name', label: 'اسم الملف', labelEn: 'File Name', type: 'text', editable: true, edit: 'text', noTotal: true, group: 'identity', width: 220, essential: true },
  { key: 'customer_name', label: 'اسم العميل', labelEn: 'Customer', type: 'text', editable: true, edit: 'text', noTotal: true, group: 'identity', width: 170, essential: true },
  { key: 'file_date', label: 'تاريخ الملف', labelEn: 'Date', type: 'date', editable: true, edit: 'date', noTotal: true, group: 'identity', width: 110 },
  { key: 'arrival_date', label: 'تاريخ الوصول', labelEn: 'Arrival', type: 'date', editable: true, edit: 'date', noTotal: true, group: 'identity', width: 110, essential: true },
  { key: 'due_date', label: 'موعد الدفع', labelEn: 'Due', type: 'date', editable: true, edit: 'date', noTotal: true, group: 'identity', width: 110 },
  { key: 'nationality_name', label: 'الجنسية', labelEn: 'Nationality', type: 'text', noTotal: true, group: 'identity', width: 100, essential: true },
  { key: 'scope', label: 'الدولة', labelEn: 'Country', type: 'select', editable: true, edit: 'select', options: SCOPE_OPTIONS, noTotal: true, group: 'identity', width: 110, essential: true },
  { key: 'file_type', label: 'نوع الملف', labelEn: 'Type', type: 'text', editable: true, edit: 'select', options: [{ value: 'regular', label: 'عادي' }, { value: 'visa_only', label: 'فيزا فقط' }], noTotal: true, group: 'identity', width: 110, essential: true },
  { key: 'persons', label: 'عدد الأفراد', labelEn: 'Persons', type: 'int', editable: true, edit: 'int', noTotal: true, group: 'identity', width: 90 },

  // sales
  { key: 'selling_currency', label: 'عملة البيع', labelEn: 'Sale CCY', type: 'select', editable: true, edit: 'select', options: CURRENCY_OPTIONS, noTotal: true, group: 'sales', width: 80 },
  { key: 'selling_price', label: 'سعر البيع (بعملته)', labelEn: 'Sale (orig)', type: 'money', editable: true, edit: 'money', group: 'sales', width: 110 },
  { key: 'selling_price_usd', label: 'سعر البيع USD', labelEn: 'Sale USD', type: 'money', group: 'sales', width: 110, essential: true },
  { key: 'selling_price_egp', label: 'سعر البيع EGP', labelEn: 'Sale EGP', type: 'money', group: 'sales', width: 110, essential: true },
  { key: 'selling_rate', label: 'سعر الصرف (بيع)', labelEn: 'Sale Rate', type: 'number', noTotal: true, group: 'sales', width: 90 },
  { key: 'visa_unit_price', label: 'سعر الفيزا للفرد', labelEn: 'Visa Unit Price', type: 'money', editable: true, edit: 'money', group: 'sales', width: 120 },
  { key: 'visa_unit_cost', label: 'تكلفة الفيزا للفرد', labelEn: 'Visa Unit Cost', type: 'money', editable: true, edit: 'money', group: 'costs', width: 120 },
  { key: 'invoice_posted_usd', label: 'الإيراد المعترف به', labelEn: 'Recognized Rev.', type: 'money', group: 'sales', width: 120 },

  // costs
  { key: 'cost_eg_usd', label: 'تكلفة مصر USD', labelEn: 'Egypt Cost USD', type: 'money', group: 'costs', width: 120, essential: true, tone: 'cost' },
  { key: 'cost_jo_usd', label: 'تكلفة الأردن USD', labelEn: 'Jordan Cost USD', type: 'money', group: 'costs', width: 120, essential: true, tone: 'cost' },
  { key: 'actual_cost_usd', label: 'التكلفة الفعلية USD', labelEn: 'Actual Cost USD', type: 'money', group: 'costs', width: 140, essential: true, tone: 'cost' },
  { key: 'actual_cost_egp', label: 'التكلفة الفعلية (المستحقة) EGP', labelEn: 'Actual Cost EGP', type: 'money', group: 'costs', width: 140, tone: 'cost' },
  { key: 'spent_usd', label: 'المصروف نقدًا USD', labelEn: 'Cash Spent USD', type: 'money', group: 'costs', width: 120 },
  { key: 'spent_egp', label: 'المصروف نقدًا EGP', labelEn: 'Cash Spent EGP', type: 'money', group: 'costs', width: 120 },
  { key: 'spent_total_usd', label: 'إجمالي المصروف مكافئ USD', labelEn: 'Total Spent USD', type: 'money', group: 'costs', width: 140, essential: true },
  { key: 'spent_total_egp', label: 'إجمالي المصروف مكافئ EGP', labelEn: 'Total Spent EGP', type: 'money', group: 'costs', width: 140 },
  { key: 'cost_paid_usd', label: 'مسدد من التكاليف', labelEn: 'Costs Paid', type: 'money', group: 'costs', width: 120, essential: true },
  { key: 'remaining_unpaid_costs_usd', label: 'تكاليف غير مسددة', labelEn: 'Unpaid Costs', type: 'money', group: 'costs', width: 120, tone: 'collection', essential: true },

  // collections
  { key: 'received_eg_usd', label: 'محصّل مصر USD', labelEn: 'Egypt Received', type: 'money', group: 'collections', width: 120, essential: true },
  { key: 'received_jo_usd', label: 'محصّل الأردن USD', labelEn: 'Jordan Received', type: 'money', group: 'collections', width: 120, essential: true },
  { key: 'received_usd', label: 'المحصّل USD', labelEn: 'Received USD', type: 'money', group: 'collections', width: 110 },
  { key: 'received_egp', label: 'المحصّل EGP', labelEn: 'Received EGP', type: 'money', group: 'collections', width: 110 },
  { key: 'received_total_usd', label: 'إجمالي المحصّل مكافئ USD', labelEn: 'Total Received USD', type: 'money', group: 'collections', width: 140, essential: true },
  { key: 'received_total_egp', label: 'إجمالي المحصّل مكافئ EGP', labelEn: 'Total Received EGP', type: 'money', group: 'collections', width: 140 },
  { key: 'remaining_customer_balance_usd', label: 'رصيد العميل المتبقي', labelEn: 'Customer Balance', type: 'money', group: 'collections', width: 130, essential: true, tone: 'collection' },
  { key: 'customer_overpayment_usd', label: 'زيادة سداد العميل', labelEn: 'Overpayment', type: 'money', group: 'collections', width: 120, essential: true },
  { key: 'payment_status', label: 'حالة السداد', labelEn: 'Payment Status', type: 'select', options: PAYMENT_STATUS_OPTIONS, noTotal: true, group: 'collections', width: 110, essential: true },

  // results
  { key: 'cash_gap_usd', label: 'عجز نقدي (مدفوعات > مقبوضات)', labelEn: 'Cash Gap', type: 'money', group: 'results', width: 150, tone: 'loss' },
  { key: 'actual_profit_usd', label: 'الربح/الخسارة الفعلية', labelEn: 'Actual P/L', type: 'money', group: 'results', width: 130, essential: true, tone: 'profit' },
  { key: 'actual_profit_egp', label: 'الربح/الخسارة الفعلية EGP', labelEn: 'Actual P/L EGP', type: 'money', group: 'results', width: 130, tone: 'profit' },
  { key: 'actual_loss_usd', label: 'الخسارة الفعلية', labelEn: 'Actual Loss', type: 'money', group: 'results', width: 110, tone: 'loss' },
  { key: 'cost_variance_usd', label: 'فرق التكلفة', labelEn: 'Cost Variance', type: 'money', group: 'results', width: 110 },
  { key: 'cost_deficit_usd', label: 'عجز التكلفة', labelEn: 'Cost Deficit', type: 'money', group: 'results', width: 110, essential: true, tone: 'loss' },
  { key: 'cost_surplus_usd', label: 'وفر التكلفة', labelEn: 'Cost Surplus', type: 'money', group: 'results', width: 110, essential: true, tone: 'profit' },
  { key: 'collection_deficit_usd', label: 'عجز التحصيل', labelEn: 'Collection Deficit', type: 'money', group: 'results', width: 110 },
  { key: 'collection_surplus_usd', label: 'زيادة التحصيل', labelEn: 'Collection Surplus', type: 'money', group: 'results', width: 110 },

  // cash
  { key: 'net_cash_flow_usd', label: 'صافي التدفق النقدي USD', labelEn: 'Net Cash Flow USD', type: 'money', group: 'cash', width: 140, essential: true },
  { key: 'net_cash_flow_egp', label: 'صافي التدفق النقدي EGP', labelEn: 'Net Cash Flow EGP', type: 'money', group: 'cash', width: 140 },
  { key: 'paid_in_treasury_usd', label: 'مدفوع في الخزينة USD', labelEn: 'Paid in Treasury', type: 'money', group: 'cash', width: 130 },
  { key: 'paid_in_bank_usd', label: 'مدفوع في البنك USD', labelEn: 'Paid in Bank', type: 'money', group: 'cash', width: 130 },
  { key: 'payment_count', label: 'عدد التحصيلات', labelEn: 'Payments #', type: 'int', group: 'cash', width: 90 },
  { key: 'unpaid_cost_count', label: 'عدد التكاليف غير المسددة', labelEn: 'Unpaid #', type: 'int', group: 'cash', width: 100 },

  // meta
  { key: 'status', label: 'حالة الملف', labelEn: 'Status', type: 'status', editable: true, edit: 'select', options: STATUS_OPTIONS, noTotal: true, group: 'meta', width: 100, essential: true },
  { key: 'notes', label: 'ملاحظات', labelEn: 'Notes', type: 'text', editable: true, edit: 'text', noTotal: true, group: 'meta', width: 200 },
  { key: 'closed_at', label: 'تاريخ الإقفال', labelEn: 'Closed At', type: 'date', noTotal: true, group: 'meta', width: 110 },
  { key: 'updated_at', label: 'آخر تحديث', labelEn: 'Updated', type: 'date', noTotal: true, group: 'meta', width: 110 },
];

export const ESSENTIAL_COLUMNS = FILE_COLUMNS.filter((c) => c.essential).map((c) => c.key);

export const COLUMN_MAP: Record<string, FieldColumn> = Object.fromEntries(
  FILE_COLUMNS.map((c) => [c.key, c]),
);

export const EXPORT_COLUMNS: ExportColumn[] = FILE_COLUMNS.filter((c) => !c.internal).map((c) => ({
  key: c.key,
  label: `${c.label} / ${c.labelEn}`,
  type: c.type,
}));

/** Exports use the English/Arabic pair so a sheet is readable by both audiences. */
export const FILE_EXPORT_COLUMNS: ExportColumn[] = FILE_COLUMNS.map((c) => ({
  key: c.key,
  label: `${c.label} / ${c.labelEn}`,
  type: c.type,
}));

export const COLUMN_GROUPS: { key: FieldColumn['group']; label: string }[] = [
  { key: 'identity', label: 'الهوية' },
  { key: 'sales', label: 'البيع' },
  { key: 'costs', label: 'التكاليف' },
  { key: 'collections', label: 'التحصيل' },
  { key: 'results', label: 'النتائج' },
  { key: 'cash', label: 'النقدية' },
  { key: 'meta', label: 'بيانات إضافية' },
];

/** Totals row appended to exports (never hardcoded — values come from SQL). */
export function withTotalsRow(
  rows: Record<string, unknown>[],
  totals: Record<string, unknown>,
  columns: ExportColumn[],
): Record<string, unknown>[] {
  const total: Record<string, unknown> = {};
  for (const c of columns) {
    total[c.key] = c.key in totals ? totals[c.key] : '';
  }
  total[columns[0]?.key ?? 'file_number'] = `الإجمالي (${rows.length})`;
  return [...rows, total];
}

/** Default column layout persisted per browser AND per user in the database. */
export const DEFAULT_LAYOUT = {
  order: ESSENTIAL_COLUMNS,
  hidden: FILE_COLUMNS.filter((c) => !c.essential).map((c) => c.key),
  widths: {} as Record<string, number>,
};

/** Excel paste header aliases → canonical field keys (Arabic + English). */
export const PASTE_ALIASES: Record<string, string> = {
  'رقم الملف': 'file_number',
  'file number': 'file_number',
  'file no': 'file_number',
  'اسم الملف': 'file_name',
  'file name': 'file_name',
  'الملف': 'file_name',
  'اسم العميل': 'customer_name',
  'customer': 'customer_name',
  'customer name': 'customer_name',
  'العميل': 'customer_name',
  'تاريخ الملف': 'file_date',
  'date': 'file_date',
  'file date': 'file_date',
  'التاريخ': 'file_date',
  'نوع الملف': 'file_type',
  'type': 'file_type',
  'سعر البيع': 'selling_price',
  'selling price': 'selling_price',
  'price': 'selling_price',
  'سعر البيع usd': 'selling_price',
  'selling price usd': 'selling_price',
  'سعر البيع egp': 'selling_price_egp',
  'التكلفة الفعلية': 'actual_cost_usd',
  'actual cost': 'actual_cost_usd',
  'التكلفة': 'actual_cost_usd',
  'الجنسية': 'nationality',
  'nationality': 'nationality',
  'الدولة': 'scope',
  'country': 'scope',
  'scope': 'scope',
  'عدد الأفراد': 'persons',
  'persons': 'persons',
  'تاريخ الوصول': 'arrival_date',
  'arrival': 'arrival_date',
  'arrival date': 'arrival_date',
  'سعر الفيزا للفرد': 'visa_unit_price',
  'visa unit price': 'visa_unit_price',
  'تكلفة الفيزا للفرد': 'visa_unit_cost',
  'visa unit cost': 'visa_unit_cost',
  'العملة': 'selling_currency',
  'currency': 'selling_currency',
  'عملة البيع': 'selling_currency',
  'selling currency': 'selling_currency',
  'ملاحظات': 'notes',
  'notes': 'notes',
  'الحالة': 'status',
  'status': 'status',
  'دفعة مقدمة': 'initial_payment_amount',
  'initial payment': 'initial_payment_amount',
  'المبلغ المدفوع': 'initial_payment_amount',
};
