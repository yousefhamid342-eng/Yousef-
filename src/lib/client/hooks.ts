'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { rpc, ApiClientError } from './api';

/** Cached RPC with manual refresh and stale-while-revalidate behavior. */
export function useRpc<T>(fn: string, payload: unknown = {}, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const payloadRef = useRef(payload);
  payloadRef.current = payload;
  const mounted = useRef(true);

  const load = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      else setRefreshing(true);
      try {
        const res = await rpc<T>(fn, payloadRef.current);
        if (mounted.current) {
          setData(res);
          setError(null);
        }
      } catch (e) {
        if (mounted.current) setError(e as ApiClientError);
      } finally {
        if (mounted.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [fn],
  );

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fn, ...deps]);

  return { data, error, loading, refreshing, refresh: () => load(true), reload: () => load(false) };
}

/** Persisted UI preference (layout, theme, mode). */
export function useLocalStorage<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) setValue(JSON.parse(raw) as T);
    } catch {
      /* ignore */
    }
    setReady(true);
  }, [key]);

  const update = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        try {
          window.localStorage.setItem(key, JSON.stringify(resolved));
        } catch {
          /* quota */
        }
        return resolved;
      });
    },
    [key],
  );

  return [value, update, ready] as const;
}

/** Debounced value for search inputs. */
export function useDebounced<T>(value: T, ms = 280): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export type Toast = { id: number; kind: 'success' | 'error' | 'info'; title: string; message?: string };
let toastSeq = 0;
const listeners = new Set<(t: Toast) => void>();

export function pushToast(kind: Toast['kind'], title: string, message?: string) {
  const t = { id: ++toastSeq, kind, title, message };
  listeners.forEach((l) => l(t));
}
export function subscribeToasts(fn: (t: Toast) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
