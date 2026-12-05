/**
 * Downplaygram Story Analytics - Follower Baseline Sync Engine
 * Safe, rate-limited, single-flight background/content service.
 * Guardrail D & Task 4.5 compliant:
 * - Single-flight concurrency
 * - 1.5s - 2.5s jittered delay between pages
 * - Immediate halt on 429/5xx with >= 15 min persisted cooldown
 * - Persisted in chrome.storage.local under `cached_followers_${active_user_id}`
 */

import { buildIgHeaders } from '../lib/ig-headers';

export interface CachedFollowerUser {
  pk: string;
  username: string;
  full_name: string | null;
  profile_pic_url: string | null;
}

export interface CachedFollowersData {
  userId: string;
  followers: CachedFollowerUser[];
  last_synced_at: number; // epoch ms
  total_count: number;
}

export interface FollowerSyncOptions {
  pageSize?: number;
  signal?: AbortSignal;
  onProgress?: (loaded: number, total?: number) => void;
}

const IG_APP_ID = '936619743392459';
const ASBD_ID = '129477';
const COOLDOWN_DURATION_MS = 15 * 60 * 1000; // 15 minutes

let activeSyncPromise: Promise<CachedFollowersData> | null = null;

export function getFollowerStorageKey(userId: string): string {
  return `cached_followers_${userId}`;
}

export function getDirectFollowerStorageKey(userId: string): string {
  return `followers_${userId}`;
}

export function getCooldownStorageKey(userId: string): string {
  return `follower_sync_cooldown_${userId}`;
}

/**
 * Zero-network synchronous resolution of logged-in user ID.
 * Follows a 3-strategy priority waterfall:
 * 1. Read directly from cookie 'ds_user_id' (Instant & 100% reliable on logged-in sessions)
 * 2. Extract from intercepted story reel/tray payload (if available in memory or DOM bridge)
 * 3. Read from Instagram DOM / window state (MAIN world proxy)
 */
export function getActiveUserId(): string | null {
  // Strategy 1: Read directly from cookie 'ds_user_id' (Instant & 100% reliable on logged-in sessions)
  if (typeof document !== 'undefined') {
    const dsUserIdMatch = document.cookie.match(/(?:^|;\s*)ds_user_id=([0-9]+)/);
    if (dsUserIdMatch && dsUserIdMatch[1]) {
      console.log('[Downplaygram] Resolved user ID from cookie ds_user_id:', dsUserIdMatch[1]);
      return dsUserIdMatch[1];
    }
  }

  // Strategy 2: Extract from intercepted story reel/tray payload (if available in memory)
  if (typeof window !== 'undefined') {
    const currentStory = (window as any).__downplaygram_store__?.activeStory;
    if (currentStory?.user?.pk || currentStory?.owner?.id) {
      const id = String(currentStory.user?.pk || currentStory.owner?.id);
      console.log('[Downplaygram] Resolved user ID from active story payload:', id);
      return id;
    }

    if (typeof document !== 'undefined') {
      const storeEl = document.getElementById('__downplaygram_store__');
      if (storeEl?.textContent) {
        try {
          const parsed = JSON.parse(storeEl.textContent);
          const storyOwnerId =
            parsed?.self?.id ||
            parsed?.activeStory?.user?.pk ||
            parsed?.activeStory?.owner?.id ||
            parsed?.viewerId ||
            parsed?.ownerId;
          if (storyOwnerId) {
            console.log('[Downplaygram] Resolved user ID from DOM store bridge:', storyOwnerId);
            return String(storyOwnerId);
          }
        } catch {}
      }
    }

    // Strategy 3: Read from Instagram DOM / window state (MAIN world proxy)
    try {
      const sharedData = (window as any)._sharedData;
      if (sharedData?.config?.viewerId) {
        const id = String(sharedData.config.viewerId);
        console.log('[Downplaygram] Resolved user ID from _sharedData.config.viewerId:', id);
        return id;
      }
    } catch {
      // Ignore DOM extraction errors
    }
  }

  return null;
}

/**
 * Asynchronous user ID resolution with background worker cookies fallback.
 */
export async function getActiveUserIdAsync(): Promise<string | null> {
  const syncId = getActiveUserId();
  if (syncId) return syncId;

  // Strategy 4: Query background service worker via chrome.cookies.get
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      const res = await chrome.runtime.sendMessage({ action: 'GET_COOKIE_USER_ID' });
      if (res?.success && res?.userId) {
        console.log('[Downplaygram] Resolved user ID from background chrome.cookies:', res.userId);
        return String(res.userId);
      }
    }
  } catch {
    // Ignore messaging errors
  }

  return null;
}

function getCsrfToken(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
  return match && match[1] ? match[1] : '';
}

/**
 * Checks if a 429 rate limit cooldown is active for this account.
 */
export async function isCooldownActive(userId: string): Promise<{ active: boolean; remainingMinutes: number }> {
  if (!userId) return { active: false, remainingMinutes: 0 };
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      const key = getCooldownStorageKey(userId);
      const res = await chrome.storage.local.get(key);
      const cdUntil = res?.[key] as number | undefined;
      if (cdUntil && Date.now() < cdUntil) {
        const remainingMinutes = Math.max(1, Math.ceil((cdUntil - Date.now()) / 60000));
        return { active: true, remainingMinutes };
      }
    }
  } catch {
    // Ignore storage read error
  }
  return { active: false, remainingMinutes: 0 };
}

/**
 * Retrieves cached followers from chrome.storage.local.
 * Supports both `followers_${userId}` (array) and `cached_followers_${userId}` (metadata object).
 */
export async function getCachedFollowers(userId: string): Promise<CachedFollowersData | null> {
  if (!userId) return null;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      const legacyKey = getFollowerStorageKey(userId);
      const directKey = getDirectFollowerStorageKey(userId);
      const res = await chrome.storage.local.get(legacyKey);
      const legacyData = res?.[legacyKey] as CachedFollowersData | undefined;
      if (legacyData && Array.isArray(legacyData.followers)) {
        return legacyData;
      }

      const directRes = await chrome.storage.local.get(directKey);
      const directData = directRes?.[directKey];
      if (Array.isArray(directData)) {
        return {
          userId,
          followers: directData as CachedFollowerUser[],
          last_synced_at: Date.now(),
          total_count: directData.length,
        };
      }
    }
  } catch (err) {
    console.warn('[Downplaygram] Error reading cached followers:', err);
  }
  return null;
}

/**
 * Finds any available cached followers across all stored accounts.
 */
export async function findAnyCachedFollowers(): Promise<CachedFollowersData | null> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      const all = await chrome.storage.local.get(null);
      for (const [key, val] of Object.entries(all)) {
        if (key.startsWith('cached_followers_') && val && typeof val === 'object') {
          const cd = val as CachedFollowersData;
          if (Array.isArray(cd.followers) && cd.followers.length > 0) {
            return cd;
          }
        }
        if (key.startsWith('followers_') && Array.isArray(val) && val.length > 0) {
          const uid = key.replace('followers_', '');
          return {
            userId: uid,
            followers: val as CachedFollowerUser[],
            last_synced_at: Date.now(),
            total_count: val.length,
          };
        }
      }
    }
  } catch {
    // Ignore storage read error
  }
  return null;
}

/**
 * Persists cached followers into chrome.storage.local.
 * Stores under `followers_${userId}` (raw array) and `cached_followers_${userId}` (metadata object).
 */
export async function setCachedFollowers(userId: string, data: CachedFollowersData): Promise<void> {
  if (!userId) return;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
      const legacyKey = getFollowerStorageKey(userId);
      const directKey = getDirectFollowerStorageKey(userId);
      await chrome.storage.local.set({
        [directKey]: data.followers,
        [legacyKey]: data,
      });
    }
  } catch (err) {
    console.warn('[Downplaygram] Error saving cached followers:', err);
  }
}

/**
 * Safe follower sync engine with pagination, jitter, and strict rate-limit protection.
 */
export function syncFollowers(
  userId: string,
  options?: FollowerSyncOptions
): Promise<CachedFollowersData> {
  if (!userId) {
    return Promise.reject(new Error('ID pengguna aktif tidak ditemukan.'));
  }

  // Single-flight lock
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    try {
      // Check cooldown
      const cd = await isCooldownActive(userId);
      if (cd.active) {
        throw new Error(`Sinkronisasi dihentikan sementara (cooldown 429). Coba lagi dalam ${cd.remainingMinutes} menit.`);
      }

      let nextMaxId: string | null = null;
      const allFollowers: CachedFollowerUser[] = [];
      const seenPks = new Set<string>();
      const pageSize = options?.pageSize ?? 100;

      while (true) {
        if (options?.signal?.aborted) {
          throw new Error('Sinkronisasi dibatalkan.');
        }

        let url = `https://www.instagram.com/api/v1/friendships/${encodeURIComponent(userId)}/followers/?count=${pageSize}`;
        if (nextMaxId) {
          url += `&max_id=${encodeURIComponent(nextMaxId)}`;
        }

        const headers = buildIgHeaders();

        let res: Response;
        try {
          res = await fetch(url, {
            headers,
            credentials: 'include',
            signal: options?.signal,
          });
        } catch (fetchErr) {
          if ((fetchErr as Error)?.name === 'AbortError') {
            throw new Error('Sinkronisasi dibatalkan.');
          }
          throw fetchErr;
        }

        // Guardrail D: Halt immediately on 429/5xx and persist cooldown
        if (res.status === 429 || res.status >= 500) {
          const cooldownUntil = Date.now() + COOLDOWN_DURATION_MS;
          if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
            await chrome.storage.local.set({ [getCooldownStorageKey(userId)]: cooldownUntil });
          }
          throw new Error(`Dihentikan sementara (HTTP ${res.status}). Cooldown aktif selama 15 menit.`);
        }

        if (!res.ok) {
          throw new Error(`Gagal mengambil data followers (HTTP ${res.status}).`);
        }

        const data = await res.json();
        if (!data || typeof data !== 'object') {
          break;
        }

        const users = Array.isArray(data.users) ? data.users : [];
        for (const u of users) {
          if (!u || typeof u !== 'object') continue;
          const pk = String(u.pk ?? u.id ?? u.pk_id ?? '');
          if (!pk || seenPks.has(pk)) continue;
          seenPks.add(pk);
          allFollowers.push({
            pk,
            username: String(u.username ?? ''),
            full_name: u.full_name ? String(u.full_name) : null,
            profile_pic_url: u.profile_pic_url ? String(u.profile_pic_url) : null,
          });
        }

        if (options?.onProgress) {
          const totalReported = typeof data.count === 'number' ? data.count : undefined;
          options.onProgress(allFollowers.length, totalReported);
        }

        nextMaxId = data.next_max_id ? String(data.next_max_id) : null;
        if (!nextMaxId || users.length === 0) {
          break;
        }

        // Safety delay: 1.5s - 2.5s jitter between pages
        const jitterMs = 1500 + Math.floor(Math.random() * 1000);
        await new Promise((resolve) => setTimeout(resolve, jitterMs));
      }

      const cacheData: CachedFollowersData = {
        userId,
        followers: allFollowers,
        last_synced_at: Date.now(),
        total_count: allFollowers.length,
      };

      await setCachedFollowers(userId, cacheData);
      return cacheData;
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}
