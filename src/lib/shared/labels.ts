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
};
export function txTypeLabel(type: string): string {
  return TX_LABELS[type] ?? type;
}
