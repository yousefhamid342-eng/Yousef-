import { NextRequest, NextResponse } from 'next/server';
import { apiCall } from '@/lib/server/sql-runner';
import { currentSession } from '@/lib/server/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Single JSON API entry point for the whole application.
 *
 *   POST /api/rpc  { fn: string, payload?: object }
 *
 * The session token is read from an httpOnly cookie — it is never placed in
 * client-side JavaScript. Every call is dispatched inside the database to a
 * whitelisted function, so authorization, validation and arithmetic all live
 * in PostgreSQL.
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  let fn = '';
  try {
    const body = (await req.json().catch(() => ({}))) as { fn?: string; payload?: unknown };
    fn = String(body.fn ?? '');
    if (!fn) {
      return NextResponse.json({ error: { code: 'BAD_REQUEST', message: 'missing fn' } }, { status: 400 });
    }
    const session = await currentSession();
    if (!session) {
      return NextResponse.json(
        { error: { code: 'AUTH_REQUIRED', message: 'انتهت الجلسة، يرجى تسجيل الدخول' } },
        { status: 401 },
      );
    }
    const data = await apiCall(session.token, fn, body.payload ?? {});
    return NextResponse.json({ data }, {
      headers: {
        'cache-control': 'no-store',
        'x-afa-driver': process.env.SUPABASE_SERVICE_ROLE_KEY ? 'supabase' : 'local',
        'server-timing': `db;dur=${Date.now() - started}`,
      },
    });
  } catch (err) {
    const message = (err as Error).message ?? 'unknown error';
    const code = errorCode(message);
    const status = statusFor(code);
    if (code === 'AUTH_REQUIRED') {
      return NextResponse.json({ error: { code, message: 'انتهت الجلسة، يرجى تسجيل الدخول' } }, { status });
    }
    // Database messages are already user-facing Arabic where it matters.
    return NextResponse.json(
      { error: { code, message: cleanMessage(message) }, fn },
      { status },
    );
  }
}

function errorCode(message: string): string {
  const m = message.match(/^([A-Z_]{4,}):/);
  if (m) return m[1];
  if (/VALIDATION|صحيح|مطلوب|سالب/.test(message)) return 'VALIDATION';
  if (/CONFLICT/.test(message)) return 'CONFLICT';
  if (/LOCKED/.test(message)) return 'LOCKED';
  return 'SERVER_ERROR';
}

function statusFor(code: string): number {
  switch (code) {
    case 'AUTH_REQUIRED':
      return 401;
    case 'VALIDATION':
      return 422;
    case 'CONFLICT':
      return 409;
    case 'LOCKED':
      return 423;
    case 'PERIOD_LOCKED':
      return 423;
    case 'NOT_FOUND':
    case 'FILE_NOT_FOUND':
      return 404;
    default:
      return 500;
  }
}

function cleanMessage(message: string) {
  // Hide connection-level noise; keep the human part of SQL errors.
  return message
    .replace(/^error:\s*/i, '')
    .split('\n')
    .filter((line) => !/^(at |wasm:|\s*where:|PL\/pgsql)/.test(line))
    .join(' ')
    .slice(0, 400);
}
