'use client';

/** Thin client for the single JSON API. Session auth rides on an httpOnly
 *  cookie, so the browser never holds a token. */

export class ApiClientError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

let authRequiredHandler: (() => void) | null = null;
export function onAuthRequired(handler: () => void) {
  authRequiredHandler = handler;
}

export async function rpc<T = unknown>(fn: string, payload: unknown = {}): Promise<T> {
  const res = await fetch('/api/rpc', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fn, payload }),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  let json: { data?: T; error?: { code: string; message: string } } = {};
  try {
    json = await res.json();
  } catch {
    throw new ApiClientError('NETWORK', 'تعذر الاتصال بالخادم', res.status);
  }
  if (!res.ok || json.error) {
    const code = json.error?.code ?? 'SERVER_ERROR';
    if (code === 'AUTH_REQUIRED' || res.status === 401) authRequiredHandler?.();
    throw new ApiClientError(code, json.error?.message ?? 'خطأ غير متوقع', res.status);
  }
  return json.data as T;
}

export async function authApi(
  action: 'setup' | 'login' | 'logout' | 'change_pin' | 'register' | 'pin_digest',
  body: Record<string, string> = {},
): Promise<any> {
  const res = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...body }),
    credentials: 'same-origin',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    throw new ApiClientError(json.error?.code ?? 'SERVER_ERROR', json.error?.message ?? 'خطأ', res.status);
  }
  return json.data;
}

export async function whoami(): Promise<{
  setupRequired: boolean;
  user: { id: string; username: string; role: string; must_change_pin: boolean } | null;
  driver: string;
  dbOk: boolean;
}> {
  const res = await fetch('/api/auth', { credentials: 'same-origin', cache: 'no-store' });
  const json = await res.json();
  if (json.error) throw new ApiClientError(json.error.code, json.error.message, res.status);
  return json.data;
}

export function downloadExport(params: Record<string, string>) {
  const qs = new URLSearchParams(params).toString();
  window.open(`/api/export?${qs}`, '_blank', 'noopener');
}
