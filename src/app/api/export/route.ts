import { NextRequest, NextResponse } from 'next/server';
import { apiCall } from '@/lib/server/sql-runner';
import { currentSession } from '@/lib/server/auth';
import { toCsv, toExcelXml } from '@/lib/export/csv';
import { withTotalsRow, FILE_EXPORT_COLUMNS, type ExportColumn } from '@/lib/shared/columns';
import { money } from '@/lib/shared/format';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Server-side exports. Every figure comes from the same SQL functions that
 * power the UI, so a downloaded sheet can never disagree with the screen.
 *
 *   GET /api/export?kind=files|dashboard|file&format=csv|json|xlsx|pdf&...
 */
export async function GET(req: NextRequest) {
  const session = await currentSession();
  if (!session) {
    return NextResponse.json({ error: { code: 'AUTH_REQUIRED', message: 'login required' } }, { status: 401 });
  }
  const url = new URL(req.url);
  const kind = url.searchParams.get('kind') ?? 'files';
  const format = (url.searchParams.get('format') ?? 'csv').toLowerCase();
  const stamp = new Date().toISOString().slice(0, 10);

  const filters: Record<string, string> = {};
  for (const k of ['date_from', 'date_to', 'status', 'customer_id', 'flag', 'search', 'id']) {
    const v = url.searchParams.get(k);
    if (v) filters[k] = v;
  }

  try {
    if (kind === 'files') {
      const res = await apiCall<{ rows: Record<string, unknown>[]; totals: Record<string, unknown> }>(
        session.token, 'files_report', filters,
      );
      const columns = FILE_EXPORT_COLUMNS;
      const rows = withTotalsRow(res.rows, res.totals, columns);
      return respond(rows, columns, format, `files-${stamp}`, 'الملفات');
    }

    if (kind === 'dashboard') {
      const res = await apiCall<{ totals?: Record<string, number>; cash?: Record<string, number> }>(
        session.token, 'dashboard', filters,
      );
      const rows = Object.entries({ ...(res.totals ?? {}), ...(res.cash ?? {}) }).map(([k, v]) => ({
        metric: k,
        value: v,
      }));
      const columns = [
        { key: 'metric', label: 'المؤشر / Metric' },
        { key: 'value', label: 'القيمة / Value' },
      ];
      return respond(rows, columns, format, `dashboard-${stamp}`, 'لوحة التحكم');
    }

    if (kind === 'file') {
      if (!filters.id) return json({ error: 'missing id' }, 400);
      const detail = await apiCall<{
        file: Record<string, unknown>;
        transactions: Record<string, any>[];
      }>(session.token, 'file_detail', { id: filters.id });
      if (format === 'json') {
        return new NextResponse(JSON.stringify(detail, null, 2), {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'content-disposition': `attachment; filename="file-${stamp}.json"`,
          },
        });
      }
      if (format === 'pdf') {
        return printViewHtml(detail, stamp);
      }
      const rows = detail.transactions.map((t) => ({
        tx_no: t.tx_no,
        tx_date: t.tx_date,
        type: t.type,
        description: t.description,
        amount: t.amount,
        currency: t.currency,
        exchange_rate: t.exchange_rate,
        amount_usd: t.amount_usd,
        amount_egp: t.amount_egp,
        cash_change: t.cash_change,
        running_usd: t.running_usd,
      }));
      const columns = [
        { key: 'tx_no', label: '#' },
        { key: 'tx_date', label: 'التاريخ' },
        { key: 'type', label: 'النوع' },
        { key: 'description', label: 'البيان' },
        { key: 'amount', label: 'المبلغ' },
        { key: 'currency', label: 'العملة' },
        { key: 'exchange_rate', label: 'سعر الصرف' },
        { key: 'amount_usd', label: 'USD' },
        { key: 'amount_egp', label: 'EGP' },
        { key: 'cash_change', label: 'حركة نقدية' },
        { key: 'running_usd', label: 'الرصيد التراكمي' },
      ];
      return respond(rows, columns, format, `file-${filters.id.slice(0, 8)}-${stamp}`, 'كشف الملف');
    }

    return json({ error: 'unknown kind' }, 400);
  } catch (err) {
    return json({ error: (err as Error).message }, 500);
  }
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status });
}

function respond(
  rows: Record<string, unknown>[],
  columns: ExportColumn[],
  format: string,
  name: string,
  sheet: string,
) {
  if (format === 'json') {
    return new NextResponse(JSON.stringify(rows, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="${name}.json"`,
      },
    });
  }
  if (format === 'csv') {
    return new NextResponse(toCsv(rows, columns), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${name}.csv"`,
      },
    });
  }
  if (format === 'xlsx' || format === 'excel') {
    return new NextResponse(toExcelXml([{ name: sheet, rows, columns }]), {
      headers: {
        'content-type': 'application/vnd.ms-excel; charset=utf-8',
        'content-disposition': `attachment; filename="${name}.xls"`,
      },
    });
  }
  if (format === 'pdf') {
    return htmlForServer(rows, columns, sheet);
  }
  return json({ error: 'unsupported format' }, 400);
}

/** A print-ready document; the browser's "Save as PDF" produces the PDF. */
function htmlForServer(rows: Record<string, unknown>[], columns: ExportColumn[], title: string) {
  const th = columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('');
  const body = rows
    .map((r) => `<tr>${columns.map((c) => `<td>${escapeHtml(formatCell(r[c.key], c.type))}</td>`).join('')}</tr>`)
    .join('');
  return new NextResponse(
    `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
     <style>
       @page { size: A4 landscape; margin: 12mm; }
       body { font-family: 'Cairo', 'Segoe UI', sans-serif; color:#0f172a; }
       h1 { font-size: 18px; margin: 0 0 4px; }
       .meta { font-size: 11px; color:#64748b; margin-bottom: 10px; }
       table { border-collapse: collapse; width: 100%; font-size: 10px; }
       th, td { border: 1px solid #cbd5e1; padding: 4px 6px; text-align: start; }
       th { background: #21695a; color: #fff; }
       tfoot td { font-weight: 700; background: #eef2f7; }
       @media print { .hint { display: none; } }
     </style></head><body>
     <h1>${escapeHtml(title)}</h1>
     <div class="meta">${new Date().toLocaleString('ar-EG')} — Advanced File Accounting</div>
     <p class="hint" style="font-size:11px;color:#b45309">للحفظ كـ PDF: استخدم طباعة المتصفح → حفظ كـ PDF.</p>
     <table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>
     </body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

function printViewHtml(detail: { file: Record<string, unknown>; transactions: Record<string, any>[] }, stamp: string) {
  const f = detail.file as Record<string, any>;
  const rows = detail.transactions
    .map(
      (t) => `<tr><td>${t.tx_no}</td><td>${t.tx_date}</td><td>${labelType(t.type)}</td>
      <td>${escapeHtml(t.description ?? '')}</td><td>${money(t.amount)} ${t.currency}</td>
      <td>${money(t.cash_change)}</td><td>${money(t.running_usd)}</td></tr>`,
    )
    .join('');
  return new NextResponse(
    `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>كشف ${escapeHtml(String(f.file_number))}</title>
    <style>
      :root{--ink:#0f172a;--muted:#64748b;--line:#cbd5e1;--brand:#21695a}
      @page{size:A4;margin:14mm}
      body{font-family:'Cairo','Segoe UI',sans-serif;color:var(--ink);font-size:12px}
      header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid var(--brand);padding-bottom:8px;margin-bottom:12px}
      h1{margin:0;font-size:20px}
      .muted{color:var(--muted)}
      .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 14px;margin:10px 0 14px}
      .cell{border:1px solid var(--line);border-radius:6px;padding:6px 8px}
      .cell b{display:block;font-size:10px;color:var(--muted);font-weight:600}
      .cell span{font-variant-numeric:tabular-nums;font-weight:700}
      table{width:100%;border-collapse:collapse}
      th,td{border:1px solid var(--line);padding:5px 6px;text-align:start}
      th{background:#eef2f7;font-size:10px}
      footer{margin-top:16px;font-size:10px;color:var(--muted);display:flex;justify-content:space-between}
      .no-print{display:block}
      @media print{.no-print{display:none}}
    </style></head><body onload="window.print()">
    <header><div><h1>كشف حساب ملف ${escapeHtml(String(f.file_number))}</h1>
      <div class="muted">${escapeHtml(String(f.file_name ?? ''))} · ${escapeHtml(String(f.customer_name ?? '—'))}</div></div>
      <div class="muted">${stamp}</div></header>
    <section class="grid">
      ${cell('سعر البيع USD', money(f.selling_price_usd))}
      ${cell('التكلفة التقديرية USD', money(f.estimated_cost_usd))}
      ${cell('التكلفة الفعلية USD', money(f.actual_cost_usd))}
      ${cell('المحصّل من العميل USD', money(f.payments_usd))}
      ${cell('رصيد العميل المتبقي', money(f.remaining_customer_balance_usd))}
      ${cell('تكاليف غير مسددة', money(f.remaining_unpaid_costs_usd))}
      ${cell('الربح الفعلي', money(f.actual_profit_usd))}
      ${cell('عجز/وفر التكلفة', money(f.cost_deficit_usd) + ' / ' + money(f.cost_surplus_usd))}
      ${cell('صافي التدفق النقدي', money(f.net_cash_flow_usd))}
    </section>
    <table><thead><tr><th>#</th><th>التاريخ</th><th>النوع</th><th>البيان</th><th>المبلغ</th><th>حركة نقدية</th><th>رصيد تراكمي USD</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <footer><span>سعر التقارير: 1 USD = ${money(f.selling_rate)}</span><span>Advanced File Accounting</span></footer>
    </body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

function cell(label: string, value: string) {
  return `<div class="cell"><b>${escapeHtml(label)}</b><span>${escapeHtml(value)}</span></div>`;
}
function labelType(t: string) {
  return (
    { income: 'تحصيل', expense: 'مصروف', cost: 'تكلفة', payment: 'سداد مورد', withdrawal: 'سحب', return: 'إرجاع', refund: 'استرداد', exchange: 'تحويل عملة', adjustment: 'تسوية' }[t] ?? t
  );
}
function escapeHtml(s: unknown) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function formatCell(v: unknown, type?: string) {
  if (type === 'money') return money(v);
  if (type === 'int') return String(Math.round(Number(v ?? 0)));
  if (type === 'percent') return `${Number(v ?? 0).toFixed(1)}%`;
  return String(v ?? '');
}
