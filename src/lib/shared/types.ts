export type SessionUser = {
  id: string;
  username: string;
  display_name: string | null;
  role: 'admin' | 'accountant' | 'viewer';
  must_change_pin: boolean;
  expires_at: string;
};

export type FileRow = {
  id: string;
  file_number: string;
  file_seq: number;
  file_name: string;
  file_type: string;
  customer_id: string | null;
  customer_name: string;
  file_date: string;
  due_date: string | null;
  status: 'draft' | 'open' | 'closed' | 'archived';
  notes: string | null;
  selling_currency: 'USD' | 'EGP';
  selling_price: number;
  selling_rate: number;
  selling_price_usd: number;
  selling_price_egp: number;
  estimated_currency: 'USD' | 'EGP';
  estimated_cost: number;
  estimated_rate: number;
  estimated_cost_usd: number;
  estimated_cost_egp: number;
  invoice_posted_usd: number;
  spent_usd: number;
  spent_egp: number;
  spent_total_usd: number;
  spent_total_egp: number;
  received_usd: number;
  received_egp: number;
  received_total_usd: number;
  received_total_egp: number;
  payments_usd: number;
  refunds_usd: number;
  revenue_usd: number;
  revenue_egp: number;
  actual_cost_usd: number;
  actual_cost_egp: number;
  remaining_unpaid_costs_usd: number;
  remaining_unpaid_costs_egp: number;
  unpaid_cost_count: number;
  payment_count: number;
  expected_profit_usd: number;
  expected_profit_egp: number;
  actual_profit_usd: number;
  actual_profit_egp: number;
  cost_variance_usd: number;
  cost_deficit_usd: number;
  cost_surplus_usd: number;
  actual_loss_usd: number;
  remaining_customer_balance_usd: number;
  customer_overpayment_usd: number;
  collection_deficit_usd: number;
  collection_surplus_usd: number;
  net_cash_flow_usd: number;
  net_cash_flow_egp: number;
  is_finished: boolean;
  is_profitable: boolean;
  is_loss: boolean;
  is_over_budget: boolean;
  has_cost_savings: boolean;
  has_customer_balance: boolean;
  has_overpayment: boolean;
  is_fully_paid: boolean;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
  row_version: number;
  [key: string]: unknown;
};

export type Transaction = {
  id: string;
  tx_no: number;
  tx_date: string;
  type: string;
  subtype: string | null;
  category: string | null;
  description: string;
  amount: number;
  currency: 'USD' | 'EGP';
  exchange_rate: number;
  amount_usd: number;
  amount_egp: number;
  cash_direction: 'in' | 'out' | 'none';
  cash_change: number;
  cash_usd: number;
  cash_egp: number;
  is_paid: boolean;
  person_name: string | null;
  counterparty: string | null;
  treasury_id: string;
  treasury_name: string | null;
  running_usd?: number;
  running_egp?: number;
  is_reversal: boolean;
  reversal_of: string | null;
  created_at: string;
  voided_at?: string | null;
};

export type Treasury = {
  id: string;
  name: string;
  currency: 'USD' | 'EGP';
  opening_balance: number;
  current_balance: number;
  is_active: boolean;
  is_default: boolean;
};

export type Category = { code: string; name_ar: string; name_en: string; kind: string; account_code: string };

export type Account = {
  code: string;
  name: string;
  name_en: string | null;
  type: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
  normal_balance: 'debit' | 'credit';
  is_group: boolean;
};

export type DashboardData = {
  totals: Record<string, number>;
  treasuries: (Treasury & { current_balance_usd: number; current_balance_egp: number; net_movement: number })[];
  people: {
    person_name: string;
    withdrawn_usd: number;
    withdrawn_egp: number;
    returned_usd: number;
    returned_egp: number;
    net_usd: number;
    net_egp: number;
    withdrawal_count: number;
  }[];
  cash: { usd_balance: number; egp_balance: number; usd_equivalent: number; egp_equivalent: number };
  reporting_rate: number;
};

export type FileDetail = {
  file: FileRow;
  transactions: Transaction[];
  costs: {
    id: string;
    tx_no: number;
    tx_date: string;
    category: string | null;
    category_name: string;
    amount: number;
    currency: string;
    exchange_rate: number;
    amount_usd: number;
    amount_egp: number;
    is_paid: boolean;
    unpaid_usd: number;
    paid_usd: number;
    description: string;
    treasury_name: string | null;
    supplier: string;
  }[];
  journal: {
    entry_no: number;
    entry_date: string;
    line_no: number;
    account_code: string;
    account_name: string;
    debit: number;
    credit: number;
    memo: string;
    source_type: string;
    is_reversal: boolean;
  }[];
  allocations: {
    id: string;
    cost_tx_id: string;
    payment_tx_id: string;
    amount_usd: number;
    amount_egp: number;
    payment_date: string;
    description: string;
  }[];
  reporting_rate: number;
};

export type FilesReport = {
  rows: FileRow[];
  totals: Record<string, number>;
  reporting_rate: number;
};

export type ApiOk<T> = { data: T };
export type ApiErr = { error: { code: string; message: string } };
