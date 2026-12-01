import 'server-only';
import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { authCall, sqlJson } from './sql-runner';

export const SESSION_COOKIE = 'afa_session';
const SESSION_DAYS = 30;

const PEPPER =
  process.env.AFA_PIN_PEPPER ?? process.env.AUTH_SECRET ?? 'afa-local-dev-pepper';

export type SessionUser = {
  id: string;
  username: string;
  display_name: string | null;
  role: 'admin' | 'accountant' | 'viewer';
  must_change_pin: boolean;
  expires_at: string;
};

export function hashPin(pin: string, username: string): string {
  return crypto
    .createHash('sha256')
    .update(`${pin}:${username.toLowerCase()}:${PEPPER}`, 'utf8')
    .digest('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function newToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function newUserId(): string {
  return crypto.randomUUID();
}

export async function userCount(): Promise<number> {
  return (await sqlJson<number>('select public.user_count() as r', [])) ?? 0;
}

/**
 * Bootstraps the very first account. The database never sees a PIN — only the
 * peppered digest. Only callable while the user table is empty.
 */
export async function bootstrapAdmin(input: {
  username: string;
  pin: string;
  displayName?: string;
}) {
  const count = await userCount();
  if (count > 0) throw new ApiError('SETUP_DONE', 'تم إعداد النظام بالفعل', 409);
  const username = input.username.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    throw new ApiError('VALIDATION', 'اسم المستخدم يجب أن يكون 3–32 حرفًا إنجليزيًا', 400);
  }
  if (!/^\d{4,8}$/.test(input.pin)) {
    throw new ApiError('VALIDATION', 'الرقم السري يجب أن يكون من 4 إلى 8 أرقام', 400);
  }
  const digest = hashPin(input.pin, username);
  // Pass the object itself: stringifying it made ($1::jsonb)->>'username'
  // return NULL on the Supabase driver and the insert failed with 23502.
  await sqlJson('select public.create_user($1::jsonb) as r', [
    {
      username,
      pin_digest: digest,
      display_name: input.displayName ?? username,
      role: 'admin',
      must_change_pin: false,
    },
  ]);
  return login({ username, pin: input.pin });
}

export async function login(input: { username: string; pin: string }) {
  const username = input.username.trim().toLowerCase();
  const user = await authCall<{
    id: string;
    username: string;
    pin_hash: string;
    role: string;
    is_active: boolean;
    must_change_pin: boolean;
    is_locked: boolean;
  } | null>('lookup', [username]);

  // Constant-ish work either way so a missing user is not distinguishable.
  const digest = hashPin(input.pin, username);
  if (!user) {
    crypto.createHash('sha256').update(digest).digest();
    throw new ApiError('AUTH_FAILED', 'بيانات الدخول غير صحيحة', 401);
  }
  const verify = await authCall<{
    ok: boolean;
    reason: string | null;
    attempts: number;
    must_change_pin: boolean;
  }>('verify', [user.id, digest]);

  if (!verify?.ok) {
    if (verify?.reason === 'locked') {
      throw new ApiError('LOCKED', 'تم قفل الحساب مؤقتًا بعد محاولات خاطئة. حاول بعد 15 دقيقة', 429);
    }
    throw new ApiError('AUTH_FAILED', 'بيانات الدخول غير صحيحة', 401);
  }

  const token = newToken();
  await authCall('create_session', [user.id, hashToken(token), 'web']);
  await setSessionCookie(token);
  return {
    user: {
      id: user.id,
      username: user.username,
      display_name: null,
      role: user.role,
      must_change_pin: verify.must_change_pin,
    },
    token,
  };
}

export async function setSessionCookie(token: string) {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
}

export async function clearSessionCookie() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

/** Reads the session from the httpOnly cookie and validates it in the database. */
export async function currentSession(): Promise<{ user: SessionUser; token: string } | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const user = await authCall<SessionUser | null>('session_user', [hashToken(token)]);
  if (!user) return null;
  return { user, token };
}

export async function logout() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await authCall('destroy', [hashToken(token)]);
  jar.delete(SESSION_COOKIE);
}

export async function changePin(userId: string, username: string, pin: string) {
  if (!/^\d{4,8}$/.test(pin)) {
    throw new ApiError('VALIDATION', 'الرقم السري يجب أن يكون من 4 إلى 8 أرقام', 400);
  }
  await authCall('set_pin', [userId, hashPin(pin, username)]);
}

/** Structured error surfaced to the client as {error: {code, message}}. */
export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Self sign-up from the shared link. The name is the login id, so it is kept
 * exactly as typed (Arabic included) and the PIN is the member's own four
 * digits. The role is decided in SQL (always the least privileged one), never
 * by the caller.
 */
export async function register(input: { username: string; pin: string }) {
  const username = input.username.trim().replace(/\s+/g, ' ');
  if (!username) throw new ApiError('VALIDATION', 'اكتب اسمك', 400);
  if ([...username].length < 2) throw new ApiError('VALIDATION', 'الاسم قصير جدًا', 400);
  if ([...username].length > 40) throw new ApiError('VALIDATION', 'الاسم طويل جدًا', 400);
  if (!/^\d{4}$/.test(input.pin)) {
    throw new ApiError('VALIDATION', 'الرقم السري 4 أرقام بالضبط', 400);
  }

  const digest = hashPin(input.pin, username);
  try {
    await sqlJson('select public.public_register($1::jsonb) as r', [
      { username, pin: input.pin, pin_digest: digest },
    ]);
  } catch (err) {
    const msg = (err as Error).message ?? '';
    if (msg.includes('23505') || msg.includes('CONFLICT')) {
      throw new ApiError('CONFLICT', 'الاسم ده مستخدم بالفعل، جرّب اسم تاني', 409);
    }
    if (msg.includes('LIMIT')) {
      throw new ApiError('LIMIT', 'وصل عدد الحسابات للحد الأقصى، كلّم المدير', 409);
    }
    if (msg.includes('VALIDATION')) {
      throw new ApiError('VALIDATION', msg.replace(/^.*VALIDATION:\s*/, ''), 400);
    }
    throw err;
  }
  return login({ username, pin: input.pin });
}

/** Whether the join link still accepts new accounts. */
export async function signupOpen(): Promise<boolean> {
  const res = await sqlJson<{ open: boolean }>('select public.signup_open() as r', []);
  return res?.open === true;
}
