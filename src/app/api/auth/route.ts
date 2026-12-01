import { NextRequest, NextResponse } from 'next/server';
import {
  ApiError,
  bootstrapAdmin,
  changePin,
  clearSessionCookie,
  currentSession,
  login,
  logout,
  userCount,
} from '@/lib/server/auth';
import { dbHealth } from '@/lib/server/sql-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET → who am I + whether the system has been set up yet. */
export async function GET() {
  try {
    const [count, health] = await Promise.all([userCount(), dbHealth()]);
    const session = count > 0 ? await currentSession() : null;
    return NextResponse.json({
      data: {
        setupRequired: count === 0,
        user: session?.user ?? null,
        driver: health.driver,
        dbOk: health.ok,
      },
    }, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return NextResponse.json(
      { error: { code: 'DB_ERROR', message: (err as Error).message } },
      { status: 500 },
    );
  }
}

/** POST { action: setup | login | logout | change_pin, ... } */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, string>;
    const action = body.action;

    if (action === 'setup') {
      const res = await bootstrapAdmin({
        username: body.username ?? 'admin',
        pin: body.pin ?? '',
        displayName: body.display_name,
      });
      return NextResponse.json({ data: res });
    }
    if (action === 'login') {
      const res = await login({ username: body.username ?? '', pin: body.pin ?? '' });
      return NextResponse.json({ data: res });
    }
    if (action === 'logout') {
      await logout();
      return NextResponse.json({ data: { ok: true } });
    }
    if (action === 'change_pin') {
      const session = await currentSession();
      if (!session) throw new ApiError('AUTH_REQUIRED', 'يجب تسجيل الدخول', 401);
      await changePin(session.user.id, session.user.username, body.pin ?? '');
      return NextResponse.json({ data: { ok: true } });
    }

    return NextResponse.json({ error: { code: 'BAD_REQUEST', message: 'unknown action' } }, { status: 400 });
  } catch (err) {
    if (err instanceof ApiError) {
      return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    }
    return NextResponse.json(
      { error: { code: 'SERVER_ERROR', message: (err as Error).message } },
      { status: 500 },
    );
  }
}

export async function DELETE() {
  await clearSessionCookie();
  return NextResponse.json({ data: { ok: true } });
}
