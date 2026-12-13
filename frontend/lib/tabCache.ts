'use client';

const DEFAULT_TTL_MS = 30_000;

export function readFreshTabCache<T>(
  key: string,
  ttlMs: number = DEFAULT_TTL_MS
): { data: T | null; isFresh: boolean } {
  if (typeof window === 'undefined') return { data: null, isFresh: false };
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return { data: null, isFresh: false };
    const parsed = JSON.parse(raw) as { fetchedAt?: number; data?: T };
    if (parsed && typeof parsed.fetchedAt === 'number' && 'data' in parsed) {
      return {
        data: parsed.data as T,
        isFresh: Date.now() - parsed.fetchedAt < ttlMs,
      };
    }
    return { data: parsed as unknown as T, isFresh: false };
  } catch {
    return { data: null, isFresh: false };
  }
}

export function writeTabCache<T>(key: string, data: T): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(key, JSON.stringify({ fetchedAt: Date.now(), data }));
  } catch {
    // Ignore storage quota errors
  }
}

export function isTimestampFresh(key: string, ttlMs: number = DEFAULT_TTL_MS): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = sessionStorage.getItem(key);
    const ts = raw ? Number(raw) : 0;
    return Number.isFinite(ts) && ts > 0 && Date.now() - ts < ttlMs;
  } catch {
    return false;
  }
}

export function markTimestampFresh(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(key, String(Date.now()));
  } catch {}
}

export function clearTabKey(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(key);
  } catch {}
}
