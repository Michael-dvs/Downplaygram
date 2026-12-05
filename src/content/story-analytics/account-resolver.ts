/**
 * Downplaygram Story Analytics - Active Account Resolver
 * Multi-account dynamic session awareness (Guardrail C).
 * Strictly distinguishes the logged-in account from story authors in the DOM.
 */

import { getActiveUserId, getActiveUserIdAsync } from '../../services/followerSync';
import { getCachedSelfIdentity, storyReelsCache } from '../../lib/media-cache';

export interface ActiveAccount {
  id: string | null;
  username: string | null;
}

export interface ReelOwnerInfo {
  ownerId?: string;
  ownerUsername?: string;
}

const RESERVED_PATHS = new Set([
  'explore',
  'reels',
  'reel',
  'stories',
  'direct',
  'accounts',
  'emails',
  'challenge',
  'legal',
  'help',
  'privacy',
  'about',
  'archive',
]);

const SELF_USERNAME_STORAGE_PREFIX = 'dpg_self_username_';

let cachedActiveAccount: ActiveAccount = { id: null, username: null };
const reelOwners = new Map<string, ReelOwnerInfo>();

export function setActiveAccountFromPayload(account: { id?: string | null; username?: string | null }): void {
  const nextId = account.id ? String(account.id) : cachedActiveAccount.id;
  const nextUsername = account.username ? account.username.toLowerCase() : cachedActiveAccount.username;
  if (nextId || nextUsername) {
    cachedActiveAccount = {
      id: nextId,
      username: nextUsername,
    };
  }
}

export function resetActiveAccount(): void {
  cachedActiveAccount = { id: null, username: null };
  reelOwners.clear();
}

export function registerReelOwner(
  mediaId: string,
  ownerId?: string | null,
  ownerUsername?: string | null
): void {
  if (!mediaId) return;
  const cleanId = mediaId.match(/^(\d+)_\d+$/)?.[1] || mediaId;
  const existing = reelOwners.get(cleanId);
  reelOwners.set(cleanId, {
    ownerId: ownerId ? String(ownerId) : existing?.ownerId,
    ownerUsername: ownerUsername ? ownerUsername.toLowerCase() : existing?.ownerUsername,
  });
}

export function getReelOwner(mediaId?: string | null, routeUsername?: string | null): ReelOwnerInfo | null {
  if (mediaId) {
    const cleanId = mediaId.match(/^(\d+)_\d+$/)?.[1] || mediaId;
    const byId = reelOwners.get(cleanId);
    if (byId) return byId;
  }
  if (routeUsername) {
    const reel = storyReelsCache.get(`story:${routeUsername.toLowerCase()}`);
    if (reel) {
      return {
        ownerId: reel.ownerId,
        ownerUsername: reel.username,
      };
    }
  }
  return null;
}

/**
 * Persists a verified mapping between numeric user ID and username for multi-account stability.
 */
export async function persistVerifiedSelfAccount(userId: string, username: string): Promise<void> {
  if (!userId || !username || !/^\d+$/.test(userId)) return;
  const cleanUser = username.toLowerCase().trim();
  if (!cleanUser || cleanUser === 'unknown' || cleanUser === 'anonymous') return;

  cachedActiveAccount = { id: userId, username: cleanUser };
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
      await chrome.storage.local.set({ [`${SELF_USERNAME_STORAGE_PREFIX}${userId}`]: cleanUser });
    }
  } catch {}
}

/**
 * Hydrates active account asynchronously via background cookie ds_user_id + stored username map.
 */
export async function hydrateActiveAccountFromStorage(): Promise<ActiveAccount> {
  const liveId = (await getActiveUserIdAsync()) || cachedActiveAccount.id;
  if (liveId && cachedActiveAccount.id !== liveId) {
    cachedActiveAccount = { id: liveId, username: null };
  } else if (liveId) {
    cachedActiveAccount.id = liveId;
  }

  if (liveId && !cachedActiveAccount.username) {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
        const key = `${SELF_USERNAME_STORAGE_PREFIX}${liveId}`;
        const res = await chrome.storage.local.get(key);
        const storedName = res?.[key];
        if (typeof storedName === 'string' && storedName) {
          cachedActiveAccount.username = storedName.toLowerCase();
        }
      }
    } catch {}
  }

  return resolveActiveAccount();
}

/**
 * Resolves the active logged-in account:
 * Priority 1: Live cookie/store numeric user ID + cached/SSR self identity.
 * Priority 2: Read-only check strictly inside navigation bar (<nav> / role="navigation"),
 *             explicitly ignoring story cards, dialogs, and headers to avoid misidentifying story authors.
 */
export function resolveActiveAccount(): ActiveAccount {
  const liveId = getActiveUserId();
  if (liveId && cachedActiveAccount.id && cachedActiveAccount.id !== liveId) {
    // User switched Instagram account — invalidate stale cached username
    cachedActiveAccount = { id: liveId, username: null };
  } else if (liveId && !cachedActiveAccount.id) {
    cachedActiveAccount.id = liveId;
  }

  const ssrSelf = getCachedSelfIdentity();
  if (ssrSelf.id || ssrSelf.username) {
    if (!liveId || !ssrSelf.id || ssrSelf.id === liveId) {
      cachedActiveAccount = {
        id: cachedActiveAccount.id || ssrSelf.id,
        username: cachedActiveAccount.username || ssrSelf.username,
      };
    }
  }

  if (cachedActiveAccount.username) {
    return { ...cachedActiveAccount };
  }

  if (typeof document === 'undefined') {
    return { ...cachedActiveAccount };
  }

  // Priority 2: Strictly scoped to <nav> / [role="navigation"] links only
  try {
    const profileLinks = Array.from(
      document.querySelectorAll<HTMLAnchorElement>(
        'nav a[href^="/"], div[role="navigation"] a[href^="/"]'
      )
    );

    for (const link of profileLinks) {
      // Never pick a link located inside a story viewer, feed article, or modal dialog
      if (link.closest?.('section, article, div[role="dialog"], header')) {
        continue;
      }

      const href = link.getAttribute('href') || '';
      const candidate = href.replace(/^\/+|\/+$/g, '').split('?')[0]?.toLowerCase();
      if (!candidate || RESERVED_PATHS.has(candidate) || candidate.includes('/')) {
        continue;
      }

      const hasProfileImg = Boolean(
        link.querySelector('img[alt*="profile"], img[alt*="profil"], img[data-testid*="user-avatar"]')
      );
      const hasProfileSvg = Boolean(
        link.querySelector('svg[aria-label*="Profile"], svg[aria-label*="Profil"]')
      );

      if ((hasProfileImg || hasProfileSvg) && /^[a-z0-9._]+$/.test(candidate)) {
        cachedActiveAccount = { id: cachedActiveAccount.id, username: candidate };
        return { ...cachedActiveAccount };
      }
    }
  } catch {
    // Read-only safety
  }

  return { ...cachedActiveAccount };
}

/**
 * Checks strictly if the active story belongs to the logged-in account.
 * Fails closed (returns false) unless positive ownership proof exists.
 */
export function isStoryOwner(
  routeUsername: string,
  resolvedAccount: ActiveAccount,
  hasCapturedViewerData = false,
  mediaId?: string | null
): boolean {
  if (hasCapturedViewerData) {
    return true;
  }

  // 1. Numeric ID comparison against reel owner metadata (100% reliable across account switches)
  const selfId = resolvedAccount.id || getActiveUserId();
  const ownerInfo = getReelOwner(mediaId, routeUsername);
  if (selfId && ownerInfo?.ownerId) {
    return ownerInfo.ownerId === selfId;
  }

  // 2. Username comparison against verified self username
  if (!resolvedAccount.username || !routeUsername) {
    return false;
  }
  return routeUsername.toLowerCase() === resolvedAccount.username.toLowerCase();
}

/**
 * Resolves the numeric active user ID for friendships API calls.
 */
export function resolveActiveUserId(): string | null {
  const acc = resolveActiveAccount();
  if (acc.id) return acc.id;
  const foundId = getActiveUserId();
  if (foundId) {
    setActiveAccountFromPayload({ id: foundId });
    return foundId;
  }
  return null;
}
