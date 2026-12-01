/** RFC-4180 CSV writer with a UTF-8 BOM so Excel opens Arabic correctly. */
export function toCsv(rows: Record<string, unknown>[], columns?: { key: string; label: string }[]): string {
  const cols = columns ?? Object.keys(rows[0] ?? {}).map((k) => ({ key: k, label: k }));
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.map((c) => esc(c.label)).join(',')];
  for (const row of rows) lines.push(cols.map((c) => esc(row[c.key])).join(','));
  return '\uFEFF' + lines.join('\r\n');
}

/** Minimal SpreadsheetML 2003 workbook — opens in Excel with formatting, no dependencies. */
export function toExcelXml(
  sheets: { name: string; rows: Record<string, unknown>[]; columns?: { key: string; label: string }[] }[],
): string {
  const escXml = (v: unknown) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const cell = (v: unknown) => {
    const isNum = typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.trim() !== '');
    return `<Cell${isNum ? ' ss:StyleID="sNum"' : ''}><Data ss:Type="${isNum ? 'Number' : 'String'}">${escXml(v)}</Data></Cell>`;
  };
  const sheetXml = sheets
    .map((sheet) => {
      const cols = sheet.columns ?? Object.keys(sheet.rows[0] ?? {}).map((k) => ({ key: k, label: k }));
      const header = `<Row>${cols.map((c) => `<Cell ss:StyleID="sHead"><Data ss:Type="String">${escXml(c.label)}</Data></Cell>`).join('')}</Row>`;
      const body = sheet.rows
        .map((r) => `<Row>${cols.map((c) => cell(r[c.key])).join('')}</Row>`)
        .join('');
      return `<Worksheet ss:Name="${escXml(sheet.name).slice(0, 30)}"><Table>${header}${body}</Table>
        <WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><FreezePanes/><SplitHorizontal>1</SplitHorizontal><TopRowBottomPane>1</TopRowBottomPane><ActivePane>2</ActivePane></WorksheetOptions>
      </Worksheet>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="sHead"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#21695A" ss:Pattern="Solid"/></Style>
    <Style ss:ID="sNum"><NumberFormat ss:Format="#,##0.00"/></Style>
  </Styles>
  ${sheetXml}
</Workbook>`;
}
