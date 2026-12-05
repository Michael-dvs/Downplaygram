/**
 * Downplaygram Instagram Web API Headers & Safe JSON Fetcher
 * Centralizes dynamic CSRF token, dynamic session claim, and JSON content-type validation.
 * Note: Never hardcodes static 'X-IG-WWW-Claim': '0' (Guardrail C compliant).
 */

import { getCapturedSessionMeta } from './media-cache';

export const IG_APP_ID = '936619743392459';
export const ASBD_ID = '129477';

/**
 * Reads CSRF token safely from browser cookies.
 */
export function getCsrfToken(): string {
  try {
    if (typeof document === 'undefined' || !document.cookie) return '';
    const match = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return match && match[1] ? match[1] : '';
  } catch {
    return '';
  }
}

/**
 * Reads dynamic Instagram session claim from sessionStorage or captured Main World headers.
 */
export function getDynamicSessionClaim(): string | null {
  try {
    if (typeof sessionStorage !== 'undefined' && typeof sessionStorage.getItem === 'function') {
      const claim = sessionStorage.getItem('www-claim-v2');
      if (claim && claim.trim().length > 0 && claim.trim() !== '0') {
        return claim.trim();
      }
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }

  const captured = getCapturedSessionMeta().claim;
  if (captured && captured.trim().length > 0 && captured.trim() !== '0') {
    return captured.trim();
  }
  return null;
}

/**
 * Resolves the active Facebook/Instagram LSD CSRF token from captured session metadata or SSR DOM scripts.
 */
export function getInstagramLsdToken(): string | null {
  const captured = getCapturedSessionMeta().lsd;
  if (captured && captured.trim().length > 0) {
    return captured.trim();
  }

  try {
    if (typeof document === 'undefined') return null;

    if (typeof document.querySelector === 'function') {
      const input = document.querySelector('input[name="lsd"]') as HTMLInputElement | null;
      if (input?.value) {
        return input.value.trim();
      }
    }

    if (typeof document.querySelectorAll === 'function') {
      const scripts = document.querySelectorAll('script[type="application/json"], script');
      for (const script of Array.from(scripts)) {
        const text = script.textContent;
        if (!text || !text.includes('"LSD"')) continue;
        const match = text.match(/"LSD"\s*,\s*\[\s*\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"\s*\}/);
        if (match?.[1]) {
          return match[1].trim();
        }
      }
    }
  } catch {
    // Ignore DOM access errors in minimal test mocks
  }

  return null;
}

/**
 * Resolves the active Instagram fb_dtsg token from captured session metadata or SSR DOM scripts.
 */
export function getInstagramFbDtsgToken(): string | null {
  const captured = getCapturedSessionMeta().fbDtsg;
  if (captured && captured.trim().length > 0) {
    return captured.trim();
  }

  try {
    if (typeof document === 'undefined') return null;

    if (typeof document.querySelector === 'function') {
      const input = document.querySelector('input[name="fb_dtsg"]') as HTMLInputElement | null;
      if (input?.value) {
        return input.value.trim();
      }
    }

    if (typeof document.querySelectorAll === 'function') {
      const scripts = document.querySelectorAll('script[type="application/json"], script');
      for (const script of Array.from(scripts)) {
        const text = script.textContent;
        if (!text || (!text.includes('DTSGInitialData') && !text.includes('DTSGInitData'))) continue;
        const match = text.match(/"DTSGInit(?:ial)?Data"\s*,\s*\[\s*\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"\s*\}/);
        if (match?.[1]) {
          return match[1].trim();
        }
      }
    }
  } catch {
    // Ignore DOM access errors in minimal test mocks
  }

  return null;
}

/**
 * Builds standard Instagram Web API headers for authenticated requests.
 */
export function buildIgHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'X-IG-App-ID': IG_APP_ID,
    'X-ASBD-ID': ASBD_ID,
    'X-Requested-With': 'XMLHttpRequest',
    Accept: 'application/json',
  };

  const csrf = getCsrfToken();
  if (csrf) {
    headers['X-CSRFToken'] = csrf;
  }

  const claim = getDynamicSessionClaim();
  if (claim) {
    headers['X-IG-WWW-Claim'] = claim;
  }

  if (extra) {
    Object.assign(headers, extra);
  }

  return headers;
}

export interface IgFetchResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  isRateLimited: boolean;
}

/**
 * Fetches JSON from Instagram Web API with credentials: 'include' and HTML-redirect protection.
 */
export async function fetchIgJson<T = any>(
  url: string,
  init?: RequestInit
): Promise<IgFetchResult<T>> {
  try {
    const mergedHeaders = buildIgHeaders(
      init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
        ? (init.headers as Record<string, string>)
        : undefined
    );

    const res = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      ...init,
      headers: mergedHeaders,
    });

    const isRateLimited = res.status === 429 || res.status >= 500;
    const contentType = res.headers?.get?.('content-type') || '';

    if (!res.ok) {
      return { ok: false, status: res.status, data: null, isRateLimited };
    }

    if (contentType && !contentType.toLowerCase().includes('json')) {
      return { ok: false, status: res.status, data: null, isRateLimited: false };
    }

    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data, isRateLimited: false };
  } catch {
    return { ok: false, status: 0, data: null, isRateLimited: false };
  }
}
