'use client';

import { money, num } from '@/lib/shared/format';
import {
  fileTypeLabel, paymentStatusLabel, paymentStatusTone, scopeLabel,
} from '@/lib/shared/labels';
import type { FileRow } from '@/lib/shared/types';
import { Badge, Icon } from '@/components/ui';

/**
 * The file's money, in the three blocks the spec asks for and keeps apart:
 *   1. the client account (selling / paid / remaining / channel split)
 *   2. the profit-and-loss (selling - real cost)
 *   3. the cash pocket (paid costs vs. receipts) — a deficit here is NOT a loss
 * A with-drawal never appears in any of them.
 */
export function FileFinanceSummary({ file }: { file: FileRow }) {
  const isVisa = file.file_type === 'visa_only';
  const isBoth = file.scope === 'BOTH';

  const selling = Number(file.selling_price_usd ?? 0);
  const cost = Number(file.actual_cost_usd ?? 0);
  const profit = Number(file.actual_profit_usd ?? 0);
  const paid = Number(file.payments_usd ?? 0);
  const remaining = Number(file.remaining_customer_balance_usd ?? 0);
  const overpaid = Number(file.customer_overpayment_usd ?? 0);
  const costPaid = Number(file.cost_paid_usd ?? 0);
  const unpaidCosts = Number(file.remaining_unpaid_costs_usd ?? 0);
  const cashGap = Number(file.cash_gap_usd ?? 0);
  const inTreasury = Number((file as any).paid_in_treasury_usd ?? 0);
  const inBank = Number((file as any).paid_in_bank_usd ?? 0);

  const rows: { label: string; value: number; tone?: 'profit' | 'loss' | 'due'; hint?: string }[] = [];

  return (
    <div className="space-y-2">
      {/* identity strip */}
      <div className="card flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-[11px]">
        <span className="text-ink-400">النوع</span>
        <span className="font-medium text-ink-700 dark:text-ink-100">{fileTypeLabel(file.file_type)}</span>
        <span className="text-ink-400">الدولة</span>
        <span className="font-medium text-ink-700 dark:text-ink-100">{scopeLabel(file.scope)}</span>
        <span className="text-ink-400">الجنسية</span>
        <span className="font-medium text-ink-700 dark:text-ink-100">{file.nationality_name ?? '—'}</span>
        <span className="text-ink-400">الأفراد</span>
        <span className="num font-medium text-ink-700 dark:text-ink-100">{num(file.persons, { decimals: 0 })}</span>
        <span className="text-ink-400">شهر الملف</span>
        <span className="num font-medium text-ink-700 dark:text-ink-100">
          {file.month_start ? String(file.month_start).slice(0, 7).split('-').reverse().join('/') : '—'}
        </span>
        <span className="ms-auto">
          <Badge tone={paymentStatusTone(file.payment_status) as any}>
            {paymentStatusLabel(file.payment_status)}
          </Badge>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2 lg:grid-cols-3">
        {/* -------------------------------------------------- client account -- */}
        <section className="card p-2.5">
          <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-ink-700 dark:text-ink-100">
            <Icon.people className="size-3.5 text-brand-600 dark:text-brand-300" /> حساب العميل
          </h3>
          <Line label="سعر البيع" value={money(selling, 'USD')} strong />
          <Line label="إجمالي المدفوع" value={money(paid, 'USD')} />
          {inTreasury + inBank > 0 && (
            <Line label="منها: خزينة / بنك" value={`${money(inTreasury)} / ${money(inBank)}`} muted />
          )}
          {remaining > 0.004 ? (
            <Line label="المتبقي على العميل" value={money(remaining, 'USD')} tone="due" strong />
          ) : (
            <Line label="المتبقي على العميل" value={money(0, 'USD')} />
          )}
          {overpaid > 0.004 && (
            <Line label="مدفوع بالزيادة" value={money(overpaid, 'USD')} tone="profit" strong />
          )}
          <div className="mt-1 flex items-center justify-between border-t border-dashed border-ink-200 pt-1 text-[10px] text-ink-400 dark:border-ink-600">
            <span>حالة السداد</span>
            <span>{paymentStatusLabel(file.payment_status)}</span>
          </div>
        </section>

        {/* ------------------------------------------------------------ P&L -- */}
        <section className="card p-2.5">
          <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-ink-700 dark:text-ink-100">
            <Icon.chart className="size-3.5 text-brand-600 dark:text-brand-300" /> الأرباح
          </h3>
          <Line label="الإيراد" value={money(selling, 'USD')} />
          <Line label="التكلفة الفعلية" value={money(cost, 'USD')} />
          {isBoth && (
            <Line label="منها: مصر / الأردن"
              value={`${money(file.cost_eg_usd)} / ${money(file.cost_jo_usd)}`} muted />
          )}
          <Line label={profit >= 0 ? 'صافي الربح' : 'صافي الخسارة'}
            value={money(profit, 'USD')} tone={profit >= 0 ? 'profit' : 'loss'} strong />
          <div className="mt-1 rounded-md bg-ink-50 px-2 py-1 text-[10px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
            ملف مفتوح ⇒ الربح <b>تقديري</b> ويتغير مع كل تكلفة جديدة.
          </div>
        </section>

        {/* ---------------------------------------------------------- cash -- */}
        <section className="card p-2.5">
          <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-ink-700 dark:text-ink-100">
            <Icon.wallet className="size-3.5 text-brand-600 dark:text-brand-300" /> النقدية
          </h3>
          <Line label="مقبوضات" value={money(paid, 'USD')} />
          <Line label="تكاليف مدفوعة" value={money(costPaid, 'USD')} />
          <Line label="تكاليف غير مسددة" value={money(unpaidCosts, 'USD')}
            tone={unpaidCosts > 0.004 ? 'due' : undefined} />
          <Line
            label={cashGap < -0.004 ? 'عجز نقدي (مدفوعات > مقبوضات)' : 'فائض نقدي (مقبوضات > مدفوعات)'}
            value={money(Math.abs(cashGap), 'USD')}
            tone={cashGap < -0.004 ? 'loss' : cashGap > 0.004 ? 'profit' : undefined}
            strong
          />
          <div className="mt-1 rounded-md bg-ink-50 px-2 py-1 text-[10px] text-ink-500 dark:bg-ink-900 dark:text-ink-300">
            العجز النقدي منفصل عن الخسارة: قد يكون الملف رابحًا وتدفعه نقدًا قبل التحصيل.
          </div>
        </section>
      </div>

      {isVisa && (
        <div className="card flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-[11px] text-ink-600 dark:text-ink-300">
          <span className="font-semibold text-ink-700 dark:text-ink-100">حساب الفيزا لكل فرد</span>
          <span>سعر الفرد <span className="num font-semibold">{money(file.visa_unit_price, 'USD')}</span></span>
          <span>تكلفة الفرد <span className="num font-semibold">{money(file.visa_unit_cost, 'USD')}</span></span>
          <span>× <span className="num font-semibold">{num(file.persons, { decimals: 0 })}</span> فرد</span>
          <span className="text-ink-400">• التحصيل في الخزنة الأساسية، والسداد من خزنة الفيزا فقط</span>
        </div>
      )}
      {rows.length === 0 && null}
    </div>
  );
}

function Line({ label, value, tone, strong, muted }: {
  label: string; value: string; tone?: 'profit' | 'loss' | 'due'; strong?: boolean; muted?: boolean;
}) {
  const color = tone === 'profit'
    ? 'text-[var(--color-profit)]'
    : tone === 'loss'
      ? 'text-[var(--color-loss)]'
      : tone === 'due'
        ? 'text-[var(--color-due)]'
        : strong
          ? 'text-ink-900 dark:text-white'
          : 'text-ink-700 dark:text-ink-200';
  return (
    <div className="flex items-center justify-between py-0.5 text-[11.5px]">
      <span className={muted ? 'text-ink-400' : 'text-ink-500 dark:text-ink-300'}>{label}</span>
      <span className={`num ${strong ? 'text-[13px] font-bold' : 'font-medium'} ${color}`}>{value}</span>
    </div>
  );
}
