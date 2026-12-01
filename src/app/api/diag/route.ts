import { NextResponse } from 'next/server';
import { DRIVER, driverDiagnostics } from '@/lib/server/sql-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Deployment diagnostics: reports which database driver is active and which
 * credential variable names the process can see — never the values themselves.
 */
export async function GET() {
  const d = driverDiagnostics();
  return NextResponse.json(
    {
      data: {
        driver: DRIVER,
        urlVariable: d.urlVariable,
        keyVariable: d.keyVariable,
        candidates: d.candidates,
        node: process.version,
        vercel: !!process.env.VERCEL,
      },
    },
    { headers: { 'cache-control': 'no-store' } },
  );
}
